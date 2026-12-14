delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;

const origSetInterval = global.setInterval;
const moduleIntervals: Array<ReturnType<typeof setInterval>> = [];
(global as any).setInterval = (...args: Parameters<typeof setInterval>) => {
  const handle = origSetInterval(...args);
  if (handle && typeof handle.unref === 'function') handle.unref();
  moduleIntervals.push(handle);
  return handle;
};

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import axios from 'axios';
import mongoose from 'mongoose';

// Stub auth & RBAC before importing route modules
const authModule = require('../middleware/auth');
const rbacModule = require('../middleware/rbac');
authModule.authenticate = (req: any, _res: any, next: any) => {
  req.user = { _id: '507f1f77bcf86cd799439011', isSuperAdmin: true };
  next();
};
rbacModule.requireSuperAdmin = (_req: any, _res: any, next: any) => next();

import PlatformIntegrationConfig, {
  invalidateIntegrationConfigCache,
} from '../models/PlatformIntegrationConfig';
import ChatbotFlow from '../models/ChatbotFlow';
import Company from '../models/Company';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import AuditLog from '../models/AuditLog';
import User from '../models/User';
import {
  ExternalPortalCompany,
  externalHttpClient,
  lookupAllPugarchPortalsForPhone,
} from '../services/externalReportService';
import {
  buildFilterCacheKey,
  buildFilterScreenData,
  buildInitialFlowScreen,
  clearFlowServiceCaches,
  handleWhatsAppFlowEndpoint,
  invalidateFlowKeyCache,
} from '../services/whatsappFlowService';
import {
  PUGARCH_EXTERNAL_REPORT_FLOW_ID,
  clearExternalFlowL1Cache,
  handleExternalReportGreetingExtension,
  handleExternalReportInteraction,
} from '../services/whatsappExternalReportFlow';
import { FlowCacheService } from '../services/flowCacheService';
import * as whatsappService from '../services/whatsappService';
import * as sessionService from '../services/sessionService';
const whatsappRoutesModule = require('../routes/whatsapp.routes');
const whatsappFlowServiceModule = require('../services/whatsappFlowService');

const companyWhatsAppConfigRouter = require('../routes/companyWhatsAppConfig.routes').default;
const integrationConfigRouter = require('../routes/integrationConfig.routes').default;

global.setInterval = origSetInterval;

test.after(() => {
  for (const h of moduleIntervals) clearInterval(h);
});

const PUGARCH_COMPANY_OID = new mongoose.Types.ObjectId('6a13963add261699de249175');
const REPO_ROOT = path.resolve(__dirname, '../../..');
const WORKSPACE_FLOW_PATH = path.join(REPO_ROOT, 'whatsapp_templates', 'fsm_saafai_reports_v2_flow.json');
const BACKEND_FLOW_PATH = path.join(REPO_ROOT, 'backend', 'src', 'templates', 'fsm_saafai_reports_v2_flow.json');

function resetAllCaches() {
  invalidateIntegrationConfigCache();
  clearFlowServiceCaches();
  clearExternalFlowL1Cache();
}

function makePugarchCompany(overrides: Record<string, any> = {}) {
  return {
    _id: PUGARCH_COMPANY_OID,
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
        baseUrl: cfg.baseUrl ?? `https://${key}.mock.test`,
        apiKey: cfg.apiKey ?? `${key}-mock-key`,
        authHeader: 'x-api-key',
        timeoutMs: 5000,
      };
    },
  }));
}

function setupDefaultDbStubs(t: test.TestContext) {
  t.mock.method(AuditLog, 'create', async () => ({ _id: new mongoose.Types.ObjectId() } as any));
  t.mock.method(User, 'findOne', () => ({
    select: () => ({
      lean: async () => ({ _id: new mongoose.Types.ObjectId() }),
    }),
  }));
  t.mock.method(FlowCacheService, 'invalidateCompanyCache', async () => {});
  t.mock.method(FlowCacheService, 'getCachedFlow', async () => null);
  t.mock.method(FlowCacheService, 'cacheFlow', async () => {});
  t.mock.method(Company, 'findOne', () => ({
    select: () => ({
      lean: async () => ({ _id: PUGARCH_COMPANY_OID, companyId: 'CMP000003' }),
    }),
  }));
  t.mock.method(CompanyWhatsAppConfig, 'findOne', () => ({
    lean: async () => ({
      companyId: PUGARCH_COMPANY_OID,
      isActive: true,
      activeFlows: [],
    }),
  }));

  const flowDoc = {
    _id: new mongoose.Types.ObjectId('6b11176405eead9e66621845'),
    companyId: PUGARCH_COMPANY_OID,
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
        stepId: 'portal_prompt',
        stepType: 'buttons',
        stepName: 'Portal Selection',
        buttons: [
          { id: 'ext_report_portal_fsm', title: '🔧 FSM Reports', nextStepId: 'select_report' },
          { id: 'ext_report_portal_saafai', title: '📊 Saafai Reports', nextStepId: 'select_report' },
        ],
      },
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

  t.mock.method(ChatbotFlow, 'findOne', (query: any) => {
    if (query?._id?.$ne) {
      return {
        select: () => ({
          lean: async () => null,
        }),
      } as any;
    }
    if (query?.['triggers.triggerValue']) {
      return {
        sort: async () => flowDoc,
      } as any;
    }
    return Promise.resolve(flowDoc) as any;
  });
}

function encryptFlowRequest(publicKeyPem: string, payload: Record<string, any>) {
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

function decryptFlowResponse(responseB64: string, aesKey: Buffer, iv: Buffer) {
  const flippedIv = Buffer.from(iv.map((b) => ~b & 0xff));
  const buf = Buffer.from(responseB64, 'base64');
  const tag = buf.subarray(-16);
  const ciphertext = buf.subarray(0, -16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', aesKey, flippedIv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
}

async function httpRequest(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; text: () => Promise<string>; json: () => Promise<any> }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method || 'GET',
        headers: {
          ...(options.headers || {}),
          ...(options.body ? { 'Content-Length': Buffer.byteLength(options.body).toString() } : {}),
          Connection: 'close',
        },
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode || 0,
            text: async () => raw,
            json: async () => JSON.parse(raw),
          });
        });
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function withServer(
  mountPath: string,
  router: express.Router,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(mountPath, router);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}${mountPath}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function collectComponents(node: any, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectComponents(item, out);
    return out;
  }
  if (typeof node.type === 'string') out.push(node);
  if (Array.isArray(node.children)) collectComponents(node.children, out);
  if (Array.isArray(node.then)) collectComponents(node.then, out);
  if (Array.isArray(node.else)) collectComponents(node.else, out);
  return out;
}

function collectDataRefs(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    const regex = /\$\{data\.([a-zA-Z0-9_]+)\}/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(value)) !== null) {
      out.add(match[1]);
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDataRefs(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectDataRefs(v, out);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// AC 1: Dual-portal phone number
// ─────────────────────────────────────────────────────────────────────────────
test('AC1: Dual-portal phone receives FSM Reports & Saafai Reports buttons and clicking either launches Flow or fallback for that portal', async (t) => {
  resetAllCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  t.mock.method(externalHttpClient, 'post', async (url: string) => {
    if (url.includes('fsm.mock.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          user: { id: 10, name: 'Dual User', phone: '919503670561' },
          companies: [
            {
              companyId: 1,
              companyName: 'PugArch FSM',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_attendance',
                  title: 'FSM Attendance',
                  formats: ['pdf', 'xlsx'],
                  extraFilters: ['client_id'],
                },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('saafai.mock.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'SAFAI',
          user: { id: 's-10', name: 'Dual User', phone: '919503670561' },
          companies: [
            {
              companyId: 'corp-09',
              companyName: 'Nagpur Smart City',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'zone_wise',
                  title: 'Zone Wise Report',
                  formats: ['pdf', 'xlsx'],
                  extraFilters: ['type_id'],
                },
              ],
            },
          ],
        },
      };
    }
    return { data: { options: [] } };
  });

  const buttonCalls: Array<{ body: string; buttons: Array<{ id: string; title: string }> }> = [];
  const flowCalls: Array<{ flowId: string; flowToken: string; headerText?: string; initialScreen?: any }> = [];
  const listCalls: Array<{ body: string; buttonText: string; rows: any[] }> = [];

  t.mock.method(whatsappService, 'sendWhatsAppButtons', async (_c: any, _to: string, body: string, buttons: any[]) => {
    buttonCalls.push({ body, buttons });
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppFlow', async (_c: any, _to: string, params: any) => {
    flowCalls.push(params);
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppList', async (_c: any, _to: string, body: string, buttonText: string, sections: any[]) => {
    listCalls.push({ body, buttonText, rows: sections?.[0]?.rows || [] });
    return { success: true };
  });
  t.mock.method(sessionService, 'updateSession', async () => {});

  const session = makeSession({ phoneNumber: '919503670561' });
  const flowCompany = makePugarchCompany({
    whatsappConfig: {
      isActive: true,
      phoneNumberId: '1037629036097222',
      reportFlowConfig: {
        enabled: true,
        flowId: 'flow_fsm_saafai_v2',
        flowMode: 'published',
        singleScreen: true,
      },
    },
  });

  // Greeting sends 2 portal buttons (not launching flow immediately)
  const greeted = await handleExternalReportGreetingExtension(flowCompany, '919503670561', session);
  assert.equal(greeted, true);
  assert.equal(flowCalls.length, 0);
  assert.equal(buttonCalls.length, 1);
  assert.equal(buttonCalls[0].buttons.length, 2);
  assert.equal(buttonCalls[0].buttons[0].id, 'ext_report_portal_fsm');
  assert.match(buttonCalls[0].buttons[0].title, /FSM Reports/);
  assert.ok(buttonCalls[0].buttons[0].title.length <= 20);
  assert.equal(buttonCalls[0].buttons[1].id, 'ext_report_portal_saafai');
  assert.match(buttonCalls[0].buttons[1].title, /Saafai Reports/);
  assert.ok(buttonCalls[0].buttons[1].title.length <= 20);

  // Clicking FSM Reports launches WhatsApp Flow for FSM
  const fsmHandled = await handleExternalReportInteraction(
    flowCompany,
    '919503670561',
    'ext_report_portal_fsm',
    '',
    session
  );
  assert.equal(fsmHandled, true);
  assert.equal(flowCalls.length, 1);
  assert.equal(flowCalls[0].flowId, 'flow_fsm_saafai_v2');
  assert.equal(flowCalls[0].flowToken, 'fsm:919503670561');
  assert.equal(flowCalls[0].headerText, 'FSM Reports');
  assert.equal(flowCalls[0].initialScreen?.data?.portal_key, 'fsm');

  // Clicking Saafai Reports launches WhatsApp Flow for Saafai
  const saafaiHandled = await handleExternalReportInteraction(
    flowCompany,
    '919503670561',
    'ext_report_portal_saafai',
    '',
    session
  );
  assert.equal(saafaiHandled, true);
  assert.equal(flowCalls.length, 2);
  assert.equal(flowCalls[1].flowToken, 'saafai:919503670561');
  assert.equal(flowCalls[1].headerText, 'Saafai Reports');
  assert.equal(flowCalls[1].initialScreen?.data?.portal_key, 'saafai');

  // Clicking either portal in fallback mode (Flow disabled) launches that portal's report list
  const fallbackCompany = makePugarchCompany();
  await handleExternalReportInteraction(
    fallbackCompany,
    '919503670561',
    'ext_report_portal_fsm',
    '',
    session
  );
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].rows[0].id, 'ext_report_pick_fsm_attendance');

  await handleExternalReportInteraction(
    fallbackCompany,
    '919503670561',
    'ext_report_portal_saafai',
    '',
    session
  );
  assert.equal(listCalls.length, 2);
  assert.equal(listCalls[1].rows[0].id, 'ext_report_pick_zone_wise');
});

// ─────────────────────────────────────────────────────────────────────────────
// AC 2: Single-portal phone numbers & 0-report portal filtering
// ─────────────────────────────────────────────────────────────────────────────
test('AC2: Single-portal phones (FSM-only, Saafai-only, and dual-registered with 0 reports on one portal) route cleanly without disallowed buttons or 1-button prompts', async (t) => {
  resetAllCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  const phoneScenarios: Record<
    string,
    { fsm: Record<string, any>; saafai: Record<string, any> }
  > = {
    '911111111111': {
      // FSM-only (Saafai not found)
      fsm: {
        found: true,
        portal: 'FSM',
        companies: [
          {
            companyId: 1,
            companyName: 'FSM Corp',
            role: 'Supervisor',
            reports: [{ reportKey: 'fsm_daily', title: 'FSM Daily', formats: ['pdf'], extraFilters: [] }],
          },
        ],
      },
      saafai: { found: false, companies: [] },
    },
    '912222222222': {
      // Saafai-only (FSM not found)
      fsm: { found: false, companies: [] },
      saafai: {
        found: true,
        portal: 'SAFAI',
        companies: [
          {
            companyId: 'c-saafai',
            companyName: 'Saafai Corp',
            role: 'Admin',
            reports: [{ reportKey: 'washroom_daily', title: 'Washroom Daily', formats: ['pdf'], extraFilters: [] }],
          },
        ],
      },
    },
    '913333333333': {
      // Dual-registered, but Saafai has 0 permitted reports
      fsm: {
        found: true,
        portal: 'FSM',
        companies: [
          {
            companyId: 2,
            companyName: 'FSM Co A',
            role: 'Manager',
            reports: [{ reportKey: 'fsm_mgr', title: 'Manager Report', formats: ['xlsx'], extraFilters: [] }],
          },
          {
            companyId: 3,
            companyName: 'FSM Co B',
            role: 'Manager',
            reports: [{ reportKey: 'fsm_mgr_b', title: 'Manager B', formats: ['pdf'], extraFilters: [] }],
          },
        ],
      },
      saafai: {
        found: true,
        portal: 'SAFAI',
        companies: [{ companyId: 'c-zero', companyName: 'Zero Saafai', role: 'Viewer', reports: [] }],
      },
    },
    '914444444444': {
      // Unregistered on both
      fsm: { found: false, companies: [] },
      saafai: { found: false, companies: [] },
    },
  };

  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    const scenario = phoneScenarios[String(body?.phone)];
    if (!scenario) return { data: { found: false, companies: [] } };
    if (url.includes('fsm.mock.test')) return { data: scenario.fsm };
    if (url.includes('saafai.mock.test')) return { data: scenario.saafai };
    return { data: { options: [] } };
  });

  const buttonCalls: any[] = [];
  const flowCalls: any[] = [];
  const listCalls: any[] = [];
  t.mock.method(whatsappService, 'sendWhatsAppButtons', async (_c: any, _to: string, _msg: string, buttons: any[]) => {
    buttonCalls.push(buttons);
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppFlow', async (_c: any, _to: string, params: any) => {
    flowCalls.push(params);
    return { success: true };
  });
  t.mock.method(whatsappService, 'sendWhatsAppList', async (_c: any, _to: string, _msg: string, buttonText: string, sections: any[]) => {
    listCalls.push({ buttonText, rows: sections?.[0]?.rows || [] });
    return { success: true };
  });
  t.mock.method(sessionService, 'updateSession', async () => {});

  const flowCompany = makePugarchCompany({
    whatsappConfig: {
      isActive: true,
      reportFlowConfig: { enabled: true, flowId: 'flow_v2', flowMode: 'published', singleScreen: true },
    },
  });
  const fallbackCompany = makePugarchCompany();

  // 1. FSM-only: Flow enabled & fallback
  assert.equal(await handleExternalReportGreetingExtension(flowCompany, '911111111111', makeSession()), true);
  assert.equal(buttonCalls.length, 0);
  assert.equal(flowCalls.length, 1);
  assert.equal(flowCalls[0].flowToken, 'fsm:911111111111');
  assert.equal(flowCalls[0].headerText, 'FSM Reports');

  assert.equal(await handleExternalReportGreetingExtension(fallbackCompany, '911111111111', makeSession()), true);
  assert.equal(buttonCalls.length, 0);
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].buttonText, 'Choose Report');
  assert.equal(listCalls[0].rows[0].id, 'ext_report_pick_fsm_daily');

  // 2. Saafai-only: Flow enabled & fallback
  flowCalls.length = 0;
  listCalls.length = 0;
  assert.equal(await handleExternalReportGreetingExtension(flowCompany, '912222222222', makeSession()), true);
  assert.equal(buttonCalls.length, 0);
  assert.equal(flowCalls.length, 1);
  assert.equal(flowCalls[0].flowToken, 'saafai:912222222222');
  assert.equal(flowCalls[0].headerText, 'Saafai Reports');

  assert.equal(await handleExternalReportGreetingExtension(fallbackCompany, '912222222222', makeSession()), true);
  assert.equal(buttonCalls.length, 0);
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].rows[0].id, 'ext_report_pick_washroom_daily');

  // 3. Dual-registered where Saafai has 0 permitted reports -> routes cleanly to FSM only
  const portalsForZero = await lookupAllPugarchPortalsForPhone('913333333333');
  assert.equal(portalsForZero.length, 1);
  assert.equal(portalsForZero[0].portalKey, 'fsm');

  flowCalls.length = 0;
  listCalls.length = 0;
  assert.equal(await handleExternalReportGreetingExtension(flowCompany, '913333333333', makeSession()), true);
  assert.equal(buttonCalls.length, 0);
  assert.equal(flowCalls.length, 1);
  assert.equal(flowCalls[0].flowToken, 'fsm:913333333333');

  // Multi-company fallback routes directly to Choose Company without a 1-button portal prompt
  assert.equal(await handleExternalReportGreetingExtension(fallbackCompany, '913333333333', makeSession()), true);
  assert.equal(buttonCalls.length, 0);
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].buttonText, 'Choose Company');
  assert.equal(listCalls[0].rows.length, 2);

  // 4. Unregistered returns false
  flowCalls.length = 0;
  listCalls.length = 0;
  assert.equal(await handleExternalReportGreetingExtension(flowCompany, '914444444444', makeSession()), false);
  assert.equal(buttonCalls.length, 0);
  assert.equal(flowCalls.length, 0);
  assert.equal(listCalls.length, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// AC 3: Role-aware report/filter/format scoping
// ─────────────────────────────────────────────────────────────────────────────
test('AC3: Role-aware scoping restricts reports, extraFilters, formats, and requiresDateRange in both Flow screen data and nfm_reply submission', async (t) => {
  resetAllCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  let filterOptionsCalls = 0;
  const generateCalls: Array<{ url: string; body: any }> = [];

  const employeeComp: ExternalPortalCompany = {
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
      {
        reportKey: 'client_summary',
        title: 'Client Summary',
        formats: ['xlsx'],
        requiresDateRange: true,
        extraFilters: ['client_id', 'status'],
      },
    ],
  };

  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    if (url.includes('user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          companies: [employeeComp],
        },
      };
    }
    if (url.includes('filter-options')) {
      filterOptionsCalls += 1;
      if (body.filterKey === 'client_id') {
        return { data: { options: [{ id: 5, title: 'Client Five' }] } };
      }
      return { data: { options: [] } };
    }
    if (url.includes('reports/generate')) {
      generateCalls.push({ url, body });
      return {
        data: {
          success: true,
          fileName: `out.${body.format}`,
          mimeType: 'application/octet-stream',
          downloadUrl: 'https://files.mock.test/out',
        },
      };
    }
    return { data: {} };
  });

  t.mock.method(whatsappService, 'sendWhatsAppMessage', async () => ({ success: true }));
  t.mock.method(whatsappService, 'sendWhatsAppMedia', async () => ({ success: true }));
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. extraFilters: [] + requiresDateRange: false + formats: ['pdf', 'csv']
  const payslipScreen = await buildFilterScreenData({
    portalKey: 'fsm',
    portalLabel: 'FSM Portal',
    phone: '919876543210',
    comp: employeeComp,
    allCompanies: [employeeComp],
    report: employeeComp.reports[0],
    showReportPicker: true,
    singleScreen: true,
  });

  assert.equal(filterOptionsCalls, 0);
  assert.deepEqual(
    payslipScreen.reports.map((r: any) => r.id),
    ['self_payslip', 'client_summary']
  );
  assert.equal(payslipScreen.show_date_range, false);
  assert.equal(payslipScreen.show_client, false);
  assert.equal(payslipScreen.show_site, false);
  assert.equal(payslipScreen.show_user, false);
  assert.equal(payslipScreen.show_status, false);
  assert.equal(payslipScreen.show_zone, false);
  assert.equal(payslipScreen.show_washroom, false);
  assert.equal(payslipScreen.show_cleaner, false);
  assert.equal(payslipScreen.show_review_status, false);
  assert.equal(payslipScreen.default_format, 'csv');
  assert.deepEqual(payslipScreen.file_formats, [
    { id: 'pdf', title: 'PDF' },
    { id: 'csv', title: 'CSV' },
  ]);

  // 2. Partial extraFilters: ['client_id', 'status']
  const summaryScreen = await buildFilterScreenData({
    portalKey: 'fsm',
    portalLabel: 'FSM Portal',
    phone: '919876543210',
    comp: employeeComp,
    allCompanies: [employeeComp],
    report: employeeComp.reports[1],
    showReportPicker: true,
    singleScreen: true,
  });
  assert.equal(summaryScreen.show_client, true);
  assert.equal(summaryScreen.show_status, true);
  assert.equal(summaryScreen.show_site, false);
  assert.equal(summaryScreen.show_user, false);
  assert.equal(summaryScreen.show_date_range, true);
  assert.equal(summaryScreen.default_format, 'xlsx');
  assert.deepEqual(summaryScreen.file_formats, [{ id: 'xlsx', title: 'XLSX' }]);

  // 3. nfm_reply submission attempts disallowed format ('xlsx'), disallowed filters, and dates on requiresDateRange: false
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'self_payslip',
      client_id: '5',
      site_id: '10',
      user_id: '101',
      attendance_status: 'present',
      zone_id: 'z-1',
      file_format: 'xlsx', // disallowed for self_payslip -> falls back to defaultFormat 'csv'
      date_preset: 'CUSTOM',
      start_date: '2026-12-01',
      end_date: '2026-12-10',
    }),
    makeSession()
  );

  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0].body.reportKey, 'self_payslip');
  assert.equal(generateCalls[0].body.format, 'csv');
  assert.equal('fromDate' in generateCalls[0].body, false, 'requiresDateRange: false must omit fromDate');
  assert.equal('toDate' in generateCalls[0].body, false, 'requiresDateRange: false must omit toDate');
  assert.deepEqual(generateCalls[0].body.filters, {}, 'extraFilters: [] must drop all submitted filters');

  // 4. nfm_reply with unauthorized report_type falls back to permitted report (never forwards disallowed reportKey)
  generateCalls.length = 0;
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'admin_payroll_secret',
      file_format: 'pdf',
    }),
    makeSession()
  );
  assert.equal(generateCalls.length, 1);
  assert.notEqual(generateCalls[0].body.reportKey, 'admin_payroll_secret');
  assert.equal(generateCalls[0].body.reportKey, 'self_payslip');
});

// ─────────────────────────────────────────────────────────────────────────────
// AC 4: FSM cascading filters, data_exchange events, cache keys & stale child validation
// ─────────────────────────────────────────────────────────────────────────────
test('AC4: FSM cascading filters (client_id -> site_id -> user_id), data_exchange events, cache key isolation, and nfm_reply stale child validation', async (t) => {
  resetAllCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });

  // Cache key isolation checks
  const kClient5 = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', { client_id: '5' });
  const kClient6 = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', { client_id: '6' });
  const kUserC5S10 = buildFilterCacheKey('fsm', '1', '919876543210', 'user_id', { client_id: '5', site_id: '10' });
  const kUserC5S20 = buildFilterCacheKey('fsm', '1', '919876543210', 'user_id', { site_id: '20', client_id: '5' });
  const kAllA = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', { client_id: 'ALL' });
  const kAllB = buildFilterCacheKey('fsm', '1', '919876543210', 'site_id', {});
  assert.notEqual(kClient5, kClient6);
  assert.notEqual(kUserC5S10, kUserC5S20);
  assert.equal(kAllA, kAllB);

  const generateCalls: Array<Record<string, any>> = [];
  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    if (url.includes('fsm.mock.test/api/integrations/sahaj/user-context')) {
      return {
        data: {
          found: true,
          portal: 'FSM',
          companies: [
            {
              companyId: 1,
              companyName: 'PugArch FSM One',
              role: 'Admin',
              reports: [
                {
                  reportKey: 'fsm_full',
                  title: 'Full Attendance',
                  formats: ['pdf', 'xlsx'],
                  extraFilters: ['client_id', 'site_id', 'user_id', 'status'],
                },
                {
                  reportKey: 'fsm_client_only',
                  title: 'Client Only Report',
                  formats: ['csv'],
                  requiresDateRange: false,
                  extraFilters: ['client_id'],
                },
                {
                  reportKey: 'employee_attendance',
                  title: 'Employee Attendance Report',
                  formats: ['pdf'],
                  extraFilters: ['client_id', 'site_id', 'user_id'],
                },
              ],
            },
            {
              companyId: 2,
              companyName: 'PugArch FSM Two',
              role: 'Manager',
              reports: [
                {
                  reportKey: 'fsm_two_rep',
                  title: 'Company Two Report',
                  formats: ['pdf'],
                  extraFilters: ['client_id'],
                },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('fsm.mock.test/api/integrations/sahaj/filter-options')) {
      if (String(body.companyId) === '2') {
        if (body.filterKey === 'client_id') {
          return { data: { options: [{ id: 50, title: 'Co2 Client 50' }] } };
        }
        return { data: { options: [] } };
      }
      if (body.filterKey === 'client_id') {
        return { data: { options: [{ id: 5, title: 'Client 5' }, { id: 6, title: 'Client 6' }] } };
      }
      if (body.filterKey === 'site_id') {
        if (body.filters?.client_id === '5') {
          return { data: { options: [{ id: 10, title: 'Site 10' }] } };
        }
        if (body.filters?.client_id === '6') {
          return { data: { options: [{ id: 20, title: 'Site 20' }] } };
        }
        return { data: { options: [{ id: 10, title: 'Site 10' }, { id: 20, title: 'Site 20' }] } };
      }
      if (body.filterKey === 'user_id') {
        if (body.filters?.client_id === '5' && body.filters?.site_id === '10') {
          return { data: { options: [{ id: 101, title: 'Emp 101' }] } };
        }
        if (body.filters?.client_id === '6') {
          return { data: { options: [{ id: 202, title: 'Emp 202' }] } };
        }
        return { data: { options: [{ id: 101, title: 'Emp 101' }, { id: 202, title: 'Emp 202' }] } };
      }
      return { data: { options: [] } };
    }
    if (url.includes('reports/generate')) {
      generateCalls.push(body);
      return {
        data: {
          success: true,
          fileName: 'fsm.pdf',
          mimeType: 'application/pdf',
          downloadUrl: 'https://files.mock.test/fsm.pdf',
        },
      };
    }
    return { data: {} };
  });

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  t.mock.method(CompanyWhatsAppConfig, 'find', () => ({
    select: () => ({
      lean: async () => [
        {
          companyId: PUGARCH_COMPANY_OID,
          reportFlowConfig: { privateKey, singleScreen: true },
        },
      ],
    }),
  }));
  t.mock.method(whatsappService, 'sendWhatsAppMessage', async () => ({ success: true }));
  t.mock.method(whatsappService, 'sendWhatsAppMedia', async () => ({ success: true }));
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. INIT
  const initEnc = encryptFlowRequest(publicKey, {
    action: 'INIT',
    flow_token: 'fsm:919876543210',
  });
  const initRes = decryptFlowResponse(await handleWhatsAppFlowEndpoint(initEnc.body), initEnc.aesKey, initEnc.iv);
  assert.equal(initRes.screen, 'SELECT_FILTERS');
  assert.equal(initRes.data.show_company_picker, true);
  assert.equal(initRes.data.selected_client_id, 'ALL');
  assert.equal(initRes.data.selected_site_id, 'ALL');
  assert.deepEqual(initRes.data.clients.map((c: any) => c.id), ['ALL', '5', '6']);

  // 2. filter_changed: select client_id = 5 -> sites scoped to Client 5 only
  const client5Enc = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'filter_changed',
      changed_field: 'client_id',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_full',
      client_id: '5',
      site_id: '20',
      user_id: '202',
    },
  });
  const client5Res = decryptFlowResponse(await handleWhatsAppFlowEndpoint(client5Enc.body), client5Enc.aesKey, client5Enc.iv);
  assert.equal(client5Res.data.selected_client_id, '5');
  assert.equal(client5Res.data.selected_site_id, 'ALL');
  assert.deepEqual(client5Res.data.sites.map((s: any) => s.id), ['ALL', '10']);

  // 3. filter_changed: switch client_id = 6 -> must NOT collide with Client 5's site cache!
  const client6Enc = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'filter_changed',
      changed_field: 'client_id',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_full',
      client_id: '6',
      site_id: '10',
      user_id: '101',
    },
  });
  const client6Res = decryptFlowResponse(await handleWhatsAppFlowEndpoint(client6Enc.body), client6Enc.aesKey, client6Enc.iv);
  assert.equal(client6Res.data.selected_client_id, '6');
  assert.equal(client6Res.data.selected_site_id, 'ALL');
  assert.deepEqual(client6Res.data.sites.map((s: any) => s.id), ['ALL', '20']);

  // 4. filter_changed: client_id = 5, site_id = 10 -> users scoped to (5, 10)
  const site10Enc = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'filter_changed',
      changed_field: 'site_id',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_full',
      client_id: '5',
      site_id: '10',
      user_id: '202',
      attendance_status: 'present',
      date_preset: 'THIS_MONTH',
      file_format: 'xlsx',
    },
  });
  const site10Res = decryptFlowResponse(await handleWhatsAppFlowEndpoint(site10Enc.body), site10Enc.aesKey, site10Enc.iv);
  assert.equal(site10Res.data.selected_client_id, '5');
  assert.equal(site10Res.data.selected_site_id, '10');
  assert.equal(site10Res.data.selected_user_id, 'ALL');
  assert.equal(site10Res.data.selected_status, 'present');
  assert.equal(site10Res.data.selected_date_preset, 'THIS_MONTH');
  assert.equal(site10Res.data.default_format, 'xlsx');
  assert.deepEqual(site10Res.data.users.map((u: any) => u.id), ['ALL', '101']);

  // 5. report_changed: switch to fsm_client_only
  const repChangedEnc = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'report_changed',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_client_only',
      client_id: '5',
      site_id: '10',
      user_id: '101',
    },
  });
  const repChangedRes = decryptFlowResponse(await handleWhatsAppFlowEndpoint(repChangedEnc.body), repChangedEnc.aesKey, repChangedEnc.iv);
  assert.equal(repChangedRes.data.report_type, 'fsm_client_only');
  assert.equal(repChangedRes.data.show_client, true);
  assert.equal(repChangedRes.data.show_site, false);
  assert.equal(repChangedRes.data.show_user, false);
  assert.equal(repChangedRes.data.selected_client_id, '5');
  assert.equal(repChangedRes.data.selected_site_id, 'ALL');

  // 5b. Unresolved placeholder or unknown client_id safely falls back to ALL
  const unresolvedEnc = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'filter_changed',
      changed_field: 'site_id',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_full',
      client_id: '${form.client_id}',
      site_id: '9999',
      user_id: 'ALL',
    },
  });
  const unresolvedRes = decryptFlowResponse(
    await handleWhatsAppFlowEndpoint(unresolvedEnc.body),
    unresolvedEnc.aesKey,
    unresolvedEnc.iv
  );
  assert.equal(unresolvedRes.data.selected_client_id, 'ALL');
  assert.equal(unresolvedRes.data.selected_site_id, 'ALL');

  // 5c. Single-employee report (employee_attendance) omits "All Employees" and selects first employee
  const singleEmpEnc = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'report_changed',
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'employee_attendance',
      client_id: '5',
      site_id: '10',
      user_id: 'ALL',
    },
  });
  const singleEmpRes = decryptFlowResponse(
    await handleWhatsAppFlowEndpoint(singleEmpEnc.body),
    singleEmpEnc.aesKey,
    singleEmpEnc.iv
  );
  assert.equal(singleEmpRes.data.report_type, 'employee_attendance');
  assert.deepEqual(singleEmpRes.data.users.map((u: any) => u.id), ['101']);
  assert.equal(singleEmpRes.data.selected_user_id, '101');
  assert.equal(repChangedRes.data.show_status, false);
  assert.equal(repChangedRes.data.show_date_range, false);
  assert.equal(repChangedRes.data.default_format, 'csv');

  // 6. company_changed: switch to company '2' -> resets filters and updates reports/clients
  const compChangedEnc = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919876543210',
    data: {
      event: 'company_changed',
      portal_key: 'fsm',
      company_id: '2',
      client_id: '5',
      site_id: '10',
    },
  });
  const compChangedRes = decryptFlowResponse(await handleWhatsAppFlowEndpoint(compChangedEnc.body), compChangedEnc.aesKey, compChangedEnc.iv);
  assert.equal(compChangedRes.data.company_id, '2');
  assert.equal(compChangedRes.data.report_type, 'fsm_two_rep');
  assert.deepEqual(compChangedRes.data.clients.map((c: any) => c.id), ['ALL', '50']);

  // 7. nfm_reply stale child validation:
  // 7a) Stale site_id '20' for client_id '5' drops BOTH site_id and user_id
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_full',
      client_id: '5',
      site_id: '20',
      user_id: '101',
      file_format: 'pdf',
      date_preset: 'TODAY',
    }),
    makeSession()
  );
  assert.equal(generateCalls.length, 1);
  assert.deepEqual(generateCalls[0].filters, { client_id: '5' });

  // 7b) Valid site_id '10' + stale user_id '202' keeps client_id & site_id and drops user_id
  generateCalls.length = 0;
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_full',
      client_id: '5',
      site_id: '10',
      user_id: '202',
      file_format: 'pdf',
      date_preset: 'TODAY',
    }),
    makeSession()
  );
  assert.equal(generateCalls.length, 1);
  assert.deepEqual(generateCalls[0].filters, { client_id: '5', site_id: '10' });

  // 7c) Valid client_id '5' + site_id '10' + user_id '101' forwards all three
  generateCalls.length = 0;
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      company_id: '1',
      report_type: 'fsm_full',
      client_id: '5',
      site_id: '10',
      user_id: '101',
      attendance_status: 'present',
      file_format: 'xlsx',
      date_preset: 'TODAY',
    }),
    makeSession()
  );
  assert.equal(generateCalls.length, 1);
  assert.deepEqual(generateCalls[0].filters, {
    client_id: '5',
    site_id: '10',
    user_id: '101',
    status: 'present',
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// AC 5: Saafai filter mappings remain intact
// ─────────────────────────────────────────────────────────────────────────────
test('AC5: Existing Saafai filter mappings (type_id <-> zone_id, location_id <-> washroom_id, cleaner_id, review_filter <-> review_status) remain intact', async (t) => {
  resetAllCaches();
  setupDefaultDbStubs(t);
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: false } });

  const generateCalls: Array<Record<string, any>> = [];
  const saafaiComp: ExternalPortalCompany = {
    companyId: 'corp-09',
    companyName: 'Nagpur Municipal Corp',
    role: 'Admin',
    reports: [
      {
        reportKey: 'zone_wise',
        title: 'Zone Wise Report',
        formats: ['pdf', 'xlsx'],
        extraFilters: ['type_id', 'location_id', 'cleaner_id', 'review_filter'],
      },
    ],
  };

  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    if (url.includes('user-context')) {
      return {
        data: {
          found: true,
          portal: 'SAFAI',
          companies: [saafaiComp],
        },
      };
    }
    if (url.includes('filter-options')) {
      if (body.filterKey === 'type_id') {
        return { data: { options: [{ id: 'z-1', title: 'Zone 1' }, { id: 'z-2', title: 'Zone 2' }] } };
      }
      if (body.filterKey === 'location_id') {
        if (body.filters?.type_id === 'z-1') {
          return { data: { options: [{ id: 'w-1', title: 'Washroom 1' }] } };
        }
        return { data: { options: [{ id: 'w-1', title: 'Washroom 1' }, { id: 'w-2', title: 'Washroom 2' }] } };
      }
      if (body.filterKey === 'cleaner_id') {
        return { data: { options: [{ id: 'cl-7', title: 'Cleaner 7' }] } };
      }
      return { data: { options: [] } };
    }
    if (url.includes('reports/generate')) {
      generateCalls.push(body);
      return {
        data: {
          success: true,
          fileName: 'saafai.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          downloadUrl: 'https://files.mock.test/saafai.xlsx',
        },
      };
    }
    return { data: {} };
  });

  t.mock.method(whatsappService, 'sendWhatsAppMessage', async () => ({ success: true }));
  t.mock.method(whatsappService, 'sendWhatsAppMedia', async () => ({ success: true }));
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. Flow screen data maps Saafai filters and keeps FSM flags false
  const saafaiScreen = await buildFilterScreenData({
    portalKey: 'saafai',
    portalLabel: 'Saafai Portal',
    phone: '919876543210',
    comp: saafaiComp,
    allCompanies: [saafaiComp],
    report: saafaiComp.reports[0],
    selectedZoneId: 'z-1',
    showReportPicker: true,
    singleScreen: true,
  });

  assert.equal(saafaiScreen.portal_key, 'saafai');
  assert.equal(saafaiScreen.show_zone, true);
  assert.equal(saafaiScreen.show_washroom, true);
  assert.equal(saafaiScreen.show_cleaner, true);
  assert.equal(saafaiScreen.show_review_status, true);
  assert.equal(saafaiScreen.show_client, false);
  assert.equal(saafaiScreen.show_site, false);
  assert.equal(saafaiScreen.show_user, false);
  assert.equal(saafaiScreen.show_status, false);
  assert.deepEqual(saafaiScreen.zones.map((z: any) => z.id), ['ALL', 'z-1', 'z-2']);
  assert.deepEqual(saafaiScreen.washrooms.map((w: any) => w.id), ['ALL', 'w-1']);
  assert.deepEqual(saafaiScreen.cleaners.map((c: any) => c.id), ['ALL', 'cl-7']);
  assert.deepEqual(saafaiScreen.review_statuses.map((r: any) => r.id), ['ALL', 'reviewed', 'unreviewed']);

  // 2. Valid Saafai nfm_reply maps all 4 fields & custom date range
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

  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0].format, 'xlsx');
  assert.equal(generateCalls[0].fromDate, '2026-12-01');
  assert.equal(generateCalls[0].toDate, '2026-12-05');
  assert.deepEqual(generateCalls[0].filters, {
    type_id: 'z-1',
    location_id: 'w-1',
    cleaner_id: 'cl-7',
    review_filter: 'reviewed',
  });

  // 3. Stale washroom_id 'w-2' (not in zone 'z-1') is dropped
  generateCalls.length = 0;
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919876543210',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'saafai',
      company_id: 'corp-09',
      report_type: 'zone_wise',
      zone_id: 'z-1',
      washroom_id: 'w-2',
      file_format: 'pdf',
      date_preset: 'TODAY',
    }),
    makeSession()
  );
  assert.equal(generateCalls.length, 1);
  assert.deepEqual(generateCalls[0].filters, { type_id: 'z-1' });
});

// ─────────────────────────────────────────────────────────────────────────────
// AC 6: "FSM & Saafai v2" template schema & Meta/Integration HTTP endpoints
// ─────────────────────────────────────────────────────────────────────────────
test('AC6: "FSM & Saafai v2" flow template schema matches runtime data & Meta provisioning + filter-options endpoints work end-to-end', async (t) => {
  resetAllCaches();

  // A) Validate template JSON files & alignment with buildInitialFlowScreen
  const workspaceBuf = fs.readFileSync(WORKSPACE_FLOW_PATH);
  const backendBuf = fs.readFileSync(BACKEND_FLOW_PATH);
  assert.equal(Buffer.compare(workspaceBuf, backendBuf), 0);

  const flowJson = JSON.parse(workspaceBuf.toString('utf8'));
  assert.equal(flowJson.version, '6.0');
  assert.equal(flowJson.data_api_version, '3.0');
  assert.deepEqual(flowJson.routing_model, { SELECT_FILTERS: [] });
  assert.equal(flowJson.screens.length, 1);

  const screen = flowJson.screens[0];
  assert.equal(screen.id, 'SELECT_FILTERS');
  assert.equal(screen.terminal, true);

  const dataRefs = collectDataRefs(screen.layout);
  for (const ref of dataRefs) {
    assert.ok(screen.data[ref], `Template data schema missing ${ref}`);
    assert.ok('__example__' in screen.data[ref], `Template data.${ref} missing __example__`);
  }

  const components = collectComponents(screen.layout);
  const seenNames = new Set<string>();
  for (const comp of components) {
    if (comp.name) {
      assert.equal(seenNames.has(comp.name), false, `Duplicate component name: ${comp.name}`);
      seenNames.add(comp.name);
    }
    if (typeof comp.visible === 'string' && comp.visible.includes('${data.')) {
      assert.notEqual(comp.required, true);
    }
  }

  // Runtime screen data from buildInitialFlowScreen satisfies every ${data.*} ref in template
  const emptyRuntime = await buildInitialFlowScreen(
    'fsm',
    '919503670561',
    { portalKey: 'fsm', portalLabel: 'FSM Portal', found: false, companies: [] },
    { singleScreen: true }
  );
  for (const ref of dataRefs) {
    assert.notEqual(emptyRuntime.data[ref], undefined, `buildInitialFlowScreen missing template ref ${ref}`);
  }

  // B) Meta provisioning routes (GET /report-flows & POST /report-flow/publish)
  const origFindById = CompanyWhatsAppConfig.findById;
  const origAxiosGet = axios.get;
  const origAxiosPost = axios.post;
  const origInvalidateCompanyCache = FlowCacheService.invalidateCompanyCache;
  const origInvalidateTenantL1 = whatsappRoutesModule.invalidateTenantL1Cache;
  const origInvalidateFlowKey = whatsappFlowServiceModule.invalidateFlowKeyCache;

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  try {
    (FlowCacheService as any).invalidateCompanyCache = async () => {};
    (whatsappRoutesModule as any).invalidateTenantL1Cache = () => {};
    (whatsappFlowServiceModule as any).invalidateFlowKeyCache = () => {};

    let mockDoc: any = {
      _id: '69c239c49eb60be8ef398211',
      companyId: '6a13963add261699de249175',
      phoneNumberId: '1037629036097222',
      businessAccountId: '896743146536779',
      wabaId: '896743146536779',
      accessToken: 'MOCK_META_ACCESS_TOKEN',
      reportFlowConfig: {
        enabled: true,
        flowId: '1985404115776697',
        flowMode: 'published',
        singleScreen: true,
        privateKey,
        publicKey,
        keyRegisteredAt: new Date('2026-12-07T12:44:18.306Z'),
      },
      async save() {
        return this;
      },
    };
    (CompanyWhatsAppConfig as any).findById = async () => mockDoc;

    // 1. GET /report-flows & POST /report-flow/publish (create -> upload -> publish)
    const createdFlowId = '333444555666';
    let metaFlows: any[] = [
      { id: '1985404115776697', name: 'saafai_reports_v2', status: 'PUBLISHED', endpoint_uri: 'https://sahaj.pugarch.in/webhook/flow' },
    ];
    const metaPostUrls: string[] = [];

    (axios as any).get = async () => ({ data: { data: metaFlows } });
    (axios as any).post = async (url: string) => {
      metaPostUrls.push(url);
      if (url.endsWith('/flows')) return { data: { id: createdFlowId } };
      if (url.endsWith('/assets')) return { data: { success: true, validation_errors: [] } };
      if (url.endsWith('/publish')) return { data: { success: true } };
      return { data: { success: true } };
    };

    await withServer('/api/whatsapp-config', companyWhatsAppConfigRouter, async (baseUrl) => {
      const getFlowsRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flows`);
      assert.equal(getFlowsRes.status, 200);
      const getFlowsJson = await getFlowsRes.json();
      assert.equal(getFlowsJson.success, true);
      assert.equal(getFlowsJson.data.length, 1);

      const pubRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flowName: 'FSM & Saafai v2',
          endpointUri: 'https://sahaj.pugarch.in/webhook/flow',
        }),
      });
      assert.equal(pubRes.status, 200);
      const pubText = await pubRes.text();
      assert.equal(pubText.includes('PRIVATE KEY'), false);
      assert.equal(pubText.includes('MOCK_META_ACCESS_TOKEN'), false);
      const pubJson = JSON.parse(pubText);
      assert.equal(pubJson.data.flowId, createdFlowId);
      assert.equal(pubJson.data.flowName, 'FSM & Saafai v2');
      assert.equal(pubJson.data.status, 'PUBLISHED');
      assert.equal(pubJson.data.reused, false);
      assert.equal(mockDoc.reportFlowConfig.flowId, createdFlowId);
      assert.equal(mockDoc.reportFlowConfig.flowName, 'FSM & Saafai v2');
      assert.equal(metaPostUrls.length, 3);
      assert.match(metaPostUrls[0], /\/896743146536779\/flows$/);
      assert.match(metaPostUrls[1], /\/333444555666\/assets$/);
      assert.match(metaPostUrls[2], /\/333444555666\/publish$/);

      // Idempotent second call when Meta now returns PUBLISHED "FSM & Saafai v2"
      metaPostUrls.length = 0;
      metaFlows = [
        ...metaFlows,
        { id: createdFlowId, name: 'FSM & Saafai v2', status: 'PUBLISHED', endpoint_uri: 'https://sahaj.pugarch.in/webhook/flow' },
      ];
      const reuseRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowName: 'FSM & Saafai v2' }),
      });
      assert.equal(reuseRes.status, 200);
      const reuseJson = await reuseRes.json();
      assert.equal(reuseJson.data.reused, true);
      assert.equal(metaPostUrls.length, 0);
    });
  } finally {
    (CompanyWhatsAppConfig as any).findById = origFindById;
    (axios as any).get = origAxiosGet;
    (axios as any).post = origAxiosPost;
    (FlowCacheService as any).invalidateCompanyCache = origInvalidateCompanyCache;
    (whatsappRoutesModule as any).invalidateTenantL1Cache = origInvalidateTenantL1;
    (whatsappFlowServiceModule as any).invalidateFlowKeyCache = origInvalidateFlowKey;
  }

  // C) POST /api/integrations/:key/filter-options end-to-end with mocked externalHttpClient
  setupIntegrationConfigs(t, { saafai: { enabled: true }, fsm: { enabled: true } });
  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    assert.match(url, /fsm\.mock\.test\/api\/integrations\/sahaj\/filter-options$/);
    if (body.companyId === 'err_401') {
      const err: any = new Error('Unauthorized');
      err.response = { status: 401, data: { message: 'Invalid FSM API key' } };
      throw err;
    }
    return {
      data: {
        success: true,
        options: [{ id: 10, title: 'Site Alpha' }],
      },
    };
  });

  await withServer('/api/integrations', integrationConfigRouter, async (baseUrl) => {
    const okRes = await httpRequest(`${baseUrl}/fsm/filter-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '919503670561',
        companyId: '1',
        filterKey: 'site_id',
        filters: { client_id: '5' },
      }),
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);
    assert.deepEqual(okJson.data, [{ id: '10', title: 'Site Alpha' }]);

    const errRes = await httpRequest(`${baseUrl}/fsm/filter-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '919503670561',
        companyId: 'err_401',
        filterKey: 'site_id',
      }),
    });
    assert.equal(errRes.status, 401);
    const errJson = await errRes.json();
    assert.equal(errJson.success, false);
    assert.equal(errJson.message, 'Invalid FSM API key');
  });
});

test('AC7: Strict portal isolation (SUPERADMIN Saafai, EMPLOYEE extraFilters:[], OPS_MANAGER FSM) and nfm_reply omitted hidden fields', async (t) => {
  resetAllCaches();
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

  const superAdminSaafai: ExternalPortalCompany = {
    companyId: '1',
    companyName: 'Saafai HQ',
    role: 'SUPERADMIN',
    reports: [
      {
        reportKey: 'saafai_summary',
        title: 'Saafai Summary',
        formats: ['pdf', 'xlsx'],
        defaultFormat: 'pdf',
        requiresDateRange: true,
      },
    ],
  };

  const employeeFsm: ExternalPortalCompany = {
    companyId: '2',
    companyName: 'FSM HQ',
    role: 'EMPLOYEE',
    reports: [
      {
        reportKey: 'employee_attendance',
        title: 'Employee Attendance',
        formats: ['pdf'],
        defaultFormat: 'pdf',
        requiresDateRange: true,
        extraFilters: [],
      },
    ],
  };

  const opsManagerFsm: ExternalPortalCompany = {
    companyId: '3',
    companyName: 'FSM Ops',
    role: 'OPS_MANAGER',
    reports: [
      {
        reportKey: 'client_attendance',
        title: 'Client Attendance',
        formats: ['pdf', 'xlsx'],
        defaultFormat: 'xlsx',
        requiresDateRange: true,
        extraFilters: ['client_id', 'site_id', 'user_id'],
      },
    ],
  };

  const generateCalls: Array<Record<string, any>> = [];
  const siteQueries: Array<Record<string, any>> = [];

  t.mock.method(externalHttpClient, 'post', async (url: string, body: any) => {
    if (url.includes('saafai.mock.test/api/integrations/sahaj/user-context')) {
      return { data: { found: true, portal: 'Saafai', companies: [superAdminSaafai] } };
    }
    if (url.includes('fsm.mock.test/api/integrations/sahaj/user-context')) {
      const comp = body.phone === '919111111112' ? opsManagerFsm : employeeFsm;
      return { data: { found: true, portal: 'FSM', companies: [comp] } };
    }
    if (url.includes('filter-options')) {
      if (body.filterKey === 'site_id') siteQueries.push(body.filters || {});
      if (body.filterKey === 'client_id') return { data: { options: [{ id: '5', title: 'Client 5' }] } };
      if (body.filterKey === 'site_id') return { data: { options: [{ id: '10', title: 'Site 10' }] } };
      if (body.filterKey === 'user_id') return { data: { options: [{ id: '101', title: 'Emp 101' }] } };
      return { data: { options: [] } };
    }
    if (url.includes('reports/generate')) {
      generateCalls.push(body);
      return {
        data: {
          success: true,
          fileName: `out.${body.format}`,
          mimeType: 'application/pdf',
          downloadUrl: `https://files.mock.test/out.${body.format}`,
        },
      };
    }
    return { data: {} };
  });

  t.mock.method(whatsappService, 'sendWhatsAppMessage', async () => ({ success: true }));
  t.mock.method(whatsappService, 'sendWhatsAppMedia', async () => ({ success: true }));
  t.mock.method(sessionService, 'updateSession', async () => {});

  // 1. Dual-portal SUPERADMIN selecting Saafai
  const saafaiScreen = await buildFilterScreenData({
    portalKey: 'saafai',
    portalLabel: 'Saafai Portal',
    phone: '919111111111',
    comp: superAdminSaafai,
    allCompanies: [superAdminSaafai],
    report: superAdminSaafai.reports[0],
    showReportPicker: true,
    singleScreen: true,
  });
  assert.equal(saafaiScreen.show_client, false);
  assert.equal(saafaiScreen.show_site, false);
  assert.equal(saafaiScreen.show_user, false);
  assert.equal(saafaiScreen.show_status, false);
  assert.ok(saafaiScreen.file_formats.length >= 1);
  assert.ok(saafaiScreen.file_formats.some((f: any) => f.id === saafaiScreen.default_format));

  // 2. Dual-portal EMPLOYEE selecting FSM Employee Attendance (extraFilters: [])
  const empScreen = await buildFilterScreenData({
    portalKey: 'fsm',
    portalLabel: 'FSM Portal',
    phone: '919111111111',
    comp: employeeFsm,
    allCompanies: [employeeFsm],
    report: employeeFsm.reports[0],
    showReportPicker: true,
    singleScreen: true,
  });
  for (const k of [
    'show_zone',
    'show_washroom',
    'show_cleaner',
    'show_review_status',
    'show_client',
    'show_site',
    'show_user',
    'show_status',
  ]) {
    assert.equal(empScreen[k], false, `${k} must be false`);
  }
  assert.ok(empScreen.file_formats.length >= 1);
  assert.ok(empScreen.file_formats.some((f: any) => f.id === empScreen.default_format));

  // 3. OPS_MANAGER selecting FSM Client Attendance -> only FSM flags & cascading resets
  const opsReq = encryptFlowRequest(publicKey, {
    action: 'data_exchange',
    screen: 'SELECT_FILTERS',
    flow_token: 'fsm:919111111112',
    data: {
      event: 'filter_changed',
      changed_field: 'client_id',
      portal_key: 'fsm',
      company_id: '3',
      report_type: 'client_attendance',
      client_id: '5',
      site_id: '10',
      user_id: '101',
    },
  });
  const opsResEnc = await handleWhatsAppFlowEndpoint(opsReq.body);
  const opsRes = decryptFlowResponse(opsResEnc, opsReq.aesKey, opsReq.iv);
  assert.equal(opsRes.data.show_zone, false);
  assert.equal(opsRes.data.show_washroom, false);
  assert.equal(opsRes.data.show_cleaner, false);
  assert.equal(opsRes.data.show_review_status, false);
  assert.equal(opsRes.data.show_client, true);
  assert.equal(opsRes.data.show_site, true);
  assert.equal(opsRes.data.show_user, true);
  assert.equal(opsRes.data.show_status, false);
  assert.ok(siteQueries.some((q) => q.client_id === '5'));

  // 4. nfm_reply with omitted hidden fields submits cleanly
  await handleExternalReportInteraction(
    makePugarchCompany(),
    '919111111111',
    'ext_report_flow_submit',
    JSON.stringify({
      portal_key: 'fsm',
      fallback_company_id: '2',
      fallback_report_type: 'employee_attendance',
      date_preset: 'TODAY',
      file_format: 'pdf',
    }),
    makeSession({ phoneNumber: '919111111111' })
  );
  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0].reportKey, 'employee_attendance');
  assert.deepEqual(generateCalls[0].filters, {});
});
