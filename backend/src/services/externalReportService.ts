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

const externalHttpClient = axios.create({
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

/**
 * Looks up a user's permitted companies & reports on Saafai or FSM by phone.
 */
export async function lookupExternalUserContext(
  portalKey: ExternalPortalKey,
  phone: string
): Promise<ExternalUserContextResult> {
  const config = await getEffectiveIntegrationConfig(portalKey);
  const fallbackLabel = portalKey === 'saafai' ? 'Saafai Portal' : 'FSM Portal';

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
  return {
    portalKey,
    portalLabel: data.portalLabel || fallbackLabel,
    found: Boolean(data.found && Array.isArray(data.companies) && data.companies.length > 0),
    user: data.user,
    companies: Array.isArray(data.companies) ? data.companies : [],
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
      companyId: input.companyId,
      reportKey: input.reportKey,
      format: input.format || 'pdf',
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
  selectedFilters: Record<string, unknown> = {}
): Promise<ExternalFilterOption[]> {
  try {
    const config = await getEffectiveIntegrationConfig(portalKey);
    if (!config.enabled || !config.baseUrl || !config.apiKey) return [];

    const url = `${config.baseUrl}/api/integrations/sahaj/filter-options`;
    const response = await externalHttpClient.post(
      url,
      {
        phone,
        companyId,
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

    const options = response.data?.options;
    return Array.isArray(options) ? options : [];
  } catch {
    return [];
  }
}
