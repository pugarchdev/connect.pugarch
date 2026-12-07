import crypto from 'crypto';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import { getRedisClient, isRedisConnected } from '../config/redis';
import { logger } from '../config/logger';
import { createAuditLog } from '../utils/auditLogger';
import { AuditAction } from '../config/constants';
import {
  ExternalFilterOption,
  ExternalPortalCompany,
  ExternalPortalKey,
  ExternalReportDefinition,
  ExternalUserContextResult,
  lookupExternalFilterOptions,
  lookupExternalUserContext,
} from './externalReportService';

interface EncryptedFlowBody {
  encrypted_aes_key: string;
  encrypted_flow_data: string;
  initial_vector: string;
}

interface ConfiguredFlowKeyEntry {
  privateKey: string;
  singleScreen: boolean;
  companyId: string;
}

function decryptWithKey(body: EncryptedFlowBody, privateKeyPem: string) {
  const aesKey = crypto.privateDecrypt(
    {
      key: privateKeyPem,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(body.encrypted_aes_key, 'base64')
  );

  const iv = Buffer.from(body.initial_vector, 'base64');
  const flowData = Buffer.from(body.encrypted_flow_data, 'base64');
  const tag = flowData.subarray(-16);
  const ciphertext = flowData.subarray(0, -16);

  const decipher = crypto.createDecipheriv('aes-128-gcm', aesKey, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  return {
    decryptedBody: JSON.parse(decrypted.toString('utf8')),
    aesKey,
    iv,
  };
}

function encryptFlowResponse(response: Record<string, any>, aesKey: Buffer, iv: Buffer): string {
  const flippedIv = Buffer.from(iv.map((b) => ~b & 0xff));
  const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, flippedIv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(response), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return encrypted.toString('base64');
}

let cachedPrivateKeys: { entries: ConfiguredFlowKeyEntry[]; expiresAt: number } | null = null;
const KEY_CACHE_TTL_MS = 60 * 1000;
const FLOW_CTX_REDIS_TTL_S = 300;
const FLOW_FLT_REDIS_TTL_S = 120;
const L1_CACHE_TTL_MS = 120 * 1000;
const L1_CACHE_MAX_SIZE = 500;
const ctxL1Cache = new Map<string, { data: ExternalUserContextResult; expiresAt: number }>();
const fltL1Cache = new Map<string, { data: ExternalFilterOption[]; expiresAt: number }>();

const EMPTY_REPORTS_FALLBACK = [{ id: 'none', title: 'No Reports Available' }];
const EMPTY_COMPANIES_FALLBACK = [{ id: 'none', title: 'No Organization Found' }];

function setBoundedL1<T>(cache: Map<string, { data: T; expiresAt: number }>, key: string, data: T) {
  const now = Date.now();
  if (cache.size >= L1_CACHE_MAX_SIZE && !cache.has(key)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { data, expiresAt: now + L1_CACHE_TTL_MS });
}

export async function primeFlowContextCache(
  portalKey: ExternalPortalKey,
  phone: string,
  ctx: ExternalUserContextResult
): Promise<void> {
  const cacheKey = `wa_flow_ctx:${portalKey}:${phone}`;
  setBoundedL1(ctxL1Cache, cacheKey, ctx);
  const redis = getRedisClient();
  if (redis && isRedisConnected()) {
    try {
      await redis.setex(cacheKey, FLOW_CTX_REDIS_TTL_S, JSON.stringify(ctx));
    } catch {
      // ignore Redis prime error
    }
  }
}

async function getConfiguredFlowEntries(): Promise<ConfiguredFlowKeyEntry[]> {
  if (cachedPrivateKeys && cachedPrivateKeys.expiresAt > Date.now()) {
    return cachedPrivateKeys.entries;
  }
  const configs = await CompanyWhatsAppConfig.find({
    isActive: true,
    'reportFlowConfig.privateKey': { $exists: true, $ne: '' },
  })
    .select('companyId reportFlowConfig.privateKey reportFlowConfig.singleScreen')
    .lean();

  const entries: ConfiguredFlowKeyEntry[] = configs
    .filter((cfg) => Boolean(cfg?.reportFlowConfig?.privateKey))
    .map((cfg) => ({
      privateKey: cfg.reportFlowConfig!.privateKey!,
      singleScreen: Boolean(cfg.reportFlowConfig?.singleScreen),
      companyId: cfg.companyId ? String(cfg.companyId) : '',
    }));

  cachedPrivateKeys = { entries, expiresAt: Date.now() + KEY_CACHE_TTL_MS };
  return entries;
}

async function decryptFlowRequestFromConfigs(body: EncryptedFlowBody) {
  let entries = await getConfiguredFlowEntries();
  for (const entry of entries) {
    try {
      const decrypted = decryptWithKey(body, entry.privateKey);
      return { ...decrypted, singleScreen: entry.singleScreen, configCompanyId: entry.companyId };
    } catch {
      // Try next key
    }
  }
  // Cache miss fallback: refresh keys once in case a new key was just registered
  cachedPrivateKeys = null;
  entries = await getConfiguredFlowEntries();
  for (const entry of entries) {
    try {
      const decrypted = decryptWithKey(body, entry.privateKey);
      return { ...decrypted, singleScreen: entry.singleScreen, configCompanyId: entry.companyId };
    } catch {
      // Try next key
    }
  }
  throw new Error('Unable to decrypt WhatsApp Flow request with any configured private key');
}

export async function getCachedUserContext(
  portalKey: ExternalPortalKey,
  phone: string
): Promise<ExternalUserContextResult> {
  const cacheKey = `wa_flow_ctx:${portalKey}:${phone}`;
  const l1 = ctxL1Cache.get(cacheKey);
  if (l1 && l1.expiresAt > Date.now()) {
    return l1.data;
  }
  const redis = getRedisClient();
  if (redis && isRedisConnected()) {
    try {
      const hit = await redis.get(cacheKey);
      if (hit) {
        const parsed = JSON.parse(hit) as ExternalUserContextResult;
        setBoundedL1(ctxL1Cache, cacheKey, parsed);
        return parsed;
      }
    } catch {
      // ignore cache error
    }
  }
  const fresh = await lookupExternalUserContext(portalKey, phone);
  if (fresh.found) {
    void primeFlowContextCache(portalKey, phone, fresh);
  }
  return fresh;
}

async function getCachedFilterOptions(
  portalKey: ExternalPortalKey,
  phone: string,
  companyId: string,
  filterKey: string,
  selectedFilters: Record<string, unknown>
): Promise<ExternalFilterOption[]> {
  const z = String(selectedFilters.type_id || 'ALL');
  const w = String(selectedFilters.location_id || 'ALL');
  // Include phone in cache key because filter options are role-scoped per user on Saafai/FSM
  const cacheKey = `wa_flow_flt:${portalKey}:${companyId}:${phone}:${filterKey}:${z}:${w}`;
  const l1 = fltL1Cache.get(cacheKey);
  if (l1 && l1.expiresAt > Date.now()) {
    return l1.data;
  }
  const redis = getRedisClient();
  if (redis && isRedisConnected()) {
    try {
      const hit = await redis.get(cacheKey);
      if (hit) {
        const parsed = JSON.parse(hit) as ExternalFilterOption[];
        setBoundedL1(fltL1Cache, cacheKey, parsed);
        return parsed;
      }
    } catch {
      // ignore cache error
    }
  }
  const fresh = await lookupExternalFilterOptions(portalKey, phone, companyId, filterKey, selectedFilters);
  setBoundedL1(fltL1Cache, cacheKey, fresh);
  if (redis && isRedisConnected()) {
    void redis.setex(cacheKey, FLOW_FLT_REDIS_TTL_S, JSON.stringify(fresh)).catch(() => {});
  }
  return fresh;
}

function parseFlowToken(flowToken?: string): { portalKey: ExternalPortalKey; phone: string } {
  const raw = String(flowToken || '').trim();
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    const portalPart = raw.slice(0, colonIdx).toLowerCase();
    const phonePart = raw.slice(colonIdx + 1).trim();
    if (portalPart === 'saafai' || portalPart === 'fsm') {
      return { portalKey: portalPart, phone: phonePart };
    }
  }
  return { portalKey: 'saafai', phone: raw };
}

function toDropdownItems(items: Array<{ id: string; title: string }>, maxLen = 30) {
  const seen = new Set<string>();
  const result: Array<{ id: string; title: string }> = [];
  for (const item of items) {
    const id = String(item?.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rawTitle = String(item?.title ?? '').trim() || id;
    result.push({
      id,
      title: rawTitle.slice(0, maxLen),
    });
    if (result.length >= 200) break;
  }
  return result;
}

function withAllOption(options: ExternalFilterOption[], allLabel: string) {
  const mapped = toDropdownItems(options);
  return [
    { id: 'ALL', title: allLabel },
    ...mapped.filter((o) => o.id.trim().toUpperCase() !== 'ALL'),
  ].slice(0, 200);
}

const STATIC_REVIEW_OPTIONS: ExternalFilterOption[] = [
  { id: 'reviewed', title: 'Reviewed' },
  { id: 'unreviewed', title: 'Unreviewed' },
];

function buildContextScreenData(
  portalKey: ExternalPortalKey,
  ctx: ExternalUserContextResult,
  selectedCompany?: ExternalPortalCompany
) {
  const comp = selectedCompany || ctx.companies?.[0];
  const companyItems = toDropdownItems(
    (ctx.companies || []).map((c) => ({ id: c.companyId, title: c.companyName }))
  );
  const reportItems = toDropdownItems(
    (comp?.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
  );
  return {
    portal_key: portalKey,
    companies: companyItems.length > 0 ? companyItems : EMPTY_COMPANIES_FALLBACK,
    reports: reportItems.length > 0 ? reportItems : EMPTY_REPORTS_FALLBACK,
  };
}

async function buildFilterScreenData(params: {
  portalKey: ExternalPortalKey;
  phone: string;
  comp: ExternalPortalCompany;
  allCompanies?: ExternalPortalCompany[];
  report?: ExternalReportDefinition;
  selectedZoneId?: string;
  selectedWashroomId?: string;
  showReportPicker: boolean;
  singleScreen?: boolean;
}) {
  const {
    portalKey,
    phone,
    comp,
    allCompanies,
    report,
    selectedZoneId,
    selectedWashroomId,
    showReportPicker,
    singleScreen,
  } = params;
  const roleUpper = String(comp.role || '').toUpperCase();
  const isCleaner = roleUpper.includes('CLEANER');
  const extraFilters = Array.isArray(report?.extraFilters) ? report!.extraFilters : [];
  const hasFilterDefs = extraFilters.length > 0;

  const showZone = !isCleaner && (!hasFilterDefs || extraFilters.includes('type_id'));
  const showWashroom = !isCleaner && (!hasFilterDefs || extraFilters.includes('location_id'));
  const showCleaner = !isCleaner && (!hasFilterDefs || extraFilters.includes('cleaner_id'));
  const showReviewStatus = !hasFilterDefs || extraFilters.includes('review_filter');

  const zoneFilterObj: Record<string, unknown> = {};
  if (selectedZoneId && selectedZoneId.trim().toUpperCase() !== 'ALL') {
    zoneFilterObj.type_id = selectedZoneId;
  }
  const washroomFilterObj: Record<string, unknown> = { ...zoneFilterObj };
  if (selectedWashroomId && selectedWashroomId.trim().toUpperCase() !== 'ALL') {
    washroomFilterObj.location_id = selectedWashroomId;
  }

  const [zonesRaw, washroomsRaw, cleanersRaw] = await Promise.all([
    showZone
      ? (comp.filterOptions?.type_id?.length
          ? Promise.resolve(comp.filterOptions.type_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'type_id', {}))
      : Promise.resolve([]),
    showWashroom
      ? (!zoneFilterObj.type_id && comp.filterOptions?.location_id?.length
          ? Promise.resolve(comp.filterOptions.location_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'location_id', zoneFilterObj))
      : Promise.resolve([]),
    showCleaner
      ? (!washroomFilterObj.type_id && !washroomFilterObj.location_id && comp.filterOptions?.cleaner_id?.length
          ? Promise.resolve(comp.filterOptions.cleaner_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'cleaner_id', washroomFilterObj))
      : Promise.resolve([]),
  ]);
  const reviewRaw = comp.filterOptions?.review_filter || [];

  const parsedReports = toDropdownItems(
    (comp.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
  );
  const reports = parsedReports.length > 0 ? parsedReports : EMPTY_REPORTS_FALLBACK;
  const resolvedReportType = report?.reportKey || comp.reports?.[0]?.reportKey || reports[0].id;

  const baseData: Record<string, any> = {
    portal_key: portalKey,
    company_id: comp.companyId,
    report_type: resolvedReportType,
    show_report_picker: showReportPicker && parsedReports.length > 0,
    show_zone: showZone,
    show_washroom: showWashroom,
    show_cleaner: showCleaner,
    show_review_status: showReviewStatus,
    reports,
    zones: withAllOption(zonesRaw, 'All Zones'),
    washrooms: withAllOption(washroomsRaw, 'All Washrooms'),
    cleaners: withAllOption(cleanersRaw, 'All Cleaners'),
    review_statuses: withAllOption(
      reviewRaw.length > 0 ? reviewRaw : STATIC_REVIEW_OPTIONS,
      'All (Review Status)'
    ),
  };

  if (singleScreen) {
    const companyList = allCompanies && allCompanies.length > 0 ? allCompanies : [comp];
    const companyItems = toDropdownItems(
      companyList.map((c) => ({ id: c.companyId, title: c.companyName }))
    );
    baseData.show_company_picker = companyItems.length > 1;
    baseData.companies = companyItems.length > 0 ? companyItems : EMPTY_COMPANIES_FALLBACK;
  }

  return baseData;
}

export async function handleWhatsAppFlowEndpoint(rawBody: EncryptedFlowBody): Promise<string> {
  const startedAt = Date.now();
  const { decryptedBody, aesKey, iv, singleScreen, configCompanyId } =
    await decryptFlowRequestFromConfigs(rawBody);
  const { action, screen, data = {}, flow_token } = decryptedBody;

  if (action === 'ping') {
    const responsePayload = { version: '3.0', data: { status: 'active' } };
    logger.info('📡 [WhatsApp Flow] ping', { elapsedMs: Date.now() - startedAt });
    return encryptFlowResponse(responsePayload, aesKey, iv);
  }

  if (data?.error) {
    logger.error('❌ WhatsApp Flow client error notification', {
      flowToken: flow_token,
      action,
      screen,
      error: data.error,
      errorMessage: data.error_message,
      elapsedMs: Date.now() - startedAt,
    });
    void createAuditLog({
      action: AuditAction.WHATSAPP_MSG,
      resource: 'FLOW_ERROR',
      resourceId: String(flow_token || 'unknown'),
      companyId: configCompanyId || undefined,
      details: {
        flowToken: flow_token,
        screen,
        error: data.error,
        errorMessage: data.error_message,
      },
    }).catch(() => {});
    return encryptFlowResponse({ version: '3.0', data: { acknowledged: true } }, aesKey, iv);
  }

  const { portalKey: tokenPortal, phone } = parseFlowToken(flow_token);
  const portalKey: ExternalPortalKey =
    data.portal_key === 'fsm' || data.portal_key === 'saafai' ? data.portal_key : tokenPortal;

  if (action === 'INIT') {
    const ctx = await getCachedUserContext(portalKey, phone);
    const initial = await buildInitialFlowScreen(portalKey, phone, ctx, { singleScreen });
    logger.info('⚡ [WhatsApp Flow] INIT', {
      portalKey,
      screen: initial.screen,
      singleScreen,
      companies: ctx.companies?.length || 0,
      elapsedMs: Date.now() - startedAt,
    });
    return encryptFlowResponse({ version: '3.0', ...initial }, aesKey, iv);
  }

  if (action === 'data_exchange') {
    const ctx = await getCachedUserContext(portalKey, phone);
    const requestedCompanyId = String(data.company_id || data.fallback_company_id || '').trim();
    const comp =
      ctx.companies.find((c) => c.companyId === requestedCompanyId) || ctx.companies[0];

    if (!comp) {
      throw new Error('Authorized company not found for user');
    }

    if (screen === 'SELECT_CONTEXT' && data.event === 'company_changed') {
      const responsePayload = {
        version: '3.0',
        screen: 'SELECT_CONTEXT',
        data: buildContextScreenData(portalKey, ctx, comp),
      };
      logger.info('🔄 [WhatsApp Flow] data_exchange SELECT_CONTEXT company_changed', {
        portalKey,
        companyId: comp.companyId,
        elapsedMs: Date.now() - startedAt,
      });
      return encryptFlowResponse(responsePayload, aesKey, iv);
    }

    const isSingleScreen =
      singleScreen ||
      data.fallback_company_id !== undefined ||
      (screen === 'SELECT_FILTERS' && data.event === 'company_changed');

    const reportKey =
      screen === 'SELECT_FILTERS' && data.event === 'company_changed'
        ? comp.reports?.[0]?.reportKey
        : data.report_type || data.fallback_report_type || comp.reports?.[0]?.reportKey;
    const report = comp.reports?.find((r) => r.reportKey === reportKey) || comp.reports?.[0];

    const filterData = await buildFilterScreenData({
      portalKey,
      phone,
      comp,
      allCompanies: ctx.companies,
      report,
      selectedZoneId: data.event === 'company_changed' ? 'ALL' : data.zone_id,
      selectedWashroomId: data.event === 'company_changed' ? 'ALL' : data.washroom_id,
      showReportPicker: isSingleScreen,
      singleScreen: isSingleScreen,
    });

    const responsePayload = {
      version: '3.0',
      screen: 'SELECT_FILTERS',
      data: filterData,
    };
    logger.info('🔄 [WhatsApp Flow] data_exchange SELECT_FILTERS', {
      portalKey,
      event: data.event || 'context_submitted',
      companyId: comp.companyId,
      reportKey: report?.reportKey,
      isSingleScreen,
      elapsedMs: Date.now() - startedAt,
    });
    return encryptFlowResponse(responsePayload, aesKey, iv);
  }

  throw new Error(`Unsupported WhatsApp Flow action: ${action}`);
}

export async function buildInitialFlowScreen(
  portalKey: ExternalPortalKey,
  phone: string,
  ctx: ExternalUserContextResult,
  options?: { singleScreen?: boolean }
): Promise<{ screen: string; data: Record<string, any> }> {
  const singleScreen = Boolean(options?.singleScreen);

  if (!singleScreen) {
    // 2-screen Flow (`1985905269460388`): entry screen in routing_model is ALWAYS `SELECT_CONTEXT`.
    // Returning `SELECT_CONTEXT` for all roles avoids Meta's non-entry screen error and requires 0 filter HTTP calls on open.
    return {
      screen: 'SELECT_CONTEXT',
      data: buildContextScreenData(portalKey, ctx),
    };
  }

  // Single-screen Flow: `SELECT_FILTERS` is the sole entry screen (`routing_model: { "SELECT_FILTERS": [] }`).
  if (!ctx.found || ctx.companies.length === 0) {
    return {
      screen: 'SELECT_FILTERS',
      data: {
        portal_key: portalKey,
        company_id: EMPTY_COMPANIES_FALLBACK[0].id,
        report_type: EMPTY_REPORTS_FALLBACK[0].id,
        show_company_picker: false,
        show_report_picker: false,
        show_zone: false,
        show_washroom: false,
        show_cleaner: false,
        show_review_status: false,
        companies: EMPTY_COMPANIES_FALLBACK,
        reports: EMPTY_REPORTS_FALLBACK,
        zones: [{ id: 'ALL', title: 'All Zones' }],
        washrooms: [{ id: 'ALL', title: 'All Washrooms' }],
        cleaners: [{ id: 'ALL', title: 'All Cleaners' }],
        review_statuses: [{ id: 'ALL', title: 'All (Review Status)' }],
      },
    };
  }

  const firstComp = ctx.companies[0];
  const filterData = await buildFilterScreenData({
    portalKey,
    phone,
    comp: firstComp,
    allCompanies: ctx.companies,
    report: firstComp.reports?.[0],
    showReportPicker: true,
    singleScreen: true,
  });
  return {
    screen: 'SELECT_FILTERS',
    data: filterData,
  };
}
