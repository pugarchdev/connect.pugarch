import crypto from 'crypto';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import { getRedisClient, isRedisConnected } from '../config/redis';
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

let cachedPrivateKeys: { keys: string[]; expiresAt: number } | null = null;
const KEY_CACHE_TTL_MS = 60 * 1000;
const FLOW_CTX_REDIS_TTL_S = 300;
const FLOW_FLT_REDIS_TTL_S = 120;
const L1_CACHE_TTL_MS = 120 * 1000;
const L1_CACHE_MAX_SIZE = 500;
const ctxL1Cache = new Map<string, { data: ExternalUserContextResult; expiresAt: number }>();
const fltL1Cache = new Map<string, { data: ExternalFilterOption[]; expiresAt: number }>();

function setBoundedL1<T>(cache: Map<string, { data: T; expiresAt: number }>, key: string, data: T) {
  const now = Date.now();
  if (cache.size >= L1_CACHE_MAX_SIZE && !cache.has(key)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { data, expiresAt: now + L1_CACHE_TTL_MS });
}

export function primeFlowContextCache(portalKey: ExternalPortalKey, phone: string, ctx: ExternalUserContextResult) {
  const cacheKey = `wa_flow_ctx:${portalKey}:${phone}`;
  setBoundedL1(ctxL1Cache, cacheKey, ctx);
  const redis = getRedisClient();
  if (redis && isRedisConnected()) {
    void redis.setex(cacheKey, FLOW_CTX_REDIS_TTL_S, JSON.stringify(ctx)).catch(() => {});
  }
}

async function getConfiguredPrivateKeys(): Promise<string[]> {
  if (cachedPrivateKeys && cachedPrivateKeys.expiresAt > Date.now()) {
    return cachedPrivateKeys.keys;
  }
  const configs = await CompanyWhatsAppConfig.find({
    isActive: true,
    'reportFlowConfig.privateKey': { $exists: true, $ne: '' },
  })
    .select('reportFlowConfig.privateKey')
    .lean();

  const keys = configs
    .map((cfg) => cfg?.reportFlowConfig?.privateKey)
    .filter((pk): pk is string => Boolean(pk));

  cachedPrivateKeys = { keys, expiresAt: Date.now() + KEY_CACHE_TTL_MS };
  return keys;
}

async function decryptFlowRequestFromConfigs(body: EncryptedFlowBody) {
  let keys = await getConfiguredPrivateKeys();
  for (const pk of keys) {
    try {
      return decryptWithKey(body, pk);
    } catch {
      // Try next key
    }
  }
  // Cache miss fallback: refresh keys once in case a new key was just registered
  cachedPrivateKeys = null;
  keys = await getConfiguredPrivateKeys();
  for (const pk of keys) {
    try {
      return decryptWithKey(body, pk);
    } catch {
      // Try next key
    }
  }
  throw new Error('Unable to decrypt WhatsApp Flow request with any configured private key');
}

async function getCachedUserContext(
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
    primeFlowContextCache(portalKey, phone, fresh);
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
  const cacheKey = `wa_flow_flt:${portalKey}:${companyId}:${filterKey}:${z}:${w}`;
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
    const id = String(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      title: String(item.title || id).trim().slice(0, maxLen) || id,
    });
    if (result.length >= 200) break;
  }
  return result;
}

function withAllOption(options: ExternalFilterOption[], allLabel: string) {
  const mapped = toDropdownItems(options);
  return [{ id: 'ALL', title: allLabel }, ...mapped.filter((o) => o.id !== 'ALL')].slice(0, 200);
}

const STATIC_REVIEW_OPTIONS: ExternalFilterOption[] = [
  { id: 'reviewed', title: 'Reviewed' },
  { id: 'unreviewed', title: 'Unreviewed' },
];

async function buildFilterScreenData(params: {
  portalKey: ExternalPortalKey;
  phone: string;
  comp: ExternalPortalCompany;
  report?: ExternalReportDefinition;
  selectedZoneId?: string;
  selectedWashroomId?: string;
  showReportPicker: boolean;
}) {
  const { portalKey, phone, comp, report, selectedZoneId, selectedWashroomId, showReportPicker } = params;
  const roleUpper = String(comp.role || '').toUpperCase();
  const isCleaner = roleUpper.includes('CLEANER');
  const extraFilters = Array.isArray(report?.extraFilters) ? report!.extraFilters : [];
  const hasFilterDefs = extraFilters.length > 0;

  const showZone = !isCleaner && (!hasFilterDefs || extraFilters.includes('type_id'));
  const showWashroom = !isCleaner && (!hasFilterDefs || extraFilters.includes('location_id'));
  const showCleaner = !isCleaner && (!hasFilterDefs || extraFilters.includes('cleaner_id'));
  const showReviewStatus = !hasFilterDefs || extraFilters.includes('review_filter');

  const zoneFilterObj: Record<string, unknown> = {};
  if (selectedZoneId && selectedZoneId !== 'ALL') {
    zoneFilterObj.type_id = selectedZoneId;
  }
  const washroomFilterObj: Record<string, unknown> = { ...zoneFilterObj };
  if (selectedWashroomId && selectedWashroomId !== 'ALL') {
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

  const reports = toDropdownItems(
    (comp.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
  );

  return {
    portal_key: portalKey,
    company_id: comp.companyId,
    report_type: report?.reportKey || comp.reports?.[0]?.reportKey || '',
    show_report_picker: showReportPicker && reports.length > 0,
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
}

export async function handleWhatsAppFlowEndpoint(rawBody: EncryptedFlowBody): Promise<string> {
  const { decryptedBody, aesKey, iv } = await decryptFlowRequestFromConfigs(rawBody);
  const { action, screen, data = {}, flow_token } = decryptedBody;

  let responsePayload: Record<string, any>;

  if (action === 'ping') {
    responsePayload = { data: { status: 'active' } };
    return encryptFlowResponse(responsePayload, aesKey, iv);
  }

  if (data?.error) {
    console.error('⚠️ WhatsApp Flow client error notification:', data.error, data.error_message);
    return encryptFlowResponse({ data: { acknowledged: true } }, aesKey, iv);
  }

  const { portalKey: tokenPortal, phone } = parseFlowToken(flow_token);
  const portalKey: ExternalPortalKey =
    data.portal_key === 'fsm' || data.portal_key === 'saafai' ? data.portal_key : tokenPortal;

  if (action === 'INIT') {
    const ctx = await getCachedUserContext(portalKey, phone);
    return encryptFlowResponse(await buildInitialFlowScreen(portalKey, phone, ctx), aesKey, iv);
  }

  if (action === 'data_exchange') {
    const ctx = await getCachedUserContext(portalKey, phone);
    const comp =
      ctx.companies.find((c) => c.companyId === data.company_id) || ctx.companies[0];

    if (!comp) {
      throw new Error('Authorized company not found for user');
    }

    if (screen === 'SELECT_CONTEXT' && data.event === 'company_changed') {
      responsePayload = {
        screen: 'SELECT_CONTEXT',
        data: {
          portal_key: portalKey,
          companies: toDropdownItems(
            ctx.companies.map((c) => ({ id: c.companyId, title: c.companyName }))
          ),
          reports: (() => {
            const items = toDropdownItems(
              (comp.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
            );
            return items.length > 0 ? items : [{ id: 'none', title: 'No Reports Available' }];
          })(),
        },
      };
      return encryptFlowResponse(responsePayload, aesKey, iv);
    }

    const reportKey = data.report_type || data.fallback_report_type || comp.reports?.[0]?.reportKey;
    const report = comp.reports?.find((r) => r.reportKey === reportKey) || comp.reports?.[0];
    const isFilterRefresh = data.event === 'filter_changed';

    const filterData = await buildFilterScreenData({
      portalKey,
      phone,
      comp,
      report,
      selectedZoneId: data.zone_id,
      selectedWashroomId: data.washroom_id,
      showReportPicker: isFilterRefresh ? ctx.companies.length === 1 : false,
    });

    responsePayload = {
      screen: 'SELECT_FILTERS',
      data: filterData,
    };
    return encryptFlowResponse(responsePayload, aesKey, iv);
  }

  throw new Error(`Unsupported WhatsApp Flow action: ${action}`);
}

export async function buildInitialFlowScreen(
  portalKey: ExternalPortalKey,
  phone: string,
  ctx: ExternalUserContextResult
): Promise<{ screen: string; data: Record<string, any> }> {
  if (!ctx.found || ctx.companies.length === 0) {
    return {
      screen: 'SELECT_FILTERS',
      data: {
        portal_key: portalKey,
        company_id: '',
        report_type: '',
        show_report_picker: false,
        show_zone: false,
        show_washroom: false,
        show_cleaner: false,
        show_review_status: false,
        reports: [],
        zones: [{ id: 'ALL', title: 'All Zones' }],
        washrooms: [{ id: 'ALL', title: 'All Washrooms' }],
        cleaners: [{ id: 'ALL', title: 'All Cleaners' }],
        review_statuses: [{ id: 'ALL', title: 'All (Review Status)' }],
      },
    };
  }

  if (ctx.companies.length > 1) {
    const firstComp = ctx.companies[0];
    // Pre-warm first company's filters in background so Next click is instant
    void buildFilterScreenData({
      portalKey,
      phone,
      comp: firstComp,
      report: firstComp.reports?.[0],
      showReportPicker: false,
    }).catch(() => {});

    return {
      screen: 'SELECT_CONTEXT',
      data: {
        portal_key: portalKey,
        companies: toDropdownItems(
          ctx.companies.map((c) => ({ id: c.companyId, title: c.companyName }))
        ),
        reports: (() => {
          const items = toDropdownItems(
            (firstComp.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
          );
          return items.length > 0 ? items : [{ id: 'none', title: 'No Reports Available' }];
        })(),
      },
    };
  }

  const singleComp = ctx.companies[0];
  const filterData = await buildFilterScreenData({
    portalKey,
    phone,
    comp: singleComp,
    report: singleComp.reports?.[0],
    showReportPicker: true,
  });
  return {
    screen: 'SELECT_FILTERS',
    data: filterData,
  };
}
