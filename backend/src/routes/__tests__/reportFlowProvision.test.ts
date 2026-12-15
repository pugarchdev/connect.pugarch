delete process.env.REDIS_HOST;
delete process.env.REDIS_URL;

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import axios from 'axios';

// Capture and unref module-level background intervals (e.g. sessionService cleanup timer) so node:test exits cleanly
const origSetInterval = global.setInterval;
const moduleIntervals: Array<ReturnType<typeof setInterval>> = [];
(global as any).setInterval = (...args: Parameters<typeof setInterval>) => {
  const handle = origSetInterval(...args);
  if (handle && typeof handle.unref === 'function') handle.unref();
  moduleIntervals.push(handle);
  return handle;
};

// Stub auth & RBAC before loading routers so router-level middleware uses test superadmin
const authModule = require('../../middleware/auth');
const rbacModule = require('../../middleware/rbac');
authModule.authenticate = (req: any, _res: any, next: any) => {
  req.user = { _id: '507f1f77bcf86cd799439011', isSuperAdmin: true };
  next();
};
rbacModule.requireSuperAdmin = (_req: any, _res: any, next: any) => next();

const CompanyWhatsAppConfigModule = require('../../models/CompanyWhatsAppConfig');
const CompanyWhatsAppConfig = CompanyWhatsAppConfigModule.default;
const FlowCacheModule = require('../../services/flowCacheService');
const whatsappRoutesModule = require('../whatsapp.routes');
const whatsappFlowServiceModule = require('../../services/whatsappFlowService');
const PlatformIntegrationConfigModule = require('../../models/PlatformIntegrationConfig');
const PlatformIntegrationConfig = PlatformIntegrationConfigModule.default;
const externalReportServiceModule = require('../../services/externalReportService');

const companyWhatsAppConfigRouter = require('../companyWhatsAppConfig.routes').default;
const integrationConfigRouter = require('../integrationConfig.routes').default;

global.setInterval = origSetInterval;

test.after(() => {
  for (const h of moduleIntervals) clearInterval(h);
});

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const WORKSPACE_FLOW_PATH = path.join(REPO_ROOT, 'whatsapp_templates', 'fsm_saafai_reports_v2_flow.json');
const BACKEND_FLOW_PATH = path.join(REPO_ROOT, 'backend', 'src', 'templates', 'fsm_saafai_reports_v2_flow.json');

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
  if (typeof node.type === 'string') {
    out.push(node);
  }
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

test('Flow JSON v6.0 template: byte-identical, valid schemas, unique names, conditional dates, dynamic formats & cascading payloads', () => {
  const workspaceBuf = fs.readFileSync(WORKSPACE_FLOW_PATH);
  const backendBuf = fs.readFileSync(BACKEND_FLOW_PATH);
  assert.equal(
    Buffer.compare(workspaceBuf, backendBuf),
    0,
    'whatsapp_templates/fsm_saafai_reports_v2_flow.json and backend/src/templates/fsm_saafai_reports_v2_flow.json must be byte-identical'
  );

  const flow = JSON.parse(workspaceBuf.toString('utf8'));
  assert.equal(flow.version, '6.0');
  assert.equal(flow.data_api_version, '3.0');
  assert.deepEqual(flow.routing_model, { SELECT_FILTERS: [] });
  assert.equal(flow.screens.length, 1);

  const screen = flow.screens[0];
  assert.equal(screen.id, 'SELECT_FILTERS');
  assert.equal(screen.terminal, true);
  assert.ok(screen.data && typeof screen.data === 'object');

  // 1. All ${data.*} references in layout must exist in screen.data with type + __example__
  const dataRefs = collectDataRefs(screen.layout);
  assert.ok(dataRefs.size > 0);
  for (const key of dataRefs) {
    const schema = screen.data[key];
    assert.ok(schema, `screen.data is missing "${key}" referenced in layout`);
    assert.ok(typeof schema.type === 'string' && schema.type.length > 0, `screen.data.${key} missing type`);
    assert.ok('__example__' in schema, `screen.data.${key} missing __example__`);
  }

  // 2. Every component name on the screen must be unique & no hidden visible:${data.*} component may have static required:true
  const components = collectComponents(screen.layout);
  const names: string[] = [];
  for (const comp of components) {
    if (typeof comp.name === 'string') {
      assert.ok(!names.includes(comp.name), `Duplicate component name "${comp.name}"`);
      names.push(comp.name);
    }
    if (typeof comp.visible === 'string' && comp.visible.includes('${data.')) {
      assert.notEqual(
        comp.required,
        true,
        `Conditionally visible component "${comp.name || comp.type}" must not have static required: true`
      );
    }
  }

  // 3. Verify FSM & Saafai dropdowns and cascading resets
  const byName = new Map(components.filter((c) => c.name).map((c) => [c.name, c]));
  for (const expectedName of [
    'company_id',
    'report_type_override',
    'zone_id',
    'washroom_id',
    'cleaner_id',
    'review_status',
    'client_id',
    'site_id',
    'user_id',
    'attendance_status',
    'date_preset',
    'start_date',
    'end_date',
    'file_format',
  ]) {
    assert.ok(byName.has(expectedName), `Missing expected component "${expectedName}"`);
  }

  const clientDropdown = byName.get('client_id');
  assert.equal(clientDropdown['on-select-action']?.name, 'data_exchange');
  assert.equal(clientDropdown['on-select-action']?.payload?.site_id, 'ALL');
  assert.equal(clientDropdown['on-select-action']?.payload?.user_id, 'ALL');

  const siteDropdown = byName.get('site_id');
  assert.equal(siteDropdown['on-select-action']?.name, 'data_exchange');
  assert.equal(siteDropdown['on-select-action']?.payload?.user_id, 'ALL');

  const zoneDropdown = byName.get('zone_id');
  assert.equal(zoneDropdown['on-select-action']?.name, 'data_exchange');
  assert.equal(zoneDropdown['on-select-action']?.payload?.washroom_id, 'ALL');

  const washroomDropdown = byName.get('washroom_id');
  assert.equal(washroomDropdown['on-select-action'], undefined);

  // 4. Conditional show_date_range wraps date_preset and nested CUSTOM date pickers
  const dateRangeIf = components.find(
    (c) => c.type === 'If' && c.condition === '${data.show_date_range}'
  );
  assert.ok(dateRangeIf, 'Missing If condition for ${data.show_date_range}');
  const innerDateNames = collectComponents(dateRangeIf.then)
    .map((c) => c.name)
    .filter(Boolean);
  assert.deepEqual(innerDateNames, ['date_preset', 'start_date', 'end_date']);

  // 5. Dynamic file_format uses ${data.default_format} & ${data.file_formats}
  const fileFormatComp = byName.get('file_format');
  assert.equal(fileFormatComp['init-value'], '${data.default_format}');
  assert.equal(fileFormatComp['data-source'], '${data.file_formats}');

  // 6. Footer complete payload forwards both FSM & Saafai fields
  const footer = components.find((c) => c.type === 'Footer');
  assert.ok(footer);
  assert.equal(footer['on-click-action']?.name, 'complete');
  const footerPayload = footer['on-click-action']?.payload || {};
  for (const key of [
    'portal_key',
    'company_id',
    'fallback_company_id',
    'report_type',
    'fallback_report_type',
    'zone_id',
    'washroom_id',
    'cleaner_id',
    'review_status',
    'client_id',
    'site_id',
    'user_id',
    'attendance_status',
    'date_preset',
    'start_date',
    'end_date',
    'file_format',
  ]) {
    assert.ok(key in footerPayload, `Footer payload missing "${key}"`);
  }
});

test('GET /report-flows and POST /report-flow/publish: endpoint validation, idempotent PUBLISHED reuse, DRAFT update, new creation, key stripping & cache invalidation', async () => {
  const origFindById = CompanyWhatsAppConfig.findById;
  const origAxiosGet = axios.get;
  const origAxiosPost = axios.post;
  const origInvalidateCompanyCache = FlowCacheModule.FlowCacheService.invalidateCompanyCache;
  const origInvalidateTenantL1 = whatsappRoutesModule.invalidateTenantL1Cache;
  const origInvalidateFlowKey = whatsappFlowServiceModule.invalidateFlowKeyCache;
  const origPublicBase = process.env.PUBLIC_API_BASE_URL;
  const origApiBase = process.env.API_BASE_URL;

  const { publicKey: existingPublicKey, privateKey: existingPrivateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  try {
    let invalidateCompanyCalls = 0;
    let invalidateL1Calls: Array<string | undefined> = [];
    let invalidateKeyCalls = 0;

    FlowCacheModule.FlowCacheService.invalidateCompanyCache = async () => {
      invalidateCompanyCalls += 1;
    };
    whatsappRoutesModule.invalidateTenantL1Cache = (phoneNumberId?: string) => {
      invalidateL1Calls.push(phoneNumberId);
      origInvalidateTenantL1(phoneNumberId);
    };
    whatsappFlowServiceModule.invalidateFlowKeyCache = () => {
      invalidateKeyCalls += 1;
      origInvalidateFlowKey();
    };

    const makeMockConfig = (overrides: Record<string, any> = {}) => {
      const doc: any = {
        _id: '69c239c49eb60be8ef398211',
        companyId: '6a13963add261699de249175',
        phoneNumberId: '1037629036097222',
        businessAccountId: '896743146536779',
        wabaId: '896743146536779',
        accessToken: 'SUPER_SECRET_META_TOKEN',
        verifyToken: 'SUPER_SECRET_VERIFY',
        webhookSecret: 'SUPER_SECRET_WEBHOOK',
        reportFlowConfig: {
          enabled: false,
          flowId: '',
          flowMode: 'draft',
          singleScreen: false,
          privateKey: existingPrivateKey,
          publicKey: existingPublicKey,
          keyRegisteredAt: new Date('2026-12-07T12:44:18.306Z'),
        },
        saveCalled: 0,
        async save() {
          this.saveCalled += 1;
          return this;
        },
        ...overrides,
      };
      return doc;
    };

    // A) GET /report-flows
    let activeDoc = makeMockConfig();
    CompanyWhatsAppConfig.findById = async () => activeDoc;
    (axios as any).get = async (url: string) => {
      assert.match(url, /\/v19\.0\/896743146536779\/flows$/);
      return {
        data: {
          data: [
            { id: '1985404115776697', name: 'saafai_reports_v2', status: 'PUBLISHED', endpoint_uri: 'https://sahaj.pugarch.in/webhook/flow' },
            { id: '999000111222', name: 'FSM & Saafai v2', status: 'DRAFT', endpoint_uri: 'https://sahaj.pugarch.in/webhook/flow' },
          ],
        },
      };
    };

    await withServer('/api/whatsapp-config', companyWhatsAppConfigRouter, async (baseUrl) => {
      const listRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flows`);
      assert.equal(listRes.status, 200);
      const listJson: any = await listRes.json();
      assert.equal(listJson.success, true);
      assert.equal(listJson.data.length, 2);
      assert.equal(listJson.data[1].name, 'FSM & Saafai v2');

      // B) Early 400 rejection for non-HTTPS or localhost endpointUri (0 Meta calls)
      let metaCalls = 0;
      (axios as any).get = async () => {
        metaCalls += 1;
        return { data: { data: [] } };
      };
      (axios as any).post = async () => {
        metaCalls += 1;
        return { data: {} };
      };

      for (const badUri of [
        'http://sahaj.pugarch.in/webhook/flow',
        'https://localhost:5000/webhook/flow',
        'https://127.0.0.1/webhook/flow',
      ]) {
        const badRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpointUri: badUri }),
        });
        assert.equal(badRes.status, 400, `Expected 400 for bad endpointUri ${badUri}`);
        assert.equal(metaCalls, 0, 'Must reject bad endpointUri before calling Meta Graph API');
      }

      // C) Idempotent reuse when matching PUBLISHED flow already exists (no POST /flows, /assets, or /publish)
      const postCalls: string[] = [];
      (axios as any).get = async () => ({
        data: {
          data: [
            {
              id: '222333444555',
              name: 'FSM & Saafai v2',
              status: 'PUBLISHED',
              endpoint_uri: 'https://sahaj.pugarch.in/webhook/flow',
            },
          ],
        },
      });
      (axios as any).post = async (url: string) => {
        postCalls.push(url);
        return { data: {} };
      };
      // Also verify localhost PUBLIC_API_BASE_URL is ignored in favor of existing HTTPS Meta endpoint
      process.env.PUBLIC_API_BASE_URL = 'http://localhost:5000';
      delete process.env.API_BASE_URL;

      activeDoc = makeMockConfig();
      const reuseRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowName: 'FSM & Saafai v2' }),
      });
      assert.equal(reuseRes.status, 200);
      const reuseText = await reuseRes.text();
      assert.equal(reuseText.includes('PRIVATE KEY'), false, 'privateKey must be stripped from HTTP response');
      assert.equal(reuseText.includes('SUPER_SECRET_META_TOKEN'), false, 'accessToken must not appear in response');
      const reuseJson: any = JSON.parse(reuseText);
      assert.equal(reuseJson.data.reused, true);
      assert.equal(reuseJson.data.flowId, '222333444555');
      assert.equal(reuseJson.data.status, 'PUBLISHED');
      assert.equal(reuseJson.data.endpointUri, 'https://sahaj.pugarch.in/webhook/flow');
      assert.equal(postCalls.length, 0, 'Idempotent PUBLISHED reuse must NOT call POST /flows, /assets, or /publish');
      assert.equal(activeDoc.reportFlowConfig.flowName, 'FSM & Saafai v2');
      assert.equal(activeDoc.reportFlowConfig.flowMode, 'published');
      assert.equal(activeDoc.reportFlowConfig.enabled, true);
      assert.equal(invalidateKeyCalls >= 1, true);
      assert.ok(invalidateL1Calls.includes('1037629036097222'));

      // D) Mismatched endpoint_uri on existing PUBLISHED flow without forceNew returns 409
      const conflictRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flowName: 'FSM & Saafai v2',
          endpointUri: 'https://other.pugarch.in/webhook/flow',
        }),
      });
      assert.equal(conflictRes.status, 409);

      // E) Existing DRAFT flow updates endpoint_uri, uploads FLOW_JSON, and publishes
      const draftPostCalls: Array<{ url: string; body: any }> = [];
      (axios as any).get = async () => ({
        data: {
          data: [
            {
              id: '777888999',
              name: 'FSM & Saafai v2',
              status: 'DRAFT',
              endpoint_uri: 'https://old.pugarch.in/webhook/flow',
            },
          ],
        },
      });
      (axios as any).post = async (url: string, body: any) => {
        draftPostCalls.push({ url, body });
        if (url.endsWith('/assets')) return { data: { success: true, validation_errors: [] } };
        if (url.endsWith('/publish')) return { data: { success: true } };
        return { data: { success: true } };
      };
      process.env.PUBLIC_API_BASE_URL = 'https://sahaj.pugarch.in';
      activeDoc = makeMockConfig();
      const draftRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowName: 'FSM & Saafai v2' }),
      });
      assert.equal(draftRes.status, 200);
      const draftJson: any = await draftRes.json();
      assert.equal(draftJson.data.reused, false);
      assert.equal(draftJson.data.flowId, '777888999');
      assert.equal(draftJson.data.status, 'PUBLISHED');
      assert.equal(draftPostCalls.length, 3);
      assert.match(draftPostCalls[0].url, /\/777888999$/);
      assert.equal(draftPostCalls[0].body.endpoint_uri, 'https://sahaj.pugarch.in/webhook/flow');
      assert.match(draftPostCalls[1].url, /\/777888999\/assets$/);
      assert.match(draftPostCalls[2].url, /\/777888999\/publish$/);

      // F) Missing RSA keys + new flow creation registers encryption key, creates flow, uploads assets, publishes
      const newPostCalls: string[] = [];
      (axios as any).get = async () => ({ data: { data: [] } });
      (axios as any).post = async (url: string) => {
        newPostCalls.push(url);
        if (url.endsWith('/whatsapp_business_encryption')) return { data: { success: true } };
        if (url.endsWith('/flows')) return { data: { id: '555666777' } };
        if (url.endsWith('/assets')) return { data: { success: true, validation_errors: [] } };
        if (url.endsWith('/publish')) return { data: { success: true } };
        return { data: {} };
      };
      activeDoc = makeMockConfig({
        reportFlowConfig: {
          enabled: false,
          flowId: '',
          flowMode: 'draft',
          singleScreen: false,
        },
      });
      const newRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowName: 'FSM & Saafai v2' }),
      });
      assert.equal(newRes.status, 200);
      const newText = await newRes.text();
      assert.equal(newText.includes('PRIVATE KEY'), false);
      const newJson: any = JSON.parse(newText);
      assert.equal(newJson.data.flowId, '555666777');
      assert.equal(newJson.data.reportFlowConfig.hasPrivateKey, true);
      assert.equal(newJson.data.reportFlowConfig.hasPublicKey, true);
      assert.equal(newPostCalls.length, 4);
      assert.match(newPostCalls[0], /\/1037629036097222\/whatsapp_business_encryption$/);
      assert.match(newPostCalls[1], /\/896743146536779\/flows$/);
      assert.match(newPostCalls[2], /\/555666777\/assets$/);
      assert.match(newPostCalls[3], /\/555666777\/publish$/);

      // G) validation_errors on /assets returns 400 and skips /publish
      const errPostCalls: string[] = [];
      (axios as any).post = async (url: string) => {
        errPostCalls.push(url);
        if (url.endsWith('/flows')) return { data: { id: '888111' } };
        if (url.endsWith('/assets')) {
          return { data: { success: false, validation_errors: [{ message: 'Invalid component' }] } };
        }
        return { data: {} };
      };
      activeDoc = makeMockConfig();
      const valErrRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211/report-flow/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowName: 'FSM & Saafai v2' }),
      });
      assert.equal(valErrRes.status, 400);
      assert.equal(errPostCalls.some((u) => u.endsWith('/publish')), false);

      // H) PUT /:id preserves flowName when flowId is unchanged, clears it when flowId changes, and invalidates caches
      activeDoc = makeMockConfig({
        reportFlowConfig: {
          enabled: true,
          flowId: '555666777',
          flowName: 'FSM & Saafai v2',
          flowMode: 'published',
          singleScreen: true,
          privateKey: existingPrivateKey,
          publicKey: existingPublicKey,
        },
      });
      const beforeKeyCalls = invalidateKeyCalls;
      const putSameRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportFlowConfig: {
            enabled: true,
            flowId: '555666777',
            flowMode: 'published',
            singleScreen: true,
          },
        }),
      });
      assert.equal(putSameRes.status, 200);
      assert.equal(activeDoc.reportFlowConfig.flowName, 'FSM & Saafai v2');
      assert.equal(invalidateKeyCalls > beforeKeyCalls, true);
      assert.equal(invalidateCompanyCalls >= 1, true);

      const putChangedRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportFlowConfig: {
            enabled: true,
            flowId: '999999999',
            flowMode: 'draft',
            singleScreen: true,
          },
        }),
      });
      assert.equal(putChangedRes.status, 200);
      assert.equal(activeDoc.reportFlowConfig.flowName, undefined);

      // I) Mutual exclusivity: only one Meta Flow (report OR grievance) can be active at a time
      const putGrievanceRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grievanceFlowConfig: {
            enabled: true,
            flowId: '777888999',
            flowName: 'PugArch Grievance v3',
            flowMode: 'published',
            singleScreen: true,
          },
        }),
      });
      assert.equal(putGrievanceRes.status, 200);
      assert.equal(activeDoc.grievanceFlowConfig.enabled, true);
      assert.equal(activeDoc.grievanceFlowConfig.flowId, '777888999');
      assert.equal(activeDoc.reportFlowConfig.enabled, false);
      assert.equal(activeDoc.reportFlowConfig.flowId, '');
      assert.equal(activeDoc.reportFlowConfig.privateKey, existingPrivateKey);

      const putBothRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportFlowConfig: { enabled: true, flowId: '111222333', flowMode: 'published' },
          grievanceFlowConfig: { enabled: true, flowId: '777888999', flowMode: 'published' },
        }),
      });
      assert.equal(putBothRes.status, 400);

      const putReportAgainRes = await httpRequest(`${baseUrl}/69c239c49eb60be8ef398211`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportFlowConfig: {
            enabled: true,
            flowId: '111222333',
            flowName: 'FSM & Saafai v2.1',
            flowMode: 'published',
            singleScreen: true,
          },
        }),
      });
      assert.equal(putReportAgainRes.status, 200);
      assert.equal(activeDoc.reportFlowConfig.enabled, true);
      assert.equal(activeDoc.grievanceFlowConfig.enabled, false);
      assert.equal(activeDoc.grievanceFlowConfig.flowId, '');
    });
  } finally {
    CompanyWhatsAppConfig.findById = origFindById;
    (axios as any).get = origAxiosGet;
    (axios as any).post = origAxiosPost;
    FlowCacheModule.FlowCacheService.invalidateCompanyCache = origInvalidateCompanyCache;
    whatsappRoutesModule.invalidateTenantL1Cache = origInvalidateTenantL1;
    whatsappFlowServiceModule.invalidateFlowKeyCache = origInvalidateFlowKey;
    if (origPublicBase === undefined) delete process.env.PUBLIC_API_BASE_URL;
    else process.env.PUBLIC_API_BASE_URL = origPublicBase;
    if (origApiBase === undefined) delete process.env.API_BASE_URL;
    else process.env.API_BASE_URL = origApiBase;
  }
});

test('POST /api/integrations/:key/filter-options and PUT /api/integrations/fsm', async () => {
  const origLookupFilterOptions = externalReportServiceModule.lookupExternalFilterOptions;
  const origFindOneAndUpdate = PlatformIntegrationConfig.findOneAndUpdate;
  const origGetEffective = PlatformIntegrationConfigModule.getEffectiveIntegrationConfig;

  try {
    let capturedArgs: any[] = [];
    externalReportServiceModule.lookupExternalFilterOptions = async (...args: any[]) => {
      capturedArgs = args;
      const opts = args[5];
      assert.equal(opts?.throwOnError, true, 'Route must pass throwOnError: true');
      if (args[2] === 'err_company') {
        const err: any = new Error('Invalid API key');
        err.response = { status: 401, data: { message: 'Unauthorized integration key' } };
        throw err;
      }
      return [{ id: '10', title: 'Site Alpha' }];
    };

    let upsertArgs: any = null;
    PlatformIntegrationConfig.findOneAndUpdate = async (filter: any, update: any) => {
      upsertArgs = { filter, update };
      return {};
    };
    PlatformIntegrationConfigModule.getEffectiveIntegrationConfig = async (key: string) => ({
      key,
      name: key === 'fsm' ? 'FSM' : 'Saafai',
      enabled: true,
      baseUrl: 'https://dev.pugarch.in',
      authHeader: 'x-api-key',
      timeoutMs: 5000,
      apiKey: 'test-key',
      source: 'database',
    });

    await withServer('/api/integrations', integrationConfigRouter, async (baseUrl) => {
      // 1. Unsupported key -> 400
      const badKeyRes = await httpRequest(`${baseUrl}/unknown/filter-options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9503670561', companyId: '1', filterKey: 'site_id' }),
      });
      assert.equal(badKeyRes.status, 400);

      // 2. Missing required fields -> 400
      const missingRes = await httpRequest(`${baseUrl}/fsm/filter-options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9503670561', companyId: '1' }),
      });
      assert.equal(missingRes.status, 400);

      // 3. Valid FSM cascading filter-options lookup
      const okRes = await httpRequest(`${baseUrl}/fsm/filter-options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: '9503670561',
          companyId: '1',
          filterKey: 'site_id',
          filters: { client_id: '7' },
        }),
      });
      assert.equal(okRes.status, 200);
      const okJson: any = await okRes.json();
      assert.equal(okJson.success, true);
      assert.deepEqual(okJson.data, [{ id: '10', title: 'Site Alpha' }]);
      assert.equal(capturedArgs[0], 'fsm');
      assert.equal(capturedArgs[1], '9503670561');
      assert.equal(capturedArgs[2], '1');
      assert.equal(capturedArgs[3], 'site_id');
      assert.deepEqual(capturedArgs[4], { client_id: '7' });

      // 4. Upstream error is surfaced (not swallowed as [])
      const errRes = await httpRequest(`${baseUrl}/fsm/filter-options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: '9503670561',
          companyId: 'err_company',
          filterKey: 'site_id',
        }),
      });
      assert.equal(errRes.status, 401);
      const errJson: any = await errRes.json();
      assert.equal(errJson.success, false);
      assert.equal(errJson.message, 'Unauthorized integration key');

      // 5. PUT /fsm sets default display name 'FSM' on insert
      const putRes = await httpRequest(`${baseUrl}/fsm`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, baseUrl: 'https://dev.pugarch.in' }),
      });
      assert.equal(putRes.status, 200);
      assert.equal(upsertArgs?.update?.$setOnInsert?.name, 'FSM');
    });
  } finally {
    externalReportServiceModule.lookupExternalFilterOptions = origLookupFilterOptions;
    PlatformIntegrationConfig.findOneAndUpdate = origFindOneAndUpdate;
    PlatformIntegrationConfigModule.getEffectiveIntegrationConfig = origGetEffective;
  }
});
