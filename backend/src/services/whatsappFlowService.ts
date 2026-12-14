import crypto from 'crypto';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import Company from '../models/Company';
import Department from '../models/Department';
import CitizenProfile from '../models/CitizenProfile';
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
  isSingleEmployeeOnlyReport,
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
const FLOW_CTX_REDIS_TTL_S = 600;
const FLOW_FLT_REDIS_TTL_S = 600;
const REDIS_WRITE_TIMEOUT_MS = 1500;
const L1_CACHE_TTL_MS = 120 * 1000;
const L1_CACHE_MAX_SIZE = 500;
const ctxL1Cache = new Map<string, { data: ExternalUserContextResult; expiresAt: number }>();
const fltL1Cache = new Map<string, { data: ExternalFilterOption[]; expiresAt: number }>();
const inflightCtxRequests = new Map<string, Promise<ExternalUserContextResult>>();
const inflightFltRequests = new Map<string, Promise<ExternalFilterOption[]>>();

export function invalidateFlowKeyCache(): void {
  cachedPrivateKeys = null;
}

export function clearFlowServiceCaches(): void {
  cachedPrivateKeys = null;
  ctxL1Cache.clear();
  fltL1Cache.clear();
}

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

async function writeRedisWithTimeout(
  key: string,
  ttlSeconds: number,
  value: string,
  timeoutMs = REDIS_WRITE_TIMEOUT_MS
): Promise<void> {
  const redis = getRedisClient();
  if (!redis || !isRedisConnected()) return;
  try {
    await Promise.race([
      redis.setex(key, ttlSeconds, value),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } catch {
    // ignore Redis write error
  }
}

export async function primeFlowContextCache(
  portalKey: ExternalPortalKey,
  phone: string,
  ctx: ExternalUserContextResult
): Promise<void> {
  const cacheKey = `wa_flow_ctx:${portalKey}:${phone}`;
  setBoundedL1(ctxL1Cache, cacheKey, ctx);
  await writeRedisWithTimeout(cacheKey, FLOW_CTX_REDIS_TTL_S, JSON.stringify(ctx));
}

async function getConfiguredFlowEntries(): Promise<ConfiguredFlowKeyEntry[]> {
  if (cachedPrivateKeys && cachedPrivateKeys.expiresAt > Date.now()) {
    return cachedPrivateKeys.entries;
  }
  const configs = await CompanyWhatsAppConfig.find({
    isActive: true,
    $or: [
      { 'reportFlowConfig.privateKey': { $exists: true, $ne: '' } },
      { 'grievanceFlowConfig.privateKey': { $exists: true, $ne: '' } },
    ],
  })
    .select(
      'companyId reportFlowConfig.privateKey reportFlowConfig.singleScreen grievanceFlowConfig.privateKey grievanceFlowConfig.singleScreen'
    )
    .lean();

  const entries: ConfiguredFlowKeyEntry[] = [];
  const seenKeys = new Set<string>();
  for (const cfg of configs) {
    const companyId = cfg.companyId ? String(cfg.companyId) : '';
    const rKey = cfg?.reportFlowConfig?.privateKey;
    if (rKey && !seenKeys.has(rKey)) {
      seenKeys.add(rKey);
      entries.push({
        privateKey: rKey,
        singleScreen: Boolean(cfg.reportFlowConfig?.singleScreen),
        companyId,
      });
    }
    const gKey = cfg?.grievanceFlowConfig?.privateKey;
    if (gKey && !seenKeys.has(gKey)) {
      seenKeys.add(gKey);
      entries.push({
        privateKey: gKey,
        singleScreen: cfg.grievanceFlowConfig?.singleScreen !== false,
        companyId,
      });
    }
  }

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
  const existing = inflightCtxRequests.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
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
      await primeFlowContextCache(portalKey, phone, fresh);
    }
    return fresh;
  })();

  inflightCtxRequests.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflightCtxRequests.delete(cacheKey);
  }
}

export function buildFilterCacheKey(
  portalKey: ExternalPortalKey,
  companyId: string,
  phone: string,
  filterKey: string,
  selectedFilters: Record<string, unknown> = {}
): string {
  const activeEntries = Object.entries(selectedFilters || {})
    .map(([k, v]) => [k.trim(), v === undefined || v === null ? '' : String(v).trim()] as const)
    .filter(([k, v]) => Boolean(k) && Boolean(v) && v.toUpperCase() !== 'ALL')
    .sort(([a], [b]) => a.localeCompare(b));

  const serializedFilters =
    activeEntries.length > 0
      ? activeEntries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
      : 'ALL';

  // Include phone in cache key because filter options are role-scoped per user on Saafai/FSM
  return `wa_flow_flt:${portalKey}:${companyId}:${phone}:${filterKey}:${serializedFilters}`;
}

export async function getCachedFilterOptions(
  portalKey: ExternalPortalKey,
  phone: string,
  companyId: string,
  filterKey: string,
  selectedFilters: Record<string, unknown> = {}
): Promise<ExternalFilterOption[]> {
  const cacheKey = buildFilterCacheKey(portalKey, companyId, phone, filterKey, selectedFilters);
  const l1 = fltL1Cache.get(cacheKey);
  if (l1 && l1.expiresAt > Date.now()) {
    return l1.data;
  }
  const existing = inflightFltRequests.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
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
    await writeRedisWithTimeout(cacheKey, FLOW_FLT_REDIS_TTL_S, JSON.stringify(fresh));
    return fresh;
  })();

  inflightFltRequests.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflightFltRequests.delete(cacheKey);
  }
}

export async function prewarmCompanyFilters(
  portalKey: ExternalPortalKey,
  phone: string,
  comp?: ExternalPortalCompany
): Promise<void> {
  if (!comp?.companyId) return;
  let keysToWarm: string[] = [];

  if (portalKey === 'fsm') {
    const seenKeys = new Set<string>();
    let hasReportWithoutDefs = false;
    for (const r of comp.reports || []) {
      if (Array.isArray(r.extraFilters)) {
        for (const fk of r.extraFilters) {
          if (fk) seenKeys.add(fk);
        }
      } else {
        hasReportWithoutDefs = true;
      }
    }
    if (hasReportWithoutDefs) {
      seenKeys.add('client_id');
      seenKeys.add('site_id');
      seenKeys.add('user_id');
    }
    keysToWarm = Array.from(seenKeys);
  } else {
    const roleUpper = String(comp.role || '').toUpperCase();
    const isCleaner = roleUpper.includes('CLEANER');
    keysToWarm = isCleaner ? ['location_id'] : ['type_id', 'location_id', 'cleaner_id'];
  }

  if (keysToWarm.length === 0) return;

  await Promise.allSettled(
    keysToWarm.map(async (filterKey) => {
      const embedded = comp.filterOptions?.[filterKey];
      if (Array.isArray(embedded) && embedded.length > 0) {
        const cacheKey = buildFilterCacheKey(portalKey, comp.companyId, phone, filterKey, {});
        setBoundedL1(fltL1Cache, cacheKey, embedded);
        await writeRedisWithTimeout(cacheKey, FLOW_FLT_REDIS_TTL_S, JSON.stringify(embedded));
        return;
      }
      await getCachedFilterOptions(portalKey, phone, comp.companyId, filterKey, {});
    })
  );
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

function cleanFilterSelectionValue(v: unknown): string {
  if (v === undefined || v === null) return 'ALL';
  const s = String(v).trim();
  if (
    !s ||
    s === 'undefined' ||
    s === 'null' ||
    /^\$\{.*\}$/.test(s) ||
    s.toUpperCase() === 'ALL'
  ) {
    return 'ALL';
  }
  return s;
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

const STATIC_FSM_STATUS_OPTIONS: ExternalFilterOption[] = [
  { id: 'present', title: 'Present' },
  { id: 'absent', title: 'Absent' },
];

function buildFormatOptions(report?: ExternalReportDefinition): {
  fileFormats: Array<{ id: string; title: string }>;
  defaultFormat: string;
} {
  const rawFormats =
    Array.isArray(report?.formats) && report!.formats.length > 0
      ? report!.formats
      : ['pdf', 'xlsx'];
  const seen = new Set<string>();
  const fileFormats: Array<{ id: string; title: string }> = [];
  for (const f of rawFormats) {
    const id = String(f || '').trim().toLowerCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    fileFormats.push({ id, title: id.toUpperCase().slice(0, 30) });
  }
  if (fileFormats.length === 0) {
    fileFormats.push({ id: 'pdf', title: 'PDF' });
  }
  const requestedDefault = String(report?.defaultFormat || '').trim().toLowerCase();
  const defaultFormat = fileFormats.some((f) => f.id === requestedDefault)
    ? requestedDefault
    : fileFormats[0].id;
  return { fileFormats, defaultFormat };
}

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

export async function buildFilterScreenData(params: {
  portalKey: ExternalPortalKey;
  portalLabel?: string;
  phone: string;
  comp: ExternalPortalCompany;
  allCompanies?: ExternalPortalCompany[];
  report?: ExternalReportDefinition;
  selectedZoneId?: string;
  selectedWashroomId?: string;
  selectedCleanerId?: string;
  selectedReviewStatus?: string;
  selectedClientId?: string;
  selectedSiteId?: string;
  selectedUserId?: string;
  selectedStatus?: string;
  selectedDatePreset?: string;
  selectedFileFormat?: string;
  showReportPicker: boolean;
  singleScreen?: boolean;
}) {
  const {
    portalKey,
    portalLabel,
    phone,
    comp,
    allCompanies,
    report,
    selectedZoneId,
    selectedWashroomId,
    selectedCleanerId,
    selectedReviewStatus,
    selectedClientId,
    selectedSiteId,
    selectedUserId,
    selectedStatus,
    selectedDatePreset,
    selectedFileFormat,
    showReportPicker,
    singleScreen,
  } = params;
  const roleUpper = String(comp.role || '').toUpperCase();
  const isCleaner = roleUpper.includes('CLEANER');
  const hasFilterDefs = Array.isArray(report?.extraFilters);
  const extraFilters = hasFilterDefs ? report!.extraFilters! : [];
  const hasZeroExtraFilters = hasFilterDefs && extraFilters.length === 0;

  const isFsm = portalKey === 'fsm';
  const isSaafai = portalKey === 'saafai';
  const showZone =
    isSaafai && !hasZeroExtraFilters && !isCleaner && (!hasFilterDefs || extraFilters.includes('type_id'));
  const wantsWashroom =
    isSaafai && !hasZeroExtraFilters && (!hasFilterDefs || extraFilters.includes('location_id'));
  const showCleaner =
    isSaafai && !hasZeroExtraFilters && !isCleaner && (!hasFilterDefs || extraFilters.includes('cleaner_id'));
  const showReviewStatus =
    isSaafai && !hasZeroExtraFilters && (!hasFilterDefs || extraFilters.includes('review_filter'));

  const showClient =
    isFsm && !hasZeroExtraFilters && (!hasFilterDefs || extraFilters.includes('client_id'));
  const showSite =
    isFsm && !hasZeroExtraFilters && (!hasFilterDefs || extraFilters.includes('site_id'));
  const showUser =
    isFsm && !hasZeroExtraFilters && (!hasFilterDefs || extraFilters.includes('user_id'));
  const showStatus =
    isFsm && !hasZeroExtraFilters && extraFilters.includes('status');

  const cleanZone = cleanFilterSelectionValue(selectedZoneId);
  const zoneFilterObj: Record<string, unknown> = {};
  if (cleanZone !== 'ALL') {
    zoneFilterObj.type_id = cleanZone;
  }
  const cleanWashroom = cleanFilterSelectionValue(selectedWashroomId);
  const washroomFilterObj: Record<string, unknown> = { ...zoneFilterObj };
  if (cleanWashroom !== 'ALL') {
    washroomFilterObj.location_id = cleanWashroom;
  }

  const cleanClient = cleanFilterSelectionValue(selectedClientId);
  const clientFilterObj: Record<string, unknown> = {};
  if (cleanClient !== 'ALL') {
    clientFilterObj.client_id = cleanClient;
  }
  const cleanSite = cleanFilterSelectionValue(selectedSiteId);
  const siteFilterObj: Record<string, unknown> = { ...clientFilterObj };
  if (cleanSite !== 'ALL') {
    siteFilterObj.site_id = cleanSite;
  }

  const [
    zonesRaw,
    washroomsRaw,
    cleanersRaw,
    clientsRaw,
    sitesRaw,
    usersRaw,
    fetchedStatusesRaw,
  ] = await Promise.all([
    showZone
      ? (comp.filterOptions?.type_id?.length
          ? Promise.resolve(comp.filterOptions.type_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'type_id', {}))
      : Promise.resolve([]),
    wantsWashroom
      ? (!zoneFilterObj.type_id && comp.filterOptions?.location_id?.length
          ? Promise.resolve(comp.filterOptions.location_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'location_id', zoneFilterObj))
      : Promise.resolve([]),
    showCleaner
      ? (!washroomFilterObj.type_id && !washroomFilterObj.location_id && comp.filterOptions?.cleaner_id?.length
          ? Promise.resolve(comp.filterOptions.cleaner_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'cleaner_id', washroomFilterObj))
      : Promise.resolve([]),
    showClient
      ? (comp.filterOptions?.client_id?.length
          ? Promise.resolve(comp.filterOptions.client_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'client_id', {}))
      : Promise.resolve([]),
    showSite
      ? (!clientFilterObj.client_id && comp.filterOptions?.site_id?.length
          ? Promise.resolve(comp.filterOptions.site_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'site_id', clientFilterObj))
      : Promise.resolve([]),
    showUser
      ? (!siteFilterObj.client_id && !siteFilterObj.site_id && comp.filterOptions?.user_id?.length
          ? Promise.resolve(comp.filterOptions.user_id)
          : getCachedFilterOptions(portalKey, phone, comp.companyId, 'user_id', siteFilterObj))
      : Promise.resolve([]),
    showStatus
      ? getCachedFilterOptions(portalKey, phone, comp.companyId, 'status', {})
      : Promise.resolve([]),
  ]);

  const nonAllWashrooms = washroomsRaw.filter(
    (o) => String(o?.id ?? '').trim().toUpperCase() !== 'ALL'
  );
  const showWashroom = wantsWashroom && (!isCleaner || nonAllWashrooms.length > 1);
  const reviewRaw = showReviewStatus ? (comp.filterOptions?.review_filter || []) : [];
  const statusesResolved = showStatus
    ? (fetchedStatusesRaw.length > 0
        ? fetchedStatusesRaw
        : comp.filterOptions?.status?.length
        ? comp.filterOptions.status
        : STATIC_FSM_STATUS_OPTIONS)
    : [];

  const parsedReports = toDropdownItems(
    (comp.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
  );
  const reports = parsedReports.length > 0 ? parsedReports : EMPTY_REPORTS_FALLBACK;
  const resolvedReportType = report?.reportKey || comp.reports?.[0]?.reportKey || reports[0].id;
  const { fileFormats, defaultFormat } = buildFormatOptions(report);

  const zones = withAllOption(zonesRaw, 'All Zones');
  const washrooms = withAllOption(washroomsRaw, 'All Washrooms');
  const cleaners = withAllOption(cleanersRaw, 'All Cleaners');
  const review_statuses = withAllOption(
    showReviewStatus ? (reviewRaw.length > 0 ? reviewRaw : STATIC_REVIEW_OPTIONS) : [],
    'All (Review Status)'
  );
  const clients = withAllOption(clientsRaw, 'All Clients');
  const sites = withAllOption(sitesRaw, 'All Sites');
  const singleEmployeeOnly = isFsm && showUser && isSingleEmployeeOnlyReport(report);
  const nonAllUsers = toDropdownItems(
    usersRaw.filter((o) => String(o?.id ?? '').trim().toUpperCase() !== 'ALL')
  );
  const users =
    singleEmployeeOnly && nonAllUsers.length > 0
      ? nonAllUsers
      : withAllOption(usersRaw, 'All Employees');
  const statuses = withAllOption(statusesResolved, 'All Statuses');
  const resolveSelectedOption = (val: unknown, opts: Array<{ id: string }>, fallback = 'ALL') => {
    const cleaned = cleanFilterSelectionValue(val);
    if (cleaned === 'ALL') return fallback;
    return opts.some((o) => o.id === cleaned) ? cleaned : fallback;
  };
  const rawDatePreset = cleanFilterSelectionValue(selectedDatePreset).toUpperCase();
  const resolvedDatePreset =
    rawDatePreset === 'THIS_MONTH' || rawDatePreset === 'CUSTOM' ? rawDatePreset : 'TODAY';
  const rawFormat = cleanFilterSelectionValue(selectedFileFormat).toLowerCase();
  const resolvedDefaultFormat =
    rawFormat !== 'all' && fileFormats.some((f) => f.id === rawFormat)
      ? rawFormat
      : defaultFormat;

  const baseData: Record<string, any> = {
    portal_key: portalKey,
    portal_label: portalLabel || (isFsm ? 'FSM Portal' : 'Saafai Portal'),
    company_id: comp.companyId,
    report_type: resolvedReportType,
    default_format: resolvedDefaultFormat,
    selected_zone_id: showZone ? resolveSelectedOption(cleanZone, zones) : 'ALL',
    selected_washroom_id: showWashroom ? resolveSelectedOption(cleanWashroom, washrooms) : 'ALL',
    selected_cleaner_id: showCleaner ? resolveSelectedOption(selectedCleanerId, cleaners) : 'ALL',
    selected_review_status: showReviewStatus
      ? resolveSelectedOption(selectedReviewStatus, review_statuses)
      : 'ALL',
    selected_client_id: showClient ? resolveSelectedOption(cleanClient, clients) : 'ALL',
    selected_site_id: showSite ? resolveSelectedOption(cleanSite, sites) : 'ALL',
    selected_user_id: showUser
      ? resolveSelectedOption(
          selectedUserId,
          users,
          singleEmployeeOnly && users.length > 0 ? users[0].id : 'ALL'
        )
      : 'ALL',
    selected_status: showStatus ? resolveSelectedOption(selectedStatus, statuses) : 'ALL',
    selected_date_preset: resolvedDatePreset,
    show_report_picker: showReportPicker && parsedReports.length > 0,
    show_zone: showZone,
    show_washroom: showWashroom,
    show_cleaner: showCleaner,
    show_review_status: showReviewStatus,
    show_client: showClient,
    show_site: showSite,
    show_user: showUser,
    show_status: showStatus,
    show_date_range: report?.requiresDateRange !== false,
    reports,
    zones,
    washrooms,
    cleaners,
    review_statuses,
    clients,
    sites,
    users,
    statuses,
    file_formats: fileFormats,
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

function parseGrievanceFlowToken(flowToken?: string): {
  isGrievance: boolean;
  companyId: string;
  lang: 'en' | 'hi' | 'or';
  phone: string;
} {
  const raw = String(flowToken || '').trim();
  if (raw.startsWith('grievance:')) {
    const parts = raw.split(':');
    const maybeLang = (parts[2] || '').trim().toLowerCase();
    if (parts.length >= 4 && (maybeLang === 'en' || maybeLang === 'hi' || maybeLang === 'or')) {
      return {
        isGrievance: true,
        companyId: (parts[1] || '').trim(),
        lang: maybeLang,
        phone: parts.slice(3).join(':').trim(),
      };
    }
    return {
      isGrievance: true,
      companyId: (parts[1] || '').trim(),
      lang: 'en',
      phone: parts.slice(2).join(':').trim(),
    };
  }
  return { isGrievance: false, companyId: '', lang: 'en', phone: '' };
}

const GRIEVANCE_FLOW_LABELS: Record<'en' | 'hi' | 'or', Record<string, string>> = {
  en: {
    screen_title: 'Submit Grievance',
    lbl_name: 'Your Full Name',
    lbl_dept: 'Department / Category',
    lbl_subdept: 'Office / Sub-Department (Optional)',
    lbl_desc: 'Grievance Details (15-1000 chars)',
    lbl_location: 'Location / Landmark (Optional)',
    lbl_photo: 'Upload Supporting Photo (Optional)',
    lbl_photo_desc: 'Attach up to 3 photos from camera or gallery',
    lbl_whatsapp_media: 'I also want to share Video or WhatsApp Pin Location after submit',
    lbl_data_consent: 'I consent to process my details for grievance registration & resolution',
    lbl_notif_consent: 'Send me grievance status updates on WhatsApp',
    lbl_submit: 'Submit Grievance',
    none_option: 'General / Not Applicable',
  },
  hi: {
    screen_title: 'शिकायत दर्ज करें',
    lbl_name: 'आपका पूरा नाम',
    lbl_dept: 'विभाग / श्रेणी',
    lbl_subdept: 'कार्यालय / उप-विभाग (वैकल्पिक)',
    lbl_desc: 'शिकायत विवरण (15-1000 अक्षर)',
    lbl_location: 'स्थान / पता (वैकल्पिक)',
    lbl_photo: 'सहायक फोटो अपलोड करें (वैकल्पिक)',
    lbl_photo_desc: 'कैमरा या गैलरी से अधिकतम 3 फोटो संलग्न करें',
    lbl_whatsapp_media: 'मैं सबमिट के बाद वीडियो या व्हाट्सएप लोकेशन भी साझा करना चाहता हूँ',
    lbl_data_consent: 'मैं शिकायत पंजीकरण और समाधान के लिए डेटा प्रोसेसिंग की सहमति देता हूँ',
    lbl_notif_consent: 'व्हाट्सएप पर शिकायत स्थिति अपडेट भेजें',
    lbl_submit: 'शिकायत दर्ज करें',
    none_option: 'सामान्य / लागू नहीं',
  },
  or: {
    screen_title: 'ଅଭିଯୋଗ ଦାଖଲ',
    lbl_name: 'ଆପଣଙ୍କ ପୂର୍ଣ୍ଣ ନାମ',
    lbl_dept: 'ବିଭାଗ / ବର୍ଗ',
    lbl_subdept: 'କାର୍ଯ୍ୟାଳୟ / ଉପ-ବିଭାଗ (ବୈକଳ୍ପିକ)',
    lbl_desc: 'ଅଭିଯୋଗ ବିବରଣୀ (15-1000 ଅକ୍ଷର)',
    lbl_location: 'ସ୍ଥାନ / ଠିକଣା (ବୈକଳ୍ପିକ)',
    lbl_photo: 'ସହାୟକ ଫଟୋ ଅପଲୋଡ୍ (ବୈକଳ୍ପିକ)',
    lbl_photo_desc: 'କ୍ୟାମେରା କିମ୍ବା ଗ୍ୟାଲେରୀରୁ ସର୍ବାଧିକ 3ଟି ଫଟୋ ଦିଅନ୍ତୁ',
    lbl_whatsapp_media: 'ସବମିଟ୍ ପରେ ମୁଁ ଭିଡିଓ କିମ୍ବା ହ୍ୱାଟସ୍‌ଆପ୍ ଲୋକେସନ୍ ମଧ୍ୟ ପଠାଇବାକୁ ଚାହେଁ',
    lbl_data_consent: 'ଅଭିଯୋଗ ପଞ୍ଜିକରଣ ଓ ସମାଧାନ ପାଇଁ ମୋ ତଥ୍ୟ ବ୍ୟବହାର କରିବାକୁ ମୁଁ ସମ୍ମତି ଦେଉଛି',
    lbl_notif_consent: 'ହ୍ୱାଟସ୍‌ଆପ୍‌ରେ ଅଭିଯୋଗ ସ୍ଥିତି ଅପଡେଟ୍ ପଠାନ୍ତୁ',
    lbl_submit: 'ଅଭିଯୋଗ ଦାଖଲ କରନ୍ତୁ',
    none_option: 'ସାଧାରଣ / ପ୍ରଯୁଜ୍ୟ ନୁହେଁ',
  },
};

export async function buildGrievanceFlowScreenData(params: {
  companyId: string;
  companyName?: string;
  phone?: string;
  lang?: 'en' | 'hi' | 'or';
  selectedDepartmentId?: string;
}): Promise<Record<string, any>> {
  const { companyId, companyName, phone, lang = 'en', selectedDepartmentId } = params;
  const labels = GRIEVANCE_FLOW_LABELS[lang] || GRIEVANCE_FLOW_LABELS.en;

  const [companyDoc, parentDepts, citizen] = await Promise.all([
    companyName
      ? Promise.resolve(null)
      : Company.findById(companyId).select('name').lean().catch(() => null),
    Department.find({
      companyId,
      isActive: true,
      $or: [{ parentDepartmentId: null }, { parentDepartmentId: { $exists: false } }],
    })
      .select('_id name nameTranslations')
      .sort({ name: 1 })
      .lean(),
    phone
      ? CitizenProfile.findOne({
          companyId,
          $or: [{ phone_number: phone }, { phoneNumber: phone }],
        })
          .select('name')
          .lean()
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const deptItems = toDropdownItems(
    parentDepts.map((d: any) => ({
      id: String(d._id),
      title: String(d.nameTranslations?.[lang] || d.name || 'Department'),
    }))
  );
  const departments =
    deptItems.length > 0 ? deptItems : [{ id: 'GENERAL', title: 'General' }];

  const validSelected =
    selectedDepartmentId &&
    departments.some((d) => d.id === String(selectedDepartmentId).trim())
      ? String(selectedDepartmentId).trim()
      : departments[0].id;

  const subDepts =
    validSelected && validSelected !== 'GENERAL'
      ? await Department.find({
          companyId,
          isActive: true,
          parentDepartmentId: validSelected,
        })
          .select('_id name nameTranslations')
          .sort({ name: 1 })
          .lean()
      : [];

  const subDeptItems = toDropdownItems(
    subDepts.map((d: any) => ({
      id: String(d._id),
      title: String(d.nameTranslations?.[lang] || d.name || 'Sub-Department'),
    }))
  );

  return {
    screen_title: labels.screen_title,
    company_name: String(companyName || (companyDoc as any)?.name || labels.screen_title).slice(0, 80),
    default_name: String((citizen as any)?.name || '').trim().slice(0, 80),
    default_department_id: validSelected,
    show_sub_department: subDeptItems.length > 0,
    lbl_name: labels.lbl_name,
    lbl_dept: labels.lbl_dept,
    lbl_subdept: labels.lbl_subdept,
    lbl_desc: labels.lbl_desc,
    lbl_location: labels.lbl_location,
    lbl_photo: labels.lbl_photo,
    lbl_photo_desc: labels.lbl_photo_desc,
    lbl_whatsapp_media: labels.lbl_whatsapp_media,
    lbl_data_consent: labels.lbl_data_consent,
    lbl_notif_consent: labels.lbl_notif_consent,
    lbl_submit: labels.lbl_submit,
    departments,
    sub_departments:
      subDeptItems.length > 0
        ? [{ id: 'NONE', title: labels.none_option }, ...subDeptItems].slice(0, 200)
        : [{ id: 'NONE', title: labels.none_option }],
  };
}

export async function buildInitialGrievanceFlowScreen(
  company: any,
  phone: string,
  lang: 'en' | 'hi' | 'or' = 'en'
): Promise<{ screen: string; data: Record<string, any> }> {
  const data = await buildGrievanceFlowScreenData({
    companyId: String(company._id),
    companyName: company.name,
    phone,
    lang,
  });
  return {
    screen: 'SUBMIT_GRIEVANCE',
    data,
  };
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

  const grievanceToken = parseGrievanceFlowToken(flow_token);
  if (grievanceToken.isGrievance || screen === 'SUBMIT_GRIEVANCE') {
    const targetCompanyId = grievanceToken.companyId || configCompanyId;
    if (!targetCompanyId) {
      throw new Error('Company ID missing for Grievance WhatsApp Flow');
    }
    const screenData = await buildGrievanceFlowScreenData({
      companyId: targetCompanyId,
      phone: grievanceToken.phone,
      lang: grievanceToken.lang,
      selectedDepartmentId:
        action === 'data_exchange' ? String(data.department_id || '') : undefined,
    });
    logger.info(`⚡ [WhatsApp Flow] Grievance ${action}`, {
      companyId: targetCompanyId,
      showSubDept: screenData.show_sub_department,
      elapsedMs: Date.now() - startedAt,
    });
    return encryptFlowResponse(
      { version: '3.0', screen: 'SUBMIT_GRIEVANCE', data: screenData },
      aesKey,
      iv
    );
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
      ctx.companies.find((c) => String(c.companyId) === requestedCompanyId) || ctx.companies[0];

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

    const isCompanyChanged = data.event === 'company_changed';
    const isReportChanged = data.event === 'report_changed';
    const isSingleScreen =
      singleScreen ||
      data.fallback_company_id !== undefined ||
      (screen === 'SELECT_FILTERS' && isCompanyChanged);

    const reportKey =
      screen === 'SELECT_FILTERS' && isCompanyChanged
        ? comp.reports?.[0]?.reportKey
        : data.report_type || data.fallback_report_type || comp.reports?.[0]?.reportKey;
    const report = comp.reports?.find((r) => r.reportKey === reportKey) || comp.reports?.[0];

    const isActiveVal = (v: unknown) => {
      const s = String(v ?? '').trim();
      return Boolean(s) && s.toUpperCase() !== 'ALL';
    };
    const hasNewReportDefs = Array.isArray(report?.extraFilters);
    const reportAllows = (fk: string) =>
      !hasNewReportDefs || report!.extraFilters!.includes(fk);

    const isFsmPortal = portalKey === 'fsm';
    const isSaafaiPortal = portalKey === 'saafai';

    let selectedZoneId =
      isCompanyChanged || !isSaafaiPortal ? 'ALL' : cleanFilterSelectionValue(data.zone_id);
    let selectedWashroomId =
      isCompanyChanged || !isSaafaiPortal ? 'ALL' : cleanFilterSelectionValue(data.washroom_id);
    let selectedCleanerId =
      isCompanyChanged || !isSaafaiPortal ? 'ALL' : cleanFilterSelectionValue(data.cleaner_id);
    let selectedReviewStatus =
      isCompanyChanged || !isSaafaiPortal ? 'ALL' : cleanFilterSelectionValue(data.review_status);
    let selectedClientId =
      isCompanyChanged || !isFsmPortal ? 'ALL' : cleanFilterSelectionValue(data.client_id);
    let selectedSiteId =
      isCompanyChanged || !isFsmPortal ? 'ALL' : cleanFilterSelectionValue(data.site_id);
    let selectedUserId =
      isCompanyChanged || !isFsmPortal ? 'ALL' : cleanFilterSelectionValue(data.user_id);
    let selectedStatus =
      isCompanyChanged || !isFsmPortal ? 'ALL' : cleanFilterSelectionValue(data.attendance_status);
    const selectedDatePreset = isCompanyChanged ? 'TODAY' : cleanFilterSelectionValue(data.date_preset);
    const selectedFileFormat = isCompanyChanged ? '' : cleanFilterSelectionValue(data.file_format);

    if (isReportChanged) {
      if (!reportAllows('type_id')) selectedZoneId = 'ALL';
      if (!reportAllows('location_id')) selectedWashroomId = 'ALL';
      if (!reportAllows('cleaner_id')) selectedCleanerId = 'ALL';
      if (!reportAllows('review_filter')) selectedReviewStatus = 'ALL';
      if (!reportAllows('client_id')) selectedClientId = 'ALL';
      if (!reportAllows('site_id')) selectedSiteId = 'ALL';
      if (!reportAllows('user_id')) selectedUserId = 'ALL';
      if (!reportAllows('status')) selectedStatus = 'ALL';
    } else if (data.event === 'filter_changed') {
      if (isSaafaiPortal) {
        if (
          data.changed_field === 'zone_id' ||
          (isActiveVal(selectedZoneId) && String(data.washroom_id || '').trim().toUpperCase() === 'ALL')
        ) {
          selectedWashroomId = 'ALL';
        }
      }
      if (isFsmPortal) {
        if (data.changed_field === 'client_id') {
          selectedSiteId = 'ALL';
          selectedUserId = 'ALL';
        } else if (data.changed_field === 'site_id') {
          selectedUserId = 'ALL';
        } else {
          if (isActiveVal(selectedClientId) && String(data.site_id || '').trim().toUpperCase() === 'ALL') {
            selectedSiteId = 'ALL';
            selectedUserId = 'ALL';
          }
          if (isActiveVal(selectedSiteId) && String(data.user_id || '').trim().toUpperCase() === 'ALL') {
            selectedUserId = 'ALL';
          }
        }
      }
    }

    const filterDataPromise = buildFilterScreenData({
      portalKey,
      portalLabel: ctx.portalLabel,
      phone,
      comp,
      allCompanies: ctx.companies,
      report,
      selectedZoneId,
      selectedWashroomId,
      selectedCleanerId,
      selectedReviewStatus,
      selectedClientId,
      selectedSiteId,
      selectedUserId,
      selectedStatus,
      selectedDatePreset,
      selectedFileFormat,
      showReportPicker: isSingleScreen,
      singleScreen: isSingleScreen,
    });
    const shouldPrewarmAll =
      screen === 'SELECT_CONTEXT' || isCompanyChanged;
    const [filterData] = await Promise.all([
      filterDataPromise,
      shouldPrewarmAll ? prewarmCompanyFilters(portalKey, phone, comp) : Promise.resolve(),
    ]);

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
        portal_label: ctx.portalLabel || (portalKey === 'fsm' ? 'FSM Portal' : 'Saafai Portal'),
        company_id: EMPTY_COMPANIES_FALLBACK[0].id,
        report_type: EMPTY_REPORTS_FALLBACK[0].id,
        default_format: 'pdf',
        selected_zone_id: 'ALL',
        selected_washroom_id: 'ALL',
        selected_cleaner_id: 'ALL',
        selected_review_status: 'ALL',
        selected_client_id: 'ALL',
        selected_site_id: 'ALL',
        selected_user_id: 'ALL',
        selected_status: 'ALL',
        selected_date_preset: 'TODAY',
        show_company_picker: false,
        show_report_picker: false,
        show_zone: false,
        show_washroom: false,
        show_cleaner: false,
        show_review_status: false,
        show_client: false,
        show_site: false,
        show_user: false,
        show_status: false,
        show_date_range: true,
        companies: EMPTY_COMPANIES_FALLBACK,
        reports: EMPTY_REPORTS_FALLBACK,
        zones: [{ id: 'ALL', title: 'All Zones' }],
        washrooms: [{ id: 'ALL', title: 'All Washrooms' }],
        cleaners: [{ id: 'ALL', title: 'All Cleaners' }],
        review_statuses: [{ id: 'ALL', title: 'All (Review Status)' }],
        clients: [{ id: 'ALL', title: 'All Clients' }],
        sites: [{ id: 'ALL', title: 'All Sites' }],
        users: [{ id: 'ALL', title: 'All Employees' }],
        statuses: [{ id: 'ALL', title: 'All Statuses' }],
        file_formats: [{ id: 'pdf', title: 'PDF' }],
      },
    };
  }

  const firstComp = ctx.companies[0];
  const [filterData] = await Promise.all([
    buildFilterScreenData({
      portalKey,
      portalLabel: ctx.portalLabel,
      phone,
      comp: firstComp,
      allCompanies: ctx.companies,
      report: firstComp.reports?.[0],
      showReportPicker: true,
      singleScreen: true,
    }),
    prewarmCompanyFilters(portalKey, phone, firstComp),
  ]);
  return {
    screen: 'SELECT_FILTERS',
    data: filterData,
  };
}
