import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import crypto from 'crypto';
import axios from 'axios';
import FormData from 'form-data';
import { connectDatabase, closeDatabase } from '../config/database';
import {
  disconnectRedis,
  ensureRedisConnected,
  getRedisClient,
  isRedisConnected,
} from '../config/redis';
import Company from '../models/Company';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import ChatbotFlow from '../models/ChatbotFlow';
import { getEffectiveIntegrationConfig } from '../models/PlatformIntegrationConfig';
import { lookupExternalUserContext } from '../services/externalReportService';
import { FlowCacheService } from '../services/flowCacheService';
import {
  clearExternalFlowL1Cache,
  ensurePugarchExternalReportFlow,
  PUGARCH_EXTERNAL_REPORT_FLOW_ID,
} from '../services/whatsappExternalReportFlow';
import { invalidateFlowKeyCache } from '../services/whatsappFlowService';
import { invalidateTenantL1Cache } from '../routes/whatsapp.routes';
import flowTemplateJson from '../templates/fsm_saafai_reports_v2_flow.json';

const TARGET_FLOW_NAME = 'FSM & Saafai v2';
const DEFAULT_FLOW_ENDPOINT_URI = 'https://sahaj.pugarch.in/webhook/flow';
const GRAPH_API_BASE = 'https://graph.facebook.com/v19.0';

interface CliArgs {
  endpointUri?: string;
  flowName?: string;
  forceNew: boolean;
  checkPhone: string;
}

interface MetaFlowRecord {
  id: string;
  name?: string;
  status?: string;
  categories?: string[];
  validation_errors?: unknown[];
  endpoint_uri?: string;
}

function parseArgs(argv: string[]): CliArgs {
  let endpointUri: string | undefined;
  let flowName: string | undefined;
  let forceNew = false;
  let checkPhone = '0000000000';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force-new') {
      forceNew = true;
    } else if (arg === '--endpoint-uri' && i + 1 < argv.length) {
      endpointUri = argv[++i];
    } else if (arg.startsWith('--endpoint-uri=')) {
      endpointUri = arg.slice('--endpoint-uri='.length);
    } else if (arg === '--flow-name' && i + 1 < argv.length) {
      flowName = argv[++i];
    } else if (arg.startsWith('--flow-name=')) {
      flowName = arg.slice('--flow-name='.length);
    } else if (arg === '--check-phone' && i + 1 < argv.length) {
      checkPhone = argv[++i];
    } else if (arg.startsWith('--check-phone=')) {
      checkPhone = arg.slice('--check-phone='.length);
    }
  }

  return {
    endpointUri: endpointUri?.trim() || undefined,
    flowName: flowName?.trim() || undefined,
    forceNew,
    checkPhone: checkPhone.trim() || '0000000000',
  };
}

function isValidHttpsFlowEndpoint(rawUri: string): boolean {
  const trimmed = String(rawUri || '').trim();
  if (!trimmed.toLowerCase().startsWith('https://')) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function resolveEnvFlowEndpointUri(): string {
  const rawBase = String(
    process.env.PUBLIC_API_BASE_URL || process.env.API_BASE_URL || ''
  ).trim();
  if (!rawBase) return '';
  const stripped = rawBase.replace(/\/api\/?$/i, '').replace(/\/+$/, '');
  const candidate = stripped.endsWith('/webhook/flow')
    ? stripped
    : `${stripped}/webhook/flow`;
  return isValidHttpsFlowEndpoint(candidate) ? candidate : '';
}

function normalizeEndpointUri(uri?: string): string {
  return String(uri || '').trim().replace(/\/+$/, '');
}

function formatSafeAxiosError(err: any): string {
  const status = err?.response?.status;
  const metaMsg = err?.response?.data?.error?.message;
  const metaCode = err?.response?.data?.error?.code;
  const metaSubcode = err?.response?.data?.error?.error_subcode;
  const fallbackMsg = err?.message || 'Unknown request error';
  if (status || metaMsg) {
    return [
      status ? `HTTP ${status}` : '',
      metaMsg || fallbackMsg,
      metaCode !== undefined ? `(code=${metaCode}` + (metaSubcode !== undefined ? `, subcode=${metaSubcode})` : ')') : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
  return fallbackMsg;
}

async function checkIntegrationConnectivity(phone: string) {
  const results: Array<{
    portalKey: 'saafai' | 'fsm';
    enabled: boolean;
    baseUrl: string;
    authHeader: string;
    hasApiKey: boolean;
    reachable: boolean;
    found?: boolean;
    error?: string;
  }> = [];

  for (const portalKey of ['saafai', 'fsm'] as const) {
    const cfg = await getEffectiveIntegrationConfig(portalKey);
    if (!cfg.enabled || !cfg.baseUrl || !cfg.apiKey) {
      results.push({
        portalKey,
        enabled: cfg.enabled,
        baseUrl: cfg.baseUrl,
        authHeader: cfg.authHeader,
        hasApiKey: Boolean(cfg.apiKey),
        reachable: false,
        error: 'Integration disabled or missing baseUrl/apiKey',
      });
      continue;
    }

    try {
      const ctx = await lookupExternalUserContext(portalKey, phone);
      results.push({
        portalKey,
        enabled: cfg.enabled,
        baseUrl: cfg.baseUrl,
        authHeader: cfg.authHeader,
        hasApiKey: true,
        reachable: true,
        found: ctx.found,
      });
    } catch (err: any) {
      results.push({
        portalKey,
        enabled: cfg.enabled,
        baseUrl: cfg.baseUrl,
        authHeader: cfg.authHeader,
        hasApiKey: true,
        reachable: false,
        error: formatSafeAxiosError(err),
      });
    }
  }

  return results;
}

export async function provisionFsmSaafaiV2Flow(argv: string[] = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);

  if (args.endpointUri && !isValidHttpsFlowEndpoint(args.endpointUri)) {
    throw new Error(
      `Invalid --endpoint-uri "${args.endpointUri}": must be a valid public https:// URL (non-HTTPS and localhost URLs are rejected)`
    );
  }

  await connectDatabase();
  const redisConnected = await ensureRedisConnected(3000);

  // 1. Find PugArch company and its CompanyWhatsAppConfig
  let company = await Company.findOne({ companyId: 'CMP000003' });
  if (!company) {
    company = await Company.findOne({
      $or: [{ name: /pugarch/i }, { companyId: /pugarch/i }],
    });
  }
  if (!company) {
    throw new Error('PugArch company (CMP000003 or matching "pugarch") not found in MongoDB');
  }

  const config =
    (await CompanyWhatsAppConfig.findOne({ companyId: company._id, isActive: true })) ||
    (await CompanyWhatsAppConfig.findOne({ companyId: company._id }));
  if (!config) {
    throw new Error(`CompanyWhatsAppConfig not found for company ${company.companyId} (${company._id})`);
  }

  const wabaId = String(config.wabaId || config.businessAccountId || '').trim();
  const phoneNumberId = String(config.phoneNumberId || '').trim();
  const accessToken = String(config.accessToken || '').trim();

  if (!wabaId || !phoneNumberId || !accessToken) {
    throw new Error(
      `CompanyWhatsAppConfig ${config._id} is missing required Meta fields (wabaId/businessAccountId, phoneNumberId, or accessToken)`
    );
  }

  // 2. Ensure RSA key pair exists on reportFlowConfig and is registered on Meta if missing
  let privateKey = String(config.reportFlowConfig?.privateKey || '');
  let publicKey = String(config.reportFlowConfig?.publicKey || '');
  let keyRegisteredAt = config.reportFlowConfig?.keyRegisteredAt;
  let keyWasNewlyRegistered = false;

  if (!privateKey || !publicKey) {
    const pair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
    keyRegisteredAt = new Date();

    try {
      await axios.post(
        `${GRAPH_API_BASE}/${phoneNumberId}/whatsapp_business_encryption`,
        { business_public_key: publicKey },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );
    } catch (err: any) {
      throw new Error(`Failed to register RSA public key with Meta: ${formatSafeAxiosError(err)}`);
    }

    config.reportFlowConfig = {
      enabled: Boolean(config.reportFlowConfig?.enabled),
      flowId: config.reportFlowConfig?.flowId || '',
      ...(config.reportFlowConfig?.flowName ? { flowName: config.reportFlowConfig.flowName } : {}),
      flowMode: config.reportFlowConfig?.flowMode === 'published' ? 'published' : 'draft',
      singleScreen: Boolean(config.reportFlowConfig?.singleScreen),
      privateKey,
      publicKey,
      keyRegisteredAt,
    };
    await config.save();
    keyWasNewlyRegistered = true;
  }

  // 3. List existing Meta flows on WABA
  let existingFlows: MetaFlowRecord[] = [];
  try {
    const listRes = await axios.get(`${GRAPH_API_BASE}/${wabaId}/flows`, {
      params: { fields: 'id,name,status,categories,validation_errors,endpoint_uri' },
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15000,
    });
    existingFlows = Array.isArray(listRes.data?.data) ? listRes.data.data : [];
  } catch (err: any) {
    throw new Error(`Failed to list Meta flows on WABA ${wabaId}: ${formatSafeAxiosError(err)}`);
  }

  const baseFlowName = args.flowName || TARGET_FLOW_NAME;
  const matchedFlow = args.forceNew
    ? undefined
    : existingFlows.find((f) => String(f.name || '').trim() === baseFlowName);

  const existingNameSet = new Set(existingFlows.map((f) => String(f.name || '').trim().toLowerCase()));
  let resolvedFlowName = baseFlowName;
  if (args.forceNew && existingNameSet.has(resolvedFlowName.toLowerCase())) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    resolvedFlowName = `${baseFlowName} (${stamp})`;
  }

  const existingHttpsEndpoint =
    (matchedFlow?.endpoint_uri && isValidHttpsFlowEndpoint(matchedFlow.endpoint_uri)
      ? matchedFlow.endpoint_uri.trim()
      : '') ||
    existingFlows
      .find((f) => f.endpoint_uri && isValidHttpsFlowEndpoint(f.endpoint_uri))
      ?.endpoint_uri?.trim() ||
    '';

  const resolvedEndpointUri =
    args.endpointUri ||
    resolveEnvFlowEndpointUri() ||
    existingHttpsEndpoint ||
    DEFAULT_FLOW_ENDPOINT_URI;

  if (!isValidHttpsFlowEndpoint(resolvedEndpointUri)) {
    throw new Error(`Resolved endpointUri "${resolvedEndpointUri}" failed HTTPS-only validation`);
  }

  const uploadAndValidateAssets = async (flowIdToUpload: string): Promise<void> => {
    const formData = new FormData();
    formData.append('name', 'flow.json');
    formData.append('asset_type', 'FLOW_JSON');
    formData.append('file', Buffer.from(JSON.stringify(flowTemplateJson), 'utf8'), {
      filename: 'flow.json',
      contentType: 'application/json',
    });

    let assetsRes: any;
    try {
      assetsRes = await axios.post(`${GRAPH_API_BASE}/${flowIdToUpload}/assets`, formData, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...formData.getHeaders(),
        },
        timeout: 20000,
      });
    } catch (err: any) {
      throw new Error(
        `Failed to upload FLOW_JSON to flow ${flowIdToUpload}: ${formatSafeAxiosError(err)}`
      );
    }

    const validationErrors = assetsRes.data?.validation_errors;
    if (Array.isArray(validationErrors) && validationErrors.length > 0) {
      throw new Error(
        `Meta Flow JSON validation failed for flow ${flowIdToUpload}: ${JSON.stringify(validationErrors)}`
      );
    }
  };

  let targetFlowId = '';
  let actionTaken: 'reused_published' | 'updated_draft_and_published' | 'created_and_published' =
    'created_and_published';

  if (matchedFlow && String(matchedFlow.status || '').toUpperCase() === 'PUBLISHED') {
    if (
      matchedFlow.endpoint_uri &&
      normalizeEndpointUri(matchedFlow.endpoint_uri) !== normalizeEndpointUri(resolvedEndpointUri)
    ) {
      throw new Error(
        `Existing PUBLISHED flow "${TARGET_FLOW_NAME}" (${matchedFlow.id}) has endpoint_uri "${matchedFlow.endpoint_uri}", which differs from resolved "${resolvedEndpointUri}". Pass --force-new to create a new flow.`
      );
    }
    targetFlowId = String(matchedFlow.id);
    actionTaken = 'reused_published';
  } else if (matchedFlow) {
    targetFlowId = String(matchedFlow.id);
    try {
      await axios.post(
        `${GRAPH_API_BASE}/${targetFlowId}`,
        { endpoint_uri: resolvedEndpointUri },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );
    } catch (err: any) {
      throw new Error(
        `Failed to update endpoint_uri on DRAFT flow ${targetFlowId}: ${formatSafeAxiosError(err)}`
      );
    }

    await uploadAndValidateAssets(targetFlowId);

    try {
      await axios.post(
        `${GRAPH_API_BASE}/${targetFlowId}/publish`,
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );
    } catch (err: any) {
      throw new Error(`Failed to publish DRAFT flow ${targetFlowId}: ${formatSafeAxiosError(err)}`);
    }
    actionTaken = 'updated_draft_and_published';
  } else {
    let createRes: any;
    try {
      createRes = await axios.post(
        `${GRAPH_API_BASE}/${wabaId}/flows`,
        {
          name: resolvedFlowName,
          categories: ['OTHER'],
          endpoint_uri: resolvedEndpointUri,
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );
    } catch (err: any) {
      throw new Error(`Failed to create Meta Flow "${TARGET_FLOW_NAME}": ${formatSafeAxiosError(err)}`);
    }

    targetFlowId = String(createRes.data?.id || '').trim();
    if (!targetFlowId) {
      throw new Error('Meta Graph API did not return a flow id on create');
    }

    await uploadAndValidateAssets(targetFlowId);

    try {
      await axios.post(
        `${GRAPH_API_BASE}/${targetFlowId}/publish`,
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );
    } catch (err: any) {
      throw new Error(`Failed to publish new flow ${targetFlowId}: ${formatSafeAxiosError(err)}`);
    }
    actionTaken = 'created_and_published';
  }

  // Verify live Meta flow state via GET
  let verifiedMetaFlow: MetaFlowRecord | undefined;
  try {
    const verifyRes = await axios.get(`${GRAPH_API_BASE}/${wabaId}/flows`, {
      params: { fields: 'id,name,status,categories,validation_errors,endpoint_uri' },
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15000,
    });
    const flowsAfter: MetaFlowRecord[] = Array.isArray(verifyRes.data?.data)
      ? verifyRes.data.data
      : [];
    verifiedMetaFlow = flowsAfter.find((f) => String(f.id) === targetFlowId);
  } catch (err: any) {
    throw new Error(
      `Failed to verify Meta Flow ${targetFlowId} after provisioning: ${formatSafeAxiosError(err)}`
    );
  }

  // 4. Update CompanyWhatsAppConfig.reportFlowConfig
  config.reportFlowConfig = {
    enabled: true,
    flowId: targetFlowId,
    flowName: resolvedFlowName,
    flowMode: 'published',
    singleScreen: true,
    privateKey,
    publicKey,
    keyRegisteredAt,
  };
  await config.save();

  // 5. Clear Redis tenant key & L1 caches
  let redisCleared = false;
  const redis = getRedisClient();
  const tenantRedisKey = `wa_tenant:${phoneNumberId}`;
  if (redis && isRedisConnected()) {
    await redis.del(tenantRedisKey);
    redisCleared = true;
  }
  invalidateTenantL1Cache(phoneNumberId);
  invalidateFlowKeyCache();

  // 6. Repair ChatbotFlow pugarch_saafai_fsm_reports triggers & invalidate FlowCacheService
  clearExternalFlowL1Cache();
  await ensurePugarchExternalReportFlow(company);
  await FlowCacheService.invalidateCompanyCache(String(company._id));

  // Re-read MongoDB state for sanitized verification output
  const verifiedConfig = await CompanyWhatsAppConfig.findById(config._id)
    .select('-accessToken -verifyToken -webhookSecret -appSecret -reportFlowConfig.privateKey -reportFlowConfig.publicKey')
    .lean();
  const verifiedChatbotFlow = await ChatbotFlow.findOne({
    companyId: company._id,
    flowId: PUGARCH_EXTERNAL_REPORT_FLOW_ID,
  })
    .select('flowId flowName isActive triggers')
    .lean();

  const integrationChecks = await checkIntegrationConnectivity(args.checkPhone);

  const summary = {
    company: {
      _id: String(company._id),
      companyId: company.companyId,
      name: company.name,
    },
    whatsappConfig: {
      _id: String(config._id),
      phoneNumberId,
      wabaId,
      keyWasNewlyRegistered,
      reportFlowConfig: {
        enabled: Boolean(verifiedConfig?.reportFlowConfig?.enabled),
        flowId: verifiedConfig?.reportFlowConfig?.flowId || '',
        flowName: verifiedConfig?.reportFlowConfig?.flowName || '',
        flowMode: verifiedConfig?.reportFlowConfig?.flowMode || '',
        singleScreen: Boolean(verifiedConfig?.reportFlowConfig?.singleScreen),
        hasPrivateKey: Boolean(privateKey),
        hasPublicKey: Boolean(publicKey),
        keyRegisteredAt: verifiedConfig?.reportFlowConfig?.keyRegisteredAt || null,
      },
    },
    metaFlow: {
      actionTaken,
      id: verifiedMetaFlow?.id || targetFlowId,
      name: verifiedMetaFlow?.name || TARGET_FLOW_NAME,
      status: verifiedMetaFlow?.status || 'UNKNOWN',
      categories: verifiedMetaFlow?.categories || [],
      endpoint_uri: verifiedMetaFlow?.endpoint_uri || resolvedEndpointUri,
      validation_errors: verifiedMetaFlow?.validation_errors || [],
      totalWabaFlows: existingFlows.length,
    },
    chatbotFlow: verifiedChatbotFlow
      ? {
          _id: String(verifiedChatbotFlow._id),
          flowId: verifiedChatbotFlow.flowId,
          flowName: verifiedChatbotFlow.flowName,
          isActive: Boolean(verifiedChatbotFlow.isActive),
          triggers: (verifiedChatbotFlow.triggers || []).map((t: any) => ({
            triggerType: t.triggerType,
            triggerValue: t.triggerValue,
            startStepId: t.startStepId,
          })),
        }
      : null,
    cacheInvalidation: {
      redisConnected,
      redisTenantKeyCleared: redisCleared ? tenantRedisKey : null,
      flowCacheInvalidated: true,
    },
    integrations: integrationChecks,
  };

  console.log('✅ Provisioning & Verification Summary (Sanitized):');
  console.log(JSON.stringify(summary, null, 2));
}

async function main() {
  let exitCode = 0;
  try {
    await provisionFsmSaafaiV2Flow();
  } catch (err: any) {
    exitCode = 1;
    console.error('❌ Provisioning failed:', err?.message || err);
  } finally {
    await disconnectRedis().catch(() => {});
    await closeDatabase().catch(() => {});
    process.exit(exitCode);
  }
}

if (require.main === module) {
  void main();
}
