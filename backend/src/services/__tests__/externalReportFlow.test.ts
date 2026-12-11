delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;

const origSetInterval = global.setInterval;
global.setInterval = ((...args: any[]) => {
  const handle = (origSetInterval as any)(...args);
  if (handle && typeof handle.unref === 'function') handle.unref();
  return handle;
}) as typeof setInterval;

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import mongoose from 'mongoose';

import PlatformIntegrationConfig, {
  getEffectiveIntegrationConfig,
  invalidateIntegrationConfigCache,
} from '../../models/PlatformIntegrationConfig';
import ChatbotFlow from '../../models/ChatbotFlow';
import Company from '../../models/Company';
import CompanyWhatsAppConfig from '../../models/CompanyWhatsAppConfig';
import AuditLog from '../../models/AuditLog';
import User from '../../models/User';
import {
  ExternalPortalCompany,
  ExternalUserContextResult,
  externalHttpClient,
  lookupAllPugarchPortalsForPhone,
  lookupExternalFilterOptions,
  lookupExternalUserContext,
} from '../externalReportService';
import {
  buildFilterCacheKey,
  buildFilterScreenData,
  buildInitialFlowScreen,
  clearFlowServiceCaches,
  handleWhatsAppFlowEndpoint,
  invalidateFlowKeyCache,
  prewarmCompanyFilters,
} from '../whatsappFlowService';
import {
  PUGARCH_EXTERNAL_REPORT_FLOW_ID,
  clearExternalFlowL1Cache,
  ensurePugarchExternalReportFlow,
  handleExternalReportGreetingExtension,
  handleExternalReportInteraction,
} from '../whatsappExternalReportFlow';
import { processWhatsAppMessage } from '../dynamicFlowEngine';
import { FlowCacheService } from '../flowCacheService';
import * as whatsappService from '../whatsappService';
import * as sessionService from '../sessionService';

global.setInterval = origSetInterval;

const PUGARCH_COMPANY_ID = new mongoose.Types.ObjectId('6a13963add261699de249175');

function makePugarchCompany(overrides: Record<string, any> = {}) {
  return {
    _id: PUGARCH_COMPANY_ID,
    companyId: 'CMP000003',
    name: 'PugArch Technology Pvt Ltd',
    whatsappConfig: {
      isActive: true,
      phoneNumberId: '1037629036097222',
      reportFlowConfig: {
        enabled: false,
        flowId: '',
        flowMode: 'published',
        singleScreen: true,
      },
    },
    ...overrides,
  };
}

function makeSession(overrides: Partial<sessionService.UserSession> = {}): sessionService.UserSession {
  return {
    companyId: 'CMP000003',
    phoneNumber: '919876543210',
    language: 'en',
    step: 'start',
    data: {},
    lastActivity: new Date(),
    hasConsent: true,
    ...overrides,
  };
}

function setupIntegrationConfigs(
  t: test.TestContext,
  configs: Record<'saafai' | 'fsm', { enabled: boolean; baseUrl?: string; apiKey?: string } | null>
) {
  t.mock.method(PlatformIntegrationConfig, 'findOne', (query: any) => ({
    lean: async () => {
      const key = String(query?.key || '').toLowerCase() as 'saafai' | 'fsm';
      const cfg = configs[key];
      if (!cfg) return null;
      return {
        key,
        name: key === 'fsm' ? 'FSM' : 'Saafai',
        enabled: cfg.enabled,
        baseUrl: cfg.baseUrl ?? `https://${key}.example.test`,
        apiKey: cfg.apiKey ?? `${key}-secret-key`,
        authHeader: 'x-api-key',
        timeoutMs: 5000,
      };
    },
  }));
}

function setupDefaultDbStubs(t: test.TestContext, flowDocOverride?: any) {
  t.mock.method(AuditLog, 'create', async () => ({ _id: new mongoose.Types.ObjectId() } as any));
  t.mock.method(User, 'findOne', () => ({
    select: () => ({
      lean: async () => ({ _id: new mongoose.Types.ObjectId() }),
    }),
  }));
  t.mock.method(FlowCacheService, 'invalidateCompanyCache', async () => {});
  t.mock.method(FlowCacheService, 'getCachedFlow', async () => null);
  t.mock.method(FlowCacheService, 'cacheFlow', async () => {});

  const defaultFlowDoc = flowDocOverride ?? {
    _id: new mongoose.Types.ObjectId('6b11176405eead9e66621845'),
    companyId: PUGARCH_COMPANY_ID,
    flowId: PUGARCH_EXTERNAL_REPORT_FLOW_ID,
    flowName: 'Saafai & FSM Reports',
    isActive: true,
    startStepId: 'start',
    triggers: [
      { triggerType: 'keyword', triggerValue: 'hi', startStepId: 'start' },
      { triggerType: 'keyword', triggerValue: 'reports', startStepId: 'start' },
      { triggerType: 'keyword', triggerValue: 'report', startStepId: 'start' },
    ],
    steps: [
      { stepId: 'start', stepType: 'start', stepName: 'Start', nextStepId: 'portal_prompt' },
      {
        stepId: 'select_date_range',
        stepType: 'buttons',
        stepName: 'Select Date Range',
        buttons: [
          { id: 'ext_report_date_today', title: 'Today' },
          { id: 'ext_report_date_month', title: 'This Month' },
          { id: 'ext_report_date_custom', title: 'Custom Date Range' },
        ],
      },
    ],
    nodes: [{ id: 'start', type: 'start' }],
    edges: [],
    save: async function () {
      return this;
    },
  };

  t.mock.method(Company, 'findOne', () => ({
    select: () => ({
      lean: async () => ({ _id: PUGARCH_COMPANY_ID, companyId: 'CMP000003' }),
    }),
  }));
  t.mock.method(CompanyWhatsAppConfig, 'findOne', () => ({
    lean: async () => ({
      companyId: PUGARCH_COMPANY_ID,
      isActive: true,
      activeFlows: [],
    }),
  }));

  t.mock.method(ChatbotFlow, 'findOne', (query: any) => {
    // When checking for other active flows
    if (query?._id?.$ne) {
      return {
        select: () => ({
          lean: async () => null,
        }),
      } as any;
    }
    if (query?.['triggers.triggerValue']) {
      return {
        sort: async () => defaultFlowDoc,
      } as any;
    }
    return Promise.resolve(defaultFlowDoc) as any;
  });
}

function resetCaches() {
  invalidateIntegrationConfigCache();
  clearFlowServiceCaches();
  clearExternalFlowL1Cache();
}

function encryptFlowRequestPayload(publicKeyPem: string, payload: Record<string, any>) {
  const aesKey = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const encryptedAesKey = crypto.publicEncrypt(
    {
      key: publicKeyPem,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    aesKey
  );
  const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, iv);
  const encryptedFlowData = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    aesKey,
    iv,
    body: {
      encrypted_aes_key: encryptedAesKey.toString('base64'),
      encrypted_flow_data: encryptedFlowData.toString('base64'),
      initial_vector: iv.toString('base64'),
    },
  };
}

function decryptFlowResponsePayload(responseB64: string, aesKey: Buffer, iv: Buffer) {
  const flippedIv = Buffer.from(iv.map((b) => ~b & 0xff));
  const buf = Buffer.from(responseB64, 'base64');
  const tag = buf.subarray(-16);
  const ciphertext = buf.subarray(0, -16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', aesKey, flippedIv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
}

test('G5 & G6: PlatformIntegrationConfig env fallback, numeric coercion, portalLabel, 0-report filtering, and throwOnError', async (t) => {
  resetCaches();
  const prevFsmUrl = process.env.FSM_API_BASE_URL;
  const prevFsmKey = process.env.FSM_INTEGRATION_API_KEY;
  process.env.FSM_API_BASE_URL = 'https://dev.pugarch.in/';
  process.env.FSM_INTEGRATION_API_KEY = 'fsm-env-key';

  t.after(() => {
    if (prevFsmUrl === undefined) delete process.env.FSM_API_BASE_URL;
    else process.env.FSM_API_BASE_URL = prevFsmUrl;
    if (prevFsmKey === undefined) delete process.env.FSM_INTEGRATION_API_KEY;
    else process.env.FSM_INTEGRATION_API_KEY = prevFsmKey;
    resetCaches();
  });

  t.mock.method(PlatformIntegrationConfig, 'findOne', () => ({
    lean: async () => null,
  }));

  const fsmCfg = await getEffectiveIntegrationConfig('fsm');
  assert.equal(fsmCfg.name, 'FSM');
  assert.equal(fsmCfg.enabled, true);
  assert.equal(fsmCfg.baseUrl, 'https://dev.pugarch.in');
  assert.equal(fsmCfg.apiKey, 'fsm-env-key');
  assert.equal(fsmCfg.source, 'env');

  invalidateIntegrationConfigCache();
  setupIntegrationConfigs(t, {
    saafai: { enabled: true },
    fsm: { enabled: true },
  });

  t.mock.method(externalHttpClient, 'post', async (url: string) => {
    if (url.includes('fsm.example.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          user: { id: 101, name: 'Test Admin', phone: '919876543210' },
          companies: [
            { companyId: 99, companyName: 'Zero Reports Co', role: 'Guest', reports: [] },
            {
              companyId: 1,
              companyName: 'PugArch FSM',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_client_attendance',
                  title: 'Client Attendance',
                  formats: ['PDF', 'XLSX'],
                  extraFilters: ['client_id', 'site_id', 'user_id'],
                },
              ],
              filterOptions: {
                client_id: [{ id: 5, title: 'Client Five' }],
              },
            },
          ],
        },
      };
    }
    if (url.includes('saafai.example.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'SAFAI',
          user: { id: 'u-1', name: 'Zero User', phone: '919876543210' },
          companies: [{ companyId: 'corp-09', companyName: 'Empty Saafai', role: 'Staff', reports: [] }],
        },
      };
    }
    if (url.includes('filter-options')) {
      throw new Error('Upstream 503');
    }
    return { data: {} };
  });

  const fsmCtx = await lookupExternalUserContext('fsm', '919876543210');
  assert.equal(fsmCtx.portalLabel, 'FSM Portal');
  assert.equal(fsmCtx.found, true);
  assert.equal(fsmCtx.user?.id, '101');
  assert.equal(fsmCtx.companies.length, 1);
  assert.equal(fsmCtx.companies[0].companyId, '1');
  assert.deepEqual(fsmCtx.companies[0].reports[0].formats, ['pdf', 'xlsx']);
  assert.equal(fsmCtx.companies[0].filterOptions?.client_id?.[0].id, '5');

  // 0-report portal excluded
  const portals = await lookupAllPugarchPortalsForPhone('919876543210');
  assert.equal(portals.length, 1);
  assert.equal(portals[0].portalKey, 'fsm');

  // throwOnError: false vs true
  const silent = await lookupExternalFilterOptions('fsm', '919876543210', '1', 'client_id', {});
  assert.deepEqual(silent, []);
  await assert.rejects(
    () =>
      lookupExternalFilterOptions('fsm', '919876543210', '1', 'client_id', {}, { throwOnError: true }),
    /Upstream 503/
  );
});

test('R1 (G1 & G2): Dual-portal sends 2 buttons (FSM Reports & Saafai Reports); single-portal routes directly without 1-button prompt', async (t) => {
  resetCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, {
    saafai: { enabled: true },
    fsm: { enabled: true },
  });

  let saafaiReports: any[] = [
    { reportKey: 'zone_wise', title: 'Zone Report', formats: ['pdf'], extraFilters: ['type_id'] },
  ];

  t.mock.method(externalHttpClient, 'post', async (url: string) => {
    if (url.includes('fsm.example.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          user: { id: 101, name: 'Anand', phone: '919876543210' },
          companies: [
            {
              companyId: 1,
              companyName: 'PugArch FSM',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_attendance',
                  title: 'Attendance',
                  formats: ['pdf', 'xlsx'],
                  extraFilters: [],
                },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('saafai.example.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'SAFAI',
          user: { id: 's-1', name: 'Anand', phone: '919876543210' },
          companies: [
            {
              companyId: 'corp-09',
              companyName: 'Corp 09',
              role: 'Admin',
              reports: saafaiReports,
            },
          ],
        },
      };
    }
    return { data: { options: [] } };
  });

  const buttonCalls: Array<{ buttons: Array<{ id: string; title: string }> }> = [];
  const listCalls: Array<{ buttonText: string; rows: any[] }> = [];
  const flowCalls: Array<{ flowId: string; flowToken: string; headerText?: string }> = [];

  t.mock.method(whatsappService, 'sendWhatsAppButtons', async (_c: any, _to: string, _msg: string, buttons: any[]) => {
    buttonCalls.push({ buttons });
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppList', async (_c: any, _to: string, _msg: string, buttonText: string, sections: any[]) => {
    listCalls.push({ buttonText, rows: sections?.[0]?.rows || [] });
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppFlow', async (_c: any, _to: string, params: any) => {
    flowCalls.push({ flowId: params.flowId, flowToken: params.flowToken, headerText: params.headerText });
    return { success: true };
  });
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. Dual-portal user receives 2 buttons (FSM Reports & Saafai Reports, <= 20 chars)
  const dualSession = makeSession();
  const dualHandled = await handleExternalReportGreetingExtension(makePugarchCompany(), '919876543210', dualSession);
  assert.equal(dualHandled, true);
  assert.equal(buttonCalls.length, 1);
  assert.equal(buttonCalls[0].buttons.length, 2);
  assert.equal(buttonCalls[0].buttons[0].id, 'ext_report_portal_fsm');
  assert.match(buttonCalls[0].buttons[0].title, /FSM Reports/);
  assert.ok(buttonCalls[0].buttons[0].title.length <= 20);
  assert.equal(buttonCalls[0].buttons[1].id, 'ext_report_portal_saafai');
  assert.match(buttonCalls[0].buttons[1].title, /Saafai Reports/);
  assert.ok(buttonCalls[0].buttons[1].title.length <= 20);

  // Clicking FSM button launches sendWhatsAppFlow when Flow is enabled
  const flowCompany = makePugarchCompany({
    whatsappConfig: {
      isActive: true,
      reportFlowConfig: { enabled: true, flowId: 'flow_v2_123', flowMode: 'published', singleScreen: true },
    },
  });
  const fsmClickHandled = await handleExternalReportInteraction(
    flowCompany,
    '919876543210',
    'ext_report_portal_fsm',
    '',
    dualSession
  );
  assert.equal(fsmClickHandled, true);
  assert.equal(flowCalls.length, 1);
  assert.equal(flowCalls[0].flowToken, 'fsm:919876543210');

  // 2. Single-portal user (Saafai has 0 reports -> excluded; only FSM remains):
  // In fallback mode (reportFlowConfig disabled), routes directly to report list without redundant 1-button prompt
  buttonCalls.length = 0;
  listCalls.length = 0;
  saafaiReports = [];
  const singleSession = makeSession();
  const singleHandled = await handleExternalReportGreetingExtension(makePugarchCompany(), '919876543210', singleSession);
  assert.equal(singleHandled, true);
  assert.equal(buttonCalls.length, 0, 'Must NOT send redundant 1-button prompt');
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].buttonText, 'Choose Report');
  assert.equal(listCalls[0].rows[0].id, 'ext_report_pick_fsm_attendance');

  // When Flow is enabled for single-portal user, routes directly to sendWhatsAppFlow
  flowCalls.length = 0;
  const singleFlowHandled = await handleExternalReportGreetingExtension(
    flowCompany,
    '919876543210',
    makeSession()
  );
  assert.equal(singleFlowHandled, true);
  assert.equal(flowCalls.length, 1);
  assert.equal(flowCalls[0].flowToken, 'fsm:919876543210');
  assert.equal(flowCalls[0].headerText, 'FSM Reports');
});

test('R2 (G9 & G11): Role-allowed reports, dynamic formats, extraFilters: [] hiding all extra filters, and empty fallback schema', async (t) => {
  resetCaches();
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  let filterLookupCalls = 0;
  t.mock.method(externalHttpClient, 'post', async () => {
    filterLookupCalls += 1;
    return { data: { options: [{ id: 'unexpected', title: 'Should Not Fetch' }] } };
  });

  const comp: ExternalPortalCompany = {
    companyId: '1',
    companyName: 'PugArch FSM',
    role: 'Employee',
    reports: [
      {
        reportKey: 'self_payslip',
        title: 'My Payslip',
        formats: ['pdf', 'csv'],
        defaultFormat: 'csv',
        requiresDateRange: false,
        extraFilters: [],
      },
    ],
  };

  const screenData = await buildFilterScreenData({
    portalKey: 'fsm',
    portalLabel: 'FSM Portal',
    phone: '919876543210',
    comp,
    allCompanies: [comp],
    report: comp.reports[0],
    showReportPicker: true,
    singleScreen: true,
  });

  assert.equal(filterLookupCalls, 0, 'extraFilters: [] must not fetch filter options');
  assert.equal(screenData.portal_key, 'fsm');
  assert.equal(screenData.portal_label, 'FSM Portal');
  assert.equal(screenData.show_zone, false);
  assert.equal(screenData.show_washroom, false);
  assert.equal(screenData.show_cleaner, false);
  assert.equal(screenData.show_review_status, false);
  assert.equal(screenData.show_client, false);
  assert.equal(screenData.show_site, false);
  assert.equal(screenData.show_user, false);
  assert.equal(screenData.show_status, false);
  assert.equal(screenData.show_date_range, false);
  assert.equal(screenData.default_format, 'csv');
  assert.deepEqual(screenData.file_formats, [
    { id: 'pdf', title: 'PDF' },
    { id: 'csv', title: 'CSV' },
  ]);
  // Every inactive dropdown still has >= 1 'ALL' item
  for (const key of ['zones', 'washrooms', 'cleaners', 'review_statuses', 'clients', 'sites', 'users', 'statuses']) {
    assert.ok(Array.isArray(screenData[key]) && screenData[key].length === 1);
    assert.equal(screenData[key][0].id, 'ALL');
  }

  // Empty context fallback includes all v2 fields
  const emptyInitial = await buildInitialFlowScreen(
    'fsm',
    '919876543210',
    { portalKey: 'fsm', portalLabel: 'FSM Portal', found: false, companies: [] },
    { singleScreen: true }
  );
  assert.equal(emptyInitial.screen, 'SELECT_FILTERS');
  assert.equal(emptyInitial.data.portal_label, 'FSM Portal');
  assert.equal(emptyInitial.data.default_format, 'pdf');
  assert.equal(emptyInitial.data.show_client, false);
  assert.equal(emptyInitial.data.show_site, false);
  assert.equal(emptyInitial.data.show_user, false);
  assert.equal(emptyInitial.data.show_status, false);
  assert.equal(emptyInitial.data.show_date_range, true);
  assert.deepEqual(emptyInitial.data.file_formats, [{ id: 'pdf', title: 'PDF' }]);
  assert.equal(emptyInitial.data.clients[0].id, 'ALL');
  assert.equal(emptyInitial.data.sites[0].id, 'ALL');
  assert.equal(emptyInitial.data.users[0].id, 'ALL');
  assert.equal(emptyInitial.data.statuses[0].id, 'ALL');
});

test('R2 (G7, G8, G10): buildFilterCacheKey uniqueness, prewarmCompanyFilters for FSM vs Saafai, and encrypted data_exchange cascading resets', async (t) => {
  resetCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  // G7: Cache key uniqueness for FSM cascading filters
  const k1 = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', { client_id: '5' });
  const k2 = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', { client_id: '6' });
  const k3 = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', { client_id: 'ALL' });
  const k4 = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', {});
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.equal(k3, k4);

  const prewarmCalls: Array<{ url: string; body: any }> = [];
  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    prewarmCalls.push({ url, body });
    if (url.includes('user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          companies: [
            {
              companyId: 1,
              companyName: 'PugArch FSM',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_client_attendance',
                  title: 'Client Attendance',
                  formats: ['pdf', 'xlsx'],
                  extraFilters: ['client_id', 'site_id', 'user_id', 'status'],
                },
                {
                  reportKey: 'fsm_summary',
                  title: 'Summary Only',
                  formats: ['pdf'],
                  extraFilters: ['client_id'],
                },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('filter-options')) {
      if (body.filterKey === 'client_id') {
        return { data: { options: [{ id: 5, title: 'Client 5' }, { id: 6, title: 'Client 6' }] } };
      }
      if (body.filterKey === 'site_id') {
        if (body.filters?.client_id === '5') {
          return { data: { options: [{ id: 10, title: 'Site 10' }] } };
        }
        return { data: { options: [{ id: 10, title: 'Site 10' }, { id: 20, title: 'Site 20' }] } };
      }
      if (body.filterKey === 'user_id') {
        if (body.filters?.site_id === '10') {
          return { data: { options: [{ id: 101, title: 'Employee 101' }] } };
        }
        return { data: { options: [{ id: 101, title: 'Employee 101' }, { id: 102, title: 'Employee 102' }] } };
      }
      return { data: { options: [] } };
    }
    return { data: {} };
  });

  // G8: prewarmCompanyFilters for FSM with extraFilters: [] sends 0 HTTP requests
  await prewarmCompanyFilters('fsm', '919876543210', {
    companyId: '1',
    companyName: 'PugArch FSM',
    role: 'Employee',
    reports: [{ reportKey: 'self', title: 'Self', formats: ['pdf'], extraFilters: [] }],
  });
  assert.equal(prewarmCalls.length, 0);

  // prewarmCompanyFilters for Saafai cleaner sends only location_id
  await prewarmCompanyFilters('saafai', '919876543210', {
    companyId: 'corp-09',
    companyName: 'Corp 09',
    role: 'CLEANER',
    reports: [{ reportKey: 'r1', title: 'R1', formats: ['pdf'] }],
  });
  assert.equal(prewarmCalls.length, 1);
  assert.equal(prewarmCalls[0].body.filterKey, 'location_id');

  // G10 & invalidateFlowKeyCache: Encrypted data_exchange roundtrip
  prewarmCalls.length = 0;
  resetCaches();
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  let keyFindCount = 0;
  t.mock.method(CompanyWhatsAppConfig, 'find', () => ({
    select: () => ({
      lean: async () => {
        keyFindCount += 1;
        return [
          {
            companyId: PUGARCH_COMPANY_ID,
            reportFlowConfig: { privateKey, singleScreen: true },
          },
        ];
      },
    }),
  }));

  // Call data_exchange filter_changed with client_id = '5' (and stale site_id/user_id in request + changed_field)
  const req1 = encryptFlowRequestPayload(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'filter_changed',
      changed_field: 'client_id',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_client_attendance',
      client_id: '5',
      site_id: '20', // stale from previous client
      user_id: '102', // stale from previous site
    },
  });
  const res1Enc = await handleWhatsAppFlowEndpoint(req1.body);
  const res1 = decryptFlowResponsePayload(res1Enc, req1.aesKey, req1.iv);
  assert.equal(res1.screen, 'SELECT_FILTERS');
  assert.equal(res1.data.show_client, true);
  assert.equal(res1.data.show_site, true);
  assert.equal(res1.data.show_user, true);
  assert.equal(res1.data.show_status, true);
  // site_id was reset to ALL, so sites only has Site 10 (scoped to client 5), and user_id was reset to ALL
  assert.deepEqual(
    res1.data.sites.map((s: any) => s.id),
    ['ALL', '10']
  );
  // statuses fell back to static Present/Absent because upstream returned []
  assert.deepEqual(
    res1.data.statuses.map((s: any) => s.id),
    ['ALL', 'present', 'absent']
  );

  // Confirm key cache works and invalidateFlowKeyCache() forces re-read
  const countBeforeInvalidate = keyFindCount;
  const pingReq = encryptFlowRequestPayload(publicKey, { action: 'ping' });
  await handleWhatsAppFlowEndpoint(pingReq.body);
  assert.equal(keyFindCount, countBeforeInvalidate);
  invalidateFlowKeyCache();
  await handleWhatsAppFlowEndpoint(pingReq.body);
  assert.equal(keyFindCount, countBeforeInvalidate + 1);

  // report_changed preserves applicable parent filters (client_id: '5') and hides filters removed from new report
  const reqReportChanged = encryptFlowRequestPayload(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'report_changed',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_summary',
      client_id: '5',
      site_id: '10',
      user_id: '101',
    },
  });
  const res2Enc = await handleWhatsAppFlowEndpoint(reqReportChanged.body);
  const res2 = decryptFlowResponsePayload(res2Enc, reqReportChanged.aesKey, reqReportChanged.iv);
  assert.equal(res2.data.report_type, 'fsm_summary');
  assert.equal(res2.data.show_client, true);
  assert.equal(res2.data.show_site, false);
  assert.equal(res2.data.show_user, false);
  assert.equal(res2.data.show_status, false);
});

test('R2 (G12 & G13): nfm_reply (ext_report_flow_submit) handles FSM stale child validation, requiresDateRange: false, csv, and Saafai mappings', async (t) => {
  resetCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  const generatePayloads: Array<{ url: string; body: any }> = [];
  const mediaCalls: Array<{ fileName?: string; caption?: string }> = [];
  const listCalls: Array<{ buttonText: string }> = [];

  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    if (url.includes('fsm.example.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          companies: [
            {
              companyId: 1,
              companyName: 'PugArch FSM',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_attendance_nodate',
                  title: 'FSM Attendance Snapshot',
                  formats: ['pdf', 'csv'],
                  defaultFormat: 'csv',
                  requiresDateRange: false,
                  extraFilters: ['client_id', 'site_id', 'user_id', 'status'],
                },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('saafai.example.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'SAFAI',
          companies: [
            {
              companyId: 'corp-09',
              companyName: 'Corp 09',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'zone_wise',
                  title: 'Zone-Wise',
                  formats: ['pdf', 'xlsx'],
                  extraFilters: ['type_id', 'location_id', 'cleaner_id', 'review_filter'],
                },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('fsm.example.test/api/integrations/sahaj/filter-options')) {
      if (body.filterKey === 'site_id') {
        // Only site 10 belongs to client 5 (site 99 is stale!)
        return { data: { options: [{ id: 10, title: 'Site 10' }] } };
      }
      if (body.filterKey === 'user_id') {
        return { data: { options: [{ id: 101, title: 'Emp 101' }] } };
      }
      return { data: { options: [] } };
    }
    if (url.includes('saafai.example.test/api/integrations/sahaj/filter-options')) {
      if (body.filterKey === 'location_id') {
        return { data: { options: [{ id: 'w-1', title: 'Washroom 1' }] } };
      }
      return { data: { options: [] } };
    }
    if (url.includes('reports/generate')) {
      generatePayloads.push({ url, body });
      return {
        data: {
          success: true,
          fileName: `report.${body.format}`,
          mimeType: 'application/octet-stream',
          downloadUrl: 'https://files.example.test/report',
        },
      };
    }
    return { data: {} };
  });

  t.mock.method(whatsappService, 'sendWhatsAppMessage', async () => ({ success: true }));
  t.mock.method(whatsappService, 'sendWhatsAppMedia', async (_c: any, _to: string, _u: string, _t: string, caption?: string, fileName?: string) => {
    mediaCalls.push({ caption, fileName });
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppList', async (_c: any, _to: string, _msg: string, buttonText: string) => {
    listCalls.push({ buttonText });
    return { success: true };
  });
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. FSM nfm_reply with stale child site_id='99' (should drop site_id AND user_id), csv format, requiresDateRange: false
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_attendance_nodate',
      client_id: '5',
      site_id: '99',
      user_id: '101',
      attendance_status: 'present',
      zone_id: 'z-should-be-ignored',
      file_format: 'csv',
      date_preset: 'TODAY',
    }),
    makeSession()
  );

  assert.equal(generatePayloads.length, 1);
  assert.equal(generatePayloads[0].body.format, 'csv');
  assert.equal(generatePayloads[0].body.fromDate, undefined);
  assert.equal(generatePayloads[0].body.toDate, undefined);
  assert.deepEqual(generatePayloads[0].body.filters, {
    client_id: '5',
    status: 'present',
  });

  // 2. Saafai nfm_reply preserves zone_id->type_id, washroom_id->location_id, cleaner_id, review_status->review_filter
  generatePayloads.length = 0;
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'saafai',
      company_id: 'corp-09',
      report_type: 'zone_wise',
      zone_id: 'z-1',
      washroom_id: 'w-1',
      cleaner_id: 'cl-7',
      review_status: 'reviewed',
      file_format: 'xlsx',
      date_preset: 'CUSTOM',
      start_date: '2026-12-01',
      end_date: '2026-12-05',
    }),
    makeSession()
  );

  assert.equal(generatePayloads.length, 1);
  assert.equal(generatePayloads[0].body.format, 'xlsx');
  assert.equal(generatePayloads[0].body.fromDate, '2026-12-01');
  assert.equal(generatePayloads[0].body.toDate, '2026-12-05');
  assert.deepEqual(generatePayloads[0].body.filters, {
    type_id: 'z-1',
    location_id: 'w-1',
    cleaner_id: 'cl-7',
    review_filter: 'reviewed',
  });

  // 3. Fallback prompt uses FSM label 'Choose Employee' (<= 20 chars) and does NOT leak unfiltered comp.filterOptions when parent selected
  const fallbackSession = makeSession({
    data: {
      extReportPortalKey: 'fsm',
      extReportCompanyId: '1',
      extReportKey: 'fsm_attendance_nodate',
      extReportFilters: { client_id: '5' },
      extReportFilterIndex: 1,
      externalReportPortals: [
        {
          portalKey: 'fsm',
          portalLabel: 'FSM Portal',
          found: true,
          companies: [
            {
              companyId: '1',
              companyName: 'PugArch FSM',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_attendance_nodate',
                  title: 'FSM Attendance Snapshot',
                  formats: ['pdf'],
                  extraFilters: ['client_id', 'site_id', 'user_id'],
                },
              ],
              filterOptions: {
                site_id: [{ id: '999', title: 'Unfiltered Other Client Site' }],
              },
            },
          ],
        },
      ],
    },
  });

  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flt_10',
    '',
    fallbackSession
  );
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].buttonText, 'Choose Employee');
});

test('R1 (G3 & G4): ensurePugarchExternalReportFlow repairs triggers, dynamicFlowEngine routes sessionless "reports" and expired-session nfm_reply', async (t) => {
  resetCaches();
  setupIntegrationConfigs(t, { saafai: { enabled: false }, fsm: { enabled: true } });

  const invalidLegacyFlowDoc: any = {
    _id: new mongoose.Types.ObjectId('6b11176405eead9e66621845'),
    companyId: PUGARCH_COMPANY_ID,
    flowId: PUGARCH_EXTERNAL_REPORT_FLOW_ID,
    flowName: 'Saafai & FSM Reports',
    isActive: true,
    startStepId: 'start',
    triggers: [], // Broken legacy triggers
    steps: [
      { stepId: 'start', stepType: 'start', stepName: 'Start', nextStepId: 'portal_prompt' },
      {
        stepId: 'select_date_range',
        stepType: 'buttons',
        stepName: 'Select Date Range',
        buttons: [
          { id: 'ext_report_date_today', title: 'Today' },
          { id: 'ext_report_date_month', title: 'This Month' },
          { id: 'ext_report_date_custom', title: 'Custom Date Range' },
        ],
      },
    ],
    nodes: [{ id: 'start', type: 'start' }],
    edges: [],
    saveCalled: false,
    save: async function () {
      this.saveCalled = true;
      return this;
    },
  };

  setupDefaultDbStubs(t, invalidLegacyFlowDoc);
  let invalidateCalls = 0;
  t.mock.method(FlowCacheService, 'invalidateCompanyCache', async () => {
    invalidateCalls += 1;
  });

  const repaired = await ensurePugarchExternalReportFlow(makePugarchCompany());
  assert.ok(repaired);
  assert.equal(invalidLegacyFlowDoc.saveCalled, true);
  assert.equal(invalidateCalls, 1);
  assert.ok(
    repaired.triggers.some((tr: any) => tr.triggerValue === 'reports' && tr.startStepId === 'start')
  );
  assert.ok(
    repaired.triggers.some((tr: any) => tr.triggerValue === 'report' && tr.startStepId === 'start')
  );

  // Mock external HTTP, WhatsApp, and session for dynamicFlowEngine.processWhatsAppMessage
  const sentMessages: string[] = [];
  const sentLists: any[] = [];
  const sentMedia: any[] = [];

  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    if (url.includes('user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          companies: [
            {
              companyId: 1,
              companyName: 'PugArch FSM',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_daily',
                  title: 'FSM Daily Report',
                  formats: ['pdf'],
                  extraFilters: [],
                },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('reports/generate')) {
      return {
        data: {
          success: true,
          fileName: 'fsm_daily.pdf',
          mimeType: 'application/pdf',
          downloadUrl: 'https://files.example.test/fsm_daily.pdf',
        },
      };
    }
    return { data: { options: [] } };
  });

  t.mock.method(whatsappService, 'sendWhatsAppMessage', async (_c: any, _to: string, msg: string) => {
    sentMessages.push(msg);
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppList', async (_c: any, _to: string, _msg: string, buttonText: string, sections: any[]) => {
    sentLists.push({ buttonText, sections });
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppMedia', async (_c: any, _to: string, url: string) => {
    sentMedia.push(url);
    return { success: true };
  });
  t.mock.method(sessionService, 'getSession', async () => makeSession({ step: 'start', data: {} }));
  t.mock.method(sessionService, 'getSessionFromMongo', async () => null);
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. Sessionless "reports" text message routes to handleGreeting -> external report greeting (NOT session_expired)
  await processWhatsAppMessage({
    companyId: 'CMP000003',
    from: '919876543210',
    messageText: 'reports',
    messageType: 'text',
    messageId: 'wamid.1',
    resolvedCompany: makePugarchCompany(),
  });
  assert.equal(sentLists.length, 1);
  assert.equal(sentMessages.some((m) => /session.*expired/i.test(m)), false);

  // 2. Expired-session nfm_reply (ext_report_flow_submit) recovers & generates report instead of sending session_expired
  sentMessages.length = 0;
  await processWhatsAppMessage({
    companyId: 'CMP000003',
    from: '919876543210',
    messageText: JSON.stringify({
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_daily',
      file_format: 'pdf',
      date_preset: 'TODAY',
    }),
    buttonId: 'ext_report_flow_submit',
    messageType: 'interactive',
    messageId: 'wamid.2',
    resolvedCompany: makePugarchCompany(),
  });
  assert.equal(sentMedia.length, 1);
  assert.equal(sentMedia[0], 'https://files.example.test/fsm_daily.pdf');
  assert.equal(sentMessages.some((m) => /session.*expired/i.test(m)), false);
});

test('R3: Strict portal isolation, extraFilters:[] gating, cross-portal data_exchange ignoring, and nfm_reply with omitted hidden fields', async (t) => {
  resetCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  t.mock.method(CompanyWhatsAppConfig, 'find', () => ({
    select: () => ({
      lean: async () => [
        {
          companyId: 'CMP000003',
          reportFlowConfig: { privateKey, singleScreen: true },
        },
      ],
    }),
  }));

  const superAdminSaafaiComp: ExternalPortalCompany = {
    companyId: '10',
    companyName: 'Saafai Corp',
    role: 'SUPERADMIN',
    reports: [
      {
        reportKey: 'saafai_daily',
        title: 'Saafai Daily',
        formats: [],
        defaultFormat: 'xlsx', // not in formats -> falls back to 'pdf'
        requiresDateRange: true,
      },
    ],
  };

  const employeeFsmComp: ExternalPortalCompany = {
    companyId: '20',
    companyName: 'FSM Corp',
    role: 'EMPLOYEE',
    reports: [
      {
        reportKey: 'employee_attendance',
        title: 'Employee Attendance',
        formats: ['pdf', 'xlsx'],
        defaultFormat: 'pdf',
        requiresDateRange: true,
        extraFilters: [],
      },
    ],
  };

  const opsManagerFsmComp: ExternalPortalCompany = {
    companyId: '30',
    companyName: 'FSM Ops Corp',
    role: 'OPS_MANAGER',
    reports: [
      {
        reportKey: 'client_attendance',
        title: 'Client Attendance',
        formats: ['pdf', 'csv'],
        defaultFormat: 'csv',
        requiresDateRange: true,
        extraFilters: ['client_id', 'site_id', 'user_id'],
      },
    ],
  };

  const generateBodies: Array<Record<string, any>> = [];

  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    if (url.includes('saafai.example.test/api/integrations/sahaj/user-context')) {
      return { data: { found: true, portal: 'Saafai', companies: [superAdminSaafaiComp] } };
    }
    if (url.includes('fsm.example.test/api/integrations/sahaj/user-context')) {
      const comp =
        body.phone === '919000000002' ? opsManagerFsmComp : employeeFsmComp;
      return { data: { found: true, portal: 'FSM', companies: [comp] } };
    }
    if (url.includes('filter-options')) {
      if (body.filterKey === 'type_id') return { data: { options: [{ id: 'z1', title: 'Zone 1' }] } };
      if (body.filterKey === 'location_id') return { data: { options: [{ id: 'w1', title: 'Washroom 1' }] } };
      if (body.filterKey === 'cleaner_id') return { data: { options: [{ id: 'c1', title: 'Cleaner 1' }] } };
      if (body.filterKey === 'client_id') return { data: { options: [{ id: '5', title: 'Client 5' }] } };
      if (body.filterKey === 'site_id') return { data: { options: [{ id: '10', title: 'Site 10' }] } };
      if (body.filterKey === 'user_id') return { data: { options: [{ id: '101', title: 'User 101' }] } };
      return { data: { options: [] } };
    }
    if (url.includes('reports/generate')) {
      generateBodies.push(body);
      return {
        data: {
          success: true,
          fileName: `report.${body.format}`,
          mimeType: 'application/pdf',
          downloadUrl: `https://files.example.test/report.${body.format}`,
        },
      };
    }
    return { data: {} };
  });

  t.mock.method(whatsappService, 'sendWhatsAppMessage', async () => ({ success: true }));
  t.mock.method(whatsappService, 'sendWhatsAppMedia', async () => ({ success: true }));
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. Dual-portal SUPERADMIN selecting Saafai -> only Saafai flags, non-empty file_formats, matching default_format
  const saafaiData = await buildFilterScreenData({
    portalKey: 'saafai',
    portalLabel: 'Saafai Portal',
    phone: '919000000001',
    comp: superAdminSaafaiComp,
    allCompanies: [superAdminSaafaiComp],
    report: superAdminSaafaiComp.reports[0],
    showReportPicker: true,
    singleScreen: true,
  });
  assert.equal(saafaiData.show_zone, true);
  assert.equal(saafaiData.show_washroom, true);
  assert.equal(saafaiData.show_cleaner, true);
  assert.equal(saafaiData.show_review_status, true);
  assert.equal(saafaiData.show_client, false);
  assert.equal(saafaiData.show_site, false);
  assert.equal(saafaiData.show_user, false);
  assert.equal(saafaiData.show_status, false);
  assert.ok(Array.isArray(saafaiData.file_formats) && saafaiData.file_formats.length >= 1);
  assert.ok(saafaiData.file_formats.some((f: any) => f.id === saafaiData.default_format));

  // 2. Dual-portal EMPLOYEE selecting FSM Employee Attendance (extraFilters: []) -> ALL 8 booleans false
  const empData = await buildFilterScreenData({
    portalKey: 'fsm',
    portalLabel: 'FSM Portal',
    phone: '919000000001',
    comp: employeeFsmComp,
    allCompanies: [employeeFsmComp],
    report: employeeFsmComp.reports[0],
    showReportPicker: true,
    singleScreen: true,
  });
  for (const flag of [
    'show_zone',
    'show_washroom',
    'show_cleaner',
    'show_review_status',
    'show_client',
    'show_site',
    'show_user',
    'show_status',
  ]) {
    assert.equal(empData[flag], false, `${flag} must be false when extraFilters is []`);
  }
  assert.ok(Array.isArray(empData.file_formats) && empData.file_formats.length >= 1);
  assert.ok(empData.file_formats.some((f: any) => f.id === empData.default_format));

  // 3. OPS_MANAGER selecting FSM Client Attendance -> only FSM flags (no Saafai flags) & cascading resets + ignores Saafai fields
  const opsReq = encryptFlowRequestPayload(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919000000002',
    data: {
      event: 'filter_changed',
      changed_field: 'client_id',
      portal_key: 'fsm',
      company_id: '30',
      report_type: 'client_attendance',
      client_id: '5',
      site_id: '10',
      user_id: '101',
      zone_id: 'z1', // Saafai field must be ignored when portal_key === 'fsm'
      washroom_id: 'w1',
    },
  });
  const opsResEnc = await handleWhatsAppFlowEndpoint(opsReq.body);
  const opsRes = decryptFlowResponsePayload(opsResEnc, opsReq.aesKey, opsReq.iv);
  assert.equal(opsRes.data.show_zone, false);
  assert.equal(opsRes.data.show_washroom, false);
  assert.equal(opsRes.data.show_cleaner, false);
  assert.equal(opsRes.data.show_review_status, false);
  assert.equal(opsRes.data.show_client, true);
  assert.equal(opsRes.data.show_site, true);
  assert.equal(opsRes.data.show_user, true);
  assert.equal(opsRes.data.show_status, false);

  // 4. nfm_reply with omitted hidden fields (Meta Flow v6.0 If blocks) submits cleanly
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919000000001',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      fallback_company_id: '20',
      fallback_report_type: 'employee_attendance',
      date_preset: 'TODAY',
      file_format: 'pdf',
      // zone_id, washroom_id, cleaner_id, review_status, client_id, site_id, user_id, attendance_status, company_id, report_type all omitted
    }),
    makeSession({ phoneNumber: '919000000001' })
  );
  assert.equal(generateBodies.length, 1);
  assert.equal(generateBodies[0].companyId, '20');
  assert.equal(generateBodies[0].reportKey, 'employee_attendance');
  assert.equal(generateBodies[0].format, 'pdf');
  assert.deepEqual(generateBodies[0].filters, {});
});
