import https from 'https';
import axios from 'axios';
import {
  buildIntegrationAuthHeaders,
  getEffectiveIntegrationConfig,
} from '../models/PlatformIntegrationConfig';

const externalHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 50,
});

export const externalHttpClient = axios.create({
  httpsAgent: externalHttpsAgent,
});

export type ExternalPortalKey = 'saafai' | 'fsm';

export interface ExternalFilterOption {
  id: string;
  title: string;
  description?: string;
}

export interface ExternalReportDefinition {
  reportKey: string;
  title: string;
  description?: string;
  formats: string[];
  defaultFormat?: string;
  requiresDateRange?: boolean;
  extraFilters?: string[];
}

export interface ExternalPortalCompany {
  companyId: string;
  companyName: string;
  role: string;
  reports: ExternalReportDefinition[];
  filterOptions?: Record<string, ExternalFilterOption[]>;
}

export interface ExternalUserContextResult {
  portalKey: ExternalPortalKey;
  portalLabel: string;
  found: boolean;
  user?: {
    id: string;
    name: string;
    phone: string;
  };
  companies: ExternalPortalCompany[];
}

export interface GenerateExternalReportInput {
  phone: string;
  companyId: string;
  reportKey: string;
  format?: string;
  fromDate?: string;
  toDate?: string;
  filters?: Record<string, unknown>;
}

export interface GenerateExternalReportResult {
  success: boolean;
  fileName: string;
  mimeType: string;
  downloadUrl: string;
  expiresInSeconds?: number;
}

export function isPugarchCompany(company: any): boolean {
  if (!company) return false;
  return (
    /pugarch/i.test(String(company.name || '')) ||
    /pugarch/i.test(String(company.companyId || ''))
  );
}

export function isSingleEmployeeOnlyReport(report?: ExternalReportDefinition): boolean {
  if (!report) return false;
  const key = String(report.reportKey || '').trim();
  const title = String(report.title || '').trim();
  return /employee[_-]?attendance/i.test(key) || /employee\s+attendance/i.test(title);
}

function normalizeFilterOptionsMap(
  rawMap: unknown
): Record<string, ExternalFilterOption[]> | undefined {
  if (!rawMap || typeof rawMap !== 'object') return undefined;
  const normalized: Record<string, ExternalFilterOption[]> = {};
  for (const [k, list] of Object.entries(rawMap as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    normalized[k] = list
      .filter((item: any) => item && item.id !== undefined && item.id !== null)
      .map((item: any) => ({
        id: String(item.id),
        title: String(item.title || item.id),
        ...(item.description !== undefined ? { description: String(item.description) } : {}),
      }));
  }
  return normalized;
}

/**
 * Looks up a user's permitted companies & reports on Saafai or FSM by phone.
 */
export async function lookupExternalUserContext(
  portalKey: ExternalPortalKey,
  phone: string
): Promise<ExternalUserContextResult> {
  const config = await getEffectiveIntegrationConfig(portalKey);
  const fallbackLabel = portalKey === 'fsm' ? 'FSM Portal' : 'Saafai Portal';

  if (!config.enabled || !config.baseUrl || !config.apiKey) {
    return {
      portalKey,
      portalLabel: fallbackLabel,
      found: false,
      companies: [],
    };
  }

  const url = `${config.baseUrl}/api/integrations/sahaj/user-context`;
  const response = await externalHttpClient.post(
    url,
    { phone },
    {
      headers: {
        'Content-Type': 'application/json',
        ...buildIntegrationAuthHeaders(config),
      },
      timeout: Math.max(config.timeoutMs || 5000, 12000),
    }
  );

  const data = response.data || {};
  const portalLabel = String(data.portalLabel || '').trim() || fallbackLabel;
  const user = data.user
    ? {
        id: String(data.user.id ?? ''),
        name: String(data.user.name ?? ''),
        phone: String(data.user.phone ?? phone),
      }
    : undefined;

  const rawCompanies = Array.isArray(data.companies) ? data.companies : [];
  const companies: ExternalPortalCompany[] = rawCompanies
    .map((c: any): ExternalPortalCompany => {
      const reports: ExternalReportDefinition[] = Array.isArray(c?.reports)
        ? c.reports
            .filter((r: any) => r && r.reportKey)
            .map((r: any) => ({
              reportKey: String(r.reportKey),
              title: String(r.title || r.reportKey),
              ...(r.description !== undefined ? { description: String(r.description) } : {}),
              formats: Array.isArray(r.formats)
                ? r.formats.map((f: unknown) => String(f).trim().toLowerCase()).filter(Boolean)
                : [],
              ...(r.defaultFormat !== undefined
                ? { defaultFormat: String(r.defaultFormat).trim().toLowerCase() }
                : {}),
              ...(r.requiresDateRange !== undefined
                ? { requiresDateRange: Boolean(r.requiresDateRange) }
                : {}),
              ...(Array.isArray(r.extraFilters)
                ? { extraFilters: r.extraFilters.map((ef: unknown) => String(ef)) }
                : {}),
            }))
        : [];
      const filterOptions = normalizeFilterOptionsMap(c?.filterOptions);
      return {
        companyId: String(c?.companyId ?? ''),
        companyName: String(c?.companyName ?? ''),
        role: String(c?.role ?? ''),
        reports,
        ...(filterOptions ? { filterOptions } : {}),
      };
    })
    .filter((c: ExternalPortalCompany) => Boolean(c.companyId) && Array.isArray(c.reports) && c.reports.length > 0);

  return {
    portalKey,
    portalLabel,
    found: Boolean(data.found && companies.length > 0),
    user,
    companies,
  };
}

/**
 * Queries all enabled PugArch external portals (Saafai, FSM) in parallel.
 * Never throws so normal WhatsApp greetings are never blocked.
 */
export async function lookupAllPugarchPortalsForPhone(
  phone: string
): Promise<ExternalUserContextResult[]> {
  const keys: ExternalPortalKey[] = ['saafai', 'fsm'];
  const configs = await Promise.all(keys.map((key) => getEffectiveIntegrationConfig(key)));
  const activeKeys = keys.filter((_, idx) => {
    const cfg = configs[idx];
    return Boolean(cfg.enabled && cfg.baseUrl && cfg.apiKey);
  });

  if (activeKeys.length === 0) return [];

  const settled = await Promise.allSettled(
    activeKeys.map((key) => lookupExternalUserContext(key, phone))
  );

  const foundPortals: ExternalUserContextResult[] = [];
  for (const item of settled) {
    if (item.status === 'fulfilled' && item.value.found) {
      foundPortals.push(item.value);
    }
  }
  return foundPortals;
}

/**
 * Generates a downloadable report file on Saafai or FSM and returns its signed URL.
 */
export async function generateExternalReport(
  portalKey: ExternalPortalKey,
  input: GenerateExternalReportInput
): Promise<GenerateExternalReportResult> {
  const config = await getEffectiveIntegrationConfig(portalKey);
  if (!config.enabled || !config.baseUrl || !config.apiKey) {
    throw new Error(`${portalKey.toUpperCase()} integration is not enabled or configured`);
  }

  const url = `${config.baseUrl}/api/integrations/sahaj/reports/generate`;
  const response = await externalHttpClient.post(
    url,
    {
      phone: input.phone,
      companyId: String(input.companyId),
      reportKey: input.reportKey,
      format: String(input.format || 'pdf').trim().toLowerCase() || 'pdf',
      ...(input.fromDate ? { fromDate: input.fromDate } : {}),
      ...(input.toDate ? { toDate: input.toDate } : {}),
      filters: input.filters || {},
    },
    {
      headers: {
        'Content-Type': 'application/json',
        ...buildIntegrationAuthHeaders(config),
      },
      timeout: Math.max(config.timeoutMs || 5000, 20000),
    }
  );

  const data = response.data;
  if (!data?.success || !data?.downloadUrl) {
    throw new Error(data?.message || 'Report generation failed');
  }

  return {
    success: true,
    fileName: data.fileName,
    mimeType: data.mimeType,
    downloadUrl: data.downloadUrl,
    expiresInSeconds: data.expiresInSeconds,
  };
}

/**
 * Fetches dynamic, role-scoped & cascading filter options (zones, locations, cleaners, etc.)
 * from Saafai or FSM for a specific report filter.
 */
export async function lookupExternalFilterOptions(
  portalKey: ExternalPortalKey,
  phone: string,
  companyId: string,
  filterKey: string,
  selectedFilters: Record<string, unknown> = {},
  options?: { throwOnError?: boolean }
): Promise<ExternalFilterOption[]> {
  try {
    const config = await getEffectiveIntegrationConfig(portalKey);
    if (!config.enabled || !config.baseUrl || !config.apiKey) {
      if (options?.throwOnError) {
        throw new Error(`${portalKey.toUpperCase()} integration is not enabled or configured`);
      }
      return [];
    }

    const url = `${config.baseUrl}/api/integrations/sahaj/filter-options`;
    const response = await externalHttpClient.post(
      url,
      {
        phone,
        companyId: String(companyId),
        filterKey,
        filters: selectedFilters,
      },
      {
        headers: {
          'Content-Type': 'application/json',
          ...buildIntegrationAuthHeaders(config),
        },
        timeout: Math.max(config.timeoutMs || 5000, 8000),
      }
    );

    const rawOptions = response.data?.options;
    if (!Array.isArray(rawOptions)) return [];
    return rawOptions
      .filter((o: any) => o && o.id !== undefined && o.id !== null)
      .map((o: any) => ({
        id: String(o.id),
        title: String(o.title || o.id),
        ...(o.description !== undefined ? { description: String(o.description) } : {}),
      }));
  } catch (err) {
    if (options?.throwOnError) {
      throw err;
    }
    return [];
  }
}
