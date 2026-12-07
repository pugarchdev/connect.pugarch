import crypto from 'crypto';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import {
  ExternalFilterOption,
  ExternalPortalCompany,
  ExternalPortalKey,
  ExternalReportDefinition,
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

async function decryptFlowRequestFromConfigs(body: EncryptedFlowBody) {
  const configs = await CompanyWhatsAppConfig.find({
    isActive: true,
    'reportFlowConfig.privateKey': { $exists: true, $ne: '' },
  })
    .select('reportFlowConfig.privateKey')
    .lean();

  for (const cfg of configs) {
    const pk = cfg?.reportFlowConfig?.privateKey;
    if (!pk) continue;
    try {
      return decryptWithKey(body, pk);
    } catch {
      // Try next company key if multi-tenant
    }
  }
  throw new Error('Unable to decrypt WhatsApp Flow request with any configured private key');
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
  return items.slice(0, 200).map((item) => ({
    id: String(item.id),
    title: String(item.title || item.id).trim().slice(0, maxLen) || String(item.id),
  }));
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
  const isCleaner = roleUpper === 'CLEANER';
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

  const [zonesRaw, washroomsRaw, cleanersRaw, reviewRaw] = await Promise.all([
    showZone
      ? lookupExternalFilterOptions(portalKey, phone, comp.companyId, 'type_id', {})
      : Promise.resolve([]),
    showWashroom
      ? lookupExternalFilterOptions(portalKey, phone, comp.companyId, 'location_id', zoneFilterObj)
      : Promise.resolve([]),
    showCleaner
      ? lookupExternalFilterOptions(portalKey, phone, comp.companyId, 'cleaner_id', washroomFilterObj)
      : Promise.resolve([]),
    showReviewStatus
      ? lookupExternalFilterOptions(portalKey, phone, comp.companyId, 'review_filter', {})
      : Promise.resolve([]),
  ]);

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
    const ctx = await lookupExternalUserContext(portalKey, phone);
    if (!ctx.found || ctx.companies.length === 0) {
      responsePayload = {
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
      return encryptFlowResponse(responsePayload, aesKey, iv);
    }

    // Multi-company user (e.g., SUPERADMIN) -> show Company & Report screen first
    if (ctx.companies.length > 1) {
      const firstComp = ctx.companies[0];
      responsePayload = {
        screen: 'SELECT_CONTEXT',
        data: {
          portal_key: portalKey,
          companies: toDropdownItems(
            ctx.companies.map((c) => ({ id: c.companyId, title: c.companyName }))
          ),
          reports: toDropdownItems(
            (firstComp.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
          ),
        },
      };
      return encryptFlowResponse(responsePayload, aesKey, iv);
    }

    // Single-company user (ADMIN / SUPERVISOR / CLEANER) -> jump straight to 1-screen Filters & Download
    const singleComp = ctx.companies[0];
    const filterData = await buildFilterScreenData({
      portalKey,
      phone,
      comp: singleComp,
      report: singleComp.reports?.[0],
      showReportPicker: true,
    });
    responsePayload = {
      screen: 'SELECT_FILTERS',
      data: filterData,
    };
    return encryptFlowResponse(responsePayload, aesKey, iv);
  }

  if (action === 'data_exchange') {
    const ctx = await lookupExternalUserContext(portalKey, phone);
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
          reports: toDropdownItems(
            (comp.reports || []).map((r) => ({ id: r.reportKey, title: r.title }))
          ),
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
