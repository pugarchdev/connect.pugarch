import axios from 'axios';
import crypto from 'node:crypto';
import { Module } from '../config/constants';
import { logger } from '../config/logger';
import Company from '../models/Company';
import CompanyVoiceConfig, {
  buildDefaultVoiceTriggers,
  getCurrentMonthKey,
  renderVoiceScriptTemplate,
  type IVoiceTriggerConfig,
  type VoiceTriggerKey,
} from '../models/CompanyVoiceConfig';
import { getEffectivePlatformVoiceConfig } from '../models/PlatformVoiceConfig';
import { normalizePhoneNumber } from '../utils/phoneUtils';

export interface GrievanceVoiceCallParams {
  grievance: any;
  admin: any;
  departmentName?: string;
  subDepartmentName?: string;
  language?: string;
}

export interface CitizenGrievanceVoiceCallParams {
  grievance: any;
  departmentName?: string;
  subDepartmentName?: string;
  language?: string;
}

export interface VoiceHubCallbackBody {
  event?: 'call.dtmf' | 'call.missed' | string;
  callId?: string;
  referenceId?: string;
  portalId?: string;
  portalName?: string | null;
  phone?: string;
  digitPressed?: string | null;
  actionType?: string | null;
  actionLabel?: string | null;
  actionKey?: string | null;
  actionPayload?: Record<string, unknown> | null;
  variables?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  status?: string;
  hangupCause?: string | null;
  plivoCallUuid?: string | null;
  timestamp?: string;
}

interface TenantVoiceResolution {
  allowed: boolean;
  reason?: string;
  companyName: string;
  voice?: string;
  ttsLanguage: string;
  rawLang: string;
  message: string;
  dtmfActions: Array<{
    digit: string;
    label: string;
    actionType: string;
    actionKey: string;
    spokenReply: string;
    fireWebhook: boolean;
  }>;
  configId?: string;
}

interface DispatchVoiceHubCallInput {
  companyId?: string;
  triggerKey: VoiceTriggerKey;
  rawPhone?: string | null;
  requestedLanguage?: string;
  fallbackMessage: string;
  referenceId: string;
  idempotencyKey: string;
  variables: Record<string, string | number | boolean>;
  metadata: Record<string, unknown>;
  logContext: string;
}

export function toE164IndianPhone(rawPhone?: string | null): string | null {
  if (!rawPhone) return null;
  const normalized = normalizePhoneNumber(String(rawPhone));
  const e164 = normalized.startsWith('+') ? normalized : `+${normalized}`;
  if (!/^\+91[6-9]\d{9}$/.test(e164)) {
    return null;
  }
  return e164;
}

export async function verifyVoiceHubSignature(
  rawBody: Buffer | string | undefined,
  signatureHeader: string | undefined
): Promise<boolean> {
  const platformConfig = await getEffectivePlatformVoiceConfig();
  const secret = platformConfig.callbackSecret;
  if (!secret) {
    return process.env.NODE_ENV !== 'production';
  }
  if (!rawBody || !signatureHeader) {
    return false;
  }
  const expected = `sha256=${crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex')}`;

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

async function resolveTenantVoiceCall(params: {
  companyId?: string;
  triggerKey: VoiceTriggerKey;
  requestedLanguage?: string;
  fallbackMessage: string;
  variables: Record<string, string | number | boolean>;
}): Promise<TenantVoiceResolution> {
  const rawRequestedLang = String(params.requestedLanguage || '').toLowerCase();
  const baseLang = rawRequestedLang === 'hi' ? 'hi' : 'en';

  if (!params.companyId) {
    return {
      allowed: false,
      reason: 'Missing companyId for tenant voice resolution',
      companyName: 'Portal',
      ttsLanguage: baseLang === 'hi' ? 'hi-IN' : 'en-IN',
      rawLang: baseLang,
      message: params.fallbackMessage,
      dtmfActions: [],
    };
  }

  const [company, voiceConfig] = await Promise.all([
    Company.findById(params.companyId).select('name enabledModules isActive isSuspended').lean(),
    CompanyVoiceConfig.findOne({ companyId: params.companyId }).lean(),
  ]);

  if (!company || !company.isActive || company.isSuspended) {
    return {
      allowed: false,
      reason: 'Company inactive or suspended',
      companyName: company?.name || 'Portal',
      ttsLanguage: baseLang === 'hi' ? 'hi-IN' : 'en-IN',
      rawLang: baseLang,
      message: params.fallbackMessage,
      dtmfActions: [],
    };
  }

  const hasVoiceModule = Array.isArray(company.enabledModules)
    ? company.enabledModules.includes(Module.VOICE_CALL)
    : false;

  if (!hasVoiceModule) {
    return {
      allowed: false,
      reason: `VOICE_CALL module not enabled for ${company.name}`,
      companyName: company.name,
      ttsLanguage: baseLang === 'hi' ? 'hi-IN' : 'en-IN',
      rawLang: baseLang,
      message: params.fallbackMessage,
      dtmfActions: [],
    };
  }

  if (!voiceConfig || !voiceConfig.enabled) {
    return {
      allowed: false,
      reason: `Voice AI disabled in settings for ${company.name}`,
      companyName: company.name,
      ttsLanguage: baseLang === 'hi' ? 'hi-IN' : 'en-IN',
      rawLang: baseLang,
      message: params.fallbackMessage,
      dtmfActions: [],
    };
  }

  const monthKey = getCurrentMonthKey();
  const usedThisMonth =
    voiceConfig.monthlyUsage?.monthKey === monthKey ? voiceConfig.monthlyUsage.count || 0 : 0;
  if (voiceConfig.monthlyCallLimit > 0 && usedThisMonth >= voiceConfig.monthlyCallLimit) {
    return {
      allowed: false,
      reason: `Monthly voice call limit (${voiceConfig.monthlyCallLimit}) reached for ${company.name}`,
      companyName: company.name,
      ttsLanguage: baseLang === 'hi' ? 'hi-IN' : 'en-IN',
      rawLang: baseLang,
      message: params.fallbackMessage,
      dtmfActions: [],
    };
  }

  const defaults = buildDefaultVoiceTriggers();
  const triggerConfig: IVoiceTriggerConfig =
    voiceConfig.triggers?.[params.triggerKey] || defaults[params.triggerKey];

  if (!triggerConfig.enabled) {
    return {
      allowed: false,
      reason: `Trigger ${params.triggerKey} disabled for ${company.name}`,
      companyName: company.name,
      ttsLanguage: baseLang === 'hi' ? 'hi-IN' : 'en-IN',
      rawLang: baseLang,
      message: params.fallbackMessage,
      dtmfActions: [],
    };
  }

  const effectiveLang =
    rawRequestedLang === 'hi' || (!rawRequestedLang && voiceConfig.defaultLanguage === 'hi-IN')
      ? 'hi'
      : 'en';
  const ttsLanguage =
    effectiveLang === 'hi' ? 'hi-IN' : voiceConfig.defaultLanguage || 'en-IN';

  const template =
    effectiveLang === 'hi' && triggerConfig.scripts?.hi?.trim()
      ? triggerConfig.scripts.hi
      : triggerConfig.scripts?.en || params.fallbackMessage;

  const renderedMessage = renderVoiceScriptTemplate(template, {
    ...params.variables,
    companyName: company.name,
  });

  const dtmfActions = (triggerConfig.keypadActions || []).map((rule) => ({
    digit: rule.digit,
    label: rule.label,
    actionType: rule.actionType,
    actionKey: rule.actionKey || '',
    spokenReply:
      renderVoiceScriptTemplate(
        effectiveLang === 'hi' && rule.spokenReply?.hi?.trim()
          ? rule.spokenReply.hi
          : rule.spokenReply?.en || 'Thank you. Your response has been recorded.',
        { ...params.variables, companyName: company.name }
      ) || 'Thank you. Your response has been recorded.',
    fireWebhook: rule.actionType === 'REPEAT' ? false : rule.fireWebhook !== false,
  }));

  const explicitEnvVoice = process.env.VOICE_HUB_VOICE?.trim();
  const resolvedVoice = explicitEnvVoice || voiceConfig.voice || undefined;

  return {
    allowed: true,
    companyName: company.name,
    voice: resolvedVoice,
    ttsLanguage,
    rawLang: effectiveLang,
    message: renderedMessage || params.fallbackMessage,
    dtmfActions,
    configId: String(voiceConfig._id),
  };
}

async function incrementCompanyMonthlyUsage(configId: string): Promise<void> {
  const monthKey = getCurrentMonthKey();
  const existing = await CompanyVoiceConfig.findById(configId).select('monthlyUsage').lean();
  if (existing?.monthlyUsage?.monthKey === monthKey) {
    await CompanyVoiceConfig.updateOne(
      { _id: configId },
      { $inc: { 'monthlyUsage.count': 1 } }
    );
  } else {
    await CompanyVoiceConfig.updateOne(
      { _id: configId },
      { $set: { monthlyUsage: { monthKey, count: 1 } } }
    );
  }
}

/**
 * Shared multi-tenant Voice Hub outbound call dispatcher used by citizen and officer flows.
 */
async function dispatchVoiceHubCall(
  input: DispatchVoiceHubCallInput
): Promise<{ ok: boolean; skipped?: boolean; callId?: string; reason?: string }> {
  const platformConfig = await getEffectivePlatformVoiceConfig();
  if (!platformConfig.enabled) {
    return { ok: false, skipped: true, reason: 'Voice Hub is not enabled' };
  }

  const baseUrl = platformConfig.baseUrl;
  const apiKey = platformConfig.apiKey;
  const callbackUrl = platformConfig.callbackUrl;
  const usePortalScript = process.env.VOICE_HUB_USE_PORTAL_SCRIPT === 'true';

  if (!baseUrl || !apiKey) {
    logger.warn('[VoiceHub] Missing Voice Hub Base URL or API Key; skipping voice call.');
    return { ok: false, skipped: true, reason: 'Voice Hub credentials missing' };
  }

  const e164Phone = toE164IndianPhone(input.rawPhone);
  if (!e164Phone) {
    logger.warn(`[VoiceHub] Invalid phone for ${input.logContext}: ${input.rawPhone ?? 'n/a'}`);
    return { ok: false, skipped: true, reason: 'Invalid E.164 phone' };
  }

  const tenant = await resolveTenantVoiceCall({
    companyId: input.companyId,
    triggerKey: input.triggerKey,
    requestedLanguage: input.requestedLanguage,
    fallbackMessage: input.fallbackMessage,
    variables: input.variables,
  });

  if (!tenant.allowed) {
    logger.info(`[VoiceHub] Skipped (${input.logContext}): ${tenant.reason}`);
    return { ok: false, skipped: true, reason: tenant.reason };
  }

  const timeoutMs = platformConfig.timeoutMs;

  try {
    const response = await axios.post(
      `${baseUrl}/api/v1/calls`,
      {
        phone: e164Phone,
        ...(!usePortalScript
          ? { message: tenant.message, language: tenant.ttsLanguage }
          : {}),
        ...(tenant.voice ? { voice: tenant.voice } : {}),
        ...(tenant.dtmfActions.length > 0 ? { dtmf_actions: tenant.dtmfActions } : {}),
        reference_id: input.referenceId,
        ...(callbackUrl ? { callback_url: callbackUrl } : {}),
        idempotency_key: input.idempotencyKey,
        variables: {
          ...input.variables,
          companyName: tenant.companyName,
        },
        metadata: {
          ...input.metadata,
          companyName: tenant.companyName,
          triggerKey: input.triggerKey,
          language: tenant.rawLang,
        },
      },
      {
        timeout: Number.isFinite(timeoutMs) ? timeoutMs : 5000,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
      }
    );

    if (tenant.configId) {
      void incrementCompanyMonthlyUsage(tenant.configId).catch((err) =>
        logger.warn(`[VoiceHub] Failed updating monthly usage counter:`, err)
      );
    }

    logger.info(
      `[VoiceHub] Outbound call queued callId=${response.data?.id} company=${tenant.companyName} ${input.logContext} phone=${e164Phone}`
    );
    return { ok: true, callId: response.data?.id };
  } catch (error: any) {
    logger.error(
      `[VoiceHub] Failed to trigger voice call (${input.logContext}): ${
        error?.response?.data?.message || error?.message || error
      }`
    );
    return { ok: false, reason: error?.message || 'Voice Hub API error' };
  }
}

/**
 * Triggers the AI confirmation voice call to the citizen after grievance submission.
 */
export async function triggerCitizenGrievanceVoiceCall(
  params: CitizenGrievanceVoiceCallParams
): Promise<{ ok: boolean; skipped?: boolean; callId?: string; reason?: string }> {
  const grievance = params.grievance;
  const grievanceObjectId = String(grievance?._id || grievance?.id || '');
  const grievanceCode = String(grievance?.grievanceId || grievanceObjectId || 'New');
  const citizenName = grievance?.citizenName || 'Citizen';
  const departmentName = params.departmentName || grievance?.category || 'Department';
  const companyId = grievance?.companyId ? String(grievance.companyId) : undefined;
  const requestedLanguage = params.language || grievance?.language;

  const fallbackMessage =
    String(requestedLanguage || '').toLowerCase() === 'hi'
      ? `नमस्ते ${citizenName}। आपकी शिकायत सफलतापूर्वक दर्ज हो गई है। आपका शिकायत क्रमांक ${grievanceCode} है। व्हाट्सएप पर अपनी शिकायत की स्थिति जानने के लिए 1 दबाएं। यह संदेश दोबारा सुनने के लिए 9 दबाएं।`
      : `Hello ${citizenName}. Your grievance has been submitted successfully. Your grievance ID is ${grievanceCode}. To check the status of your grievance on WhatsApp, press 1. To listen to this message again, press 9.`;

  return dispatchVoiceHubCall({
    companyId,
    triggerKey: 'citizen_grievance_created',
    rawPhone: grievance?.citizenPhone || grievance?.citizenWhatsApp,
    requestedLanguage,
    fallbackMessage,
    referenceId: grievanceObjectId || grievanceCode,
    idempotencyKey: `sahaj:grv:citizen:${grievanceObjectId || grievanceCode}`,
    variables: {
      citizenName,
      grievanceCode,
      departmentName,
    },
    metadata: {
      recipientRole: 'CITIZEN',
      grievanceObjectId: grievanceObjectId || undefined,
      grievanceId: grievanceCode,
      companyId,
    },
    logContext: `role=CITIZEN grievance=${grievanceCode}`,
  });
}

/**
 * Triggers the AI alert voice call to the assigned department officer.
 */
export async function triggerGrievanceVoiceCall(
  params: GrievanceVoiceCallParams
): Promise<{ ok: boolean; skipped?: boolean; callId?: string; reason?: string }> {
  const grievance = params.grievance;
  const grievanceObjectId = String(grievance?._id || grievance?.id || '');
  const grievanceCode = String(grievance?.grievanceId || grievanceObjectId || 'New');
  const adminName =
    `${params.admin?.firstName || ''} ${params.admin?.lastName || ''}`.trim() || 'Officer';
  const departmentName = params.departmentName || grievance?.category || 'Department';
  const citizenName = grievance?.citizenName || 'a citizen';
  const companyId = grievance?.companyId ? String(grievance.companyId) : undefined;
  const requestedLanguage = params.language || grievance?.language;

  const fallbackMessage =
    String(requestedLanguage || '').toLowerCase() === 'hi'
      ? `नमस्ते ${adminName}। आपको ${departmentName} विभाग में ${citizenName} से एक नई शिकायत प्राप्त हुई है। शिकायत क्रमांक ${grievanceCode} है। व्हाट्सएप संदेश दोबारा प्राप्त करने के लिए 1 दबाएं। अनदेखा करने के लिए 2 दबाएं। दोबारा सुनने के लिए 9 दबाएं।`
      : `Hello ${adminName}. You have received a new ${departmentName} grievance from ${citizenName}. Grievance ID is ${grievanceCode}. Press 1 to receive the WhatsApp message again. Press 2 to ignore. Press 9 to listen again.`;

  const adminId = String(params.admin?._id || params.admin?.id || params.admin?.phone || 'officer');

  return dispatchVoiceHubCall({
    companyId,
    triggerKey: 'officer_grievance_alert',
    rawPhone: params.admin?.phone,
    requestedLanguage,
    fallbackMessage,
    referenceId: grievanceObjectId || grievanceCode,
    idempotencyKey: `sahaj:grv:${grievanceObjectId || grievanceCode}:${adminId}`,
    variables: {
      adminName,
      departmentName,
      citizenName,
      grievanceCode,
    },
    metadata: {
      recipientRole: 'OFFICER',
      grievanceObjectId: grievanceObjectId || undefined,
      grievanceId: grievanceCode,
      companyId,
      adminUserId: params.admin?._id ? String(params.admin._id) : undefined,
    },
    logContext: `role=OFFICER grievance=${grievanceCode}`,
  });
}
