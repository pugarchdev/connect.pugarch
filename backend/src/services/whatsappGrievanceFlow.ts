import crypto from 'crypto';
import axios from 'axios';
import Department from '../models/Department';
import Grievance from '../models/Grievance';
import { logger } from '../config/logger';
import { UserSession, updateSession } from './sessionService';
import { sendWhatsAppButtons, sendWhatsAppFlow, sendWhatsAppMessage } from './whatsappService';
import { buildInitialGrievanceFlowScreen } from './whatsappFlowService';
import { ActionService } from './actionService';
import { uploadBufferToGCS } from './gcsService';

function cleanField(val: unknown): string {
  const s = String(val ?? '').trim();
  if (!s || s === 'undefined' || s === 'null' || s.startsWith('${')) return '';
  return s;
}

function isTruthyFlag(val: unknown, defaultVal = false): boolean {
  if (val === undefined || val === null || val === '') return defaultVal;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return defaultVal;
}

async function decryptAndUploadFlowPhoto(
  item: any,
  companyId: string
): Promise<{ url: string; type: 'image'; filename?: string; mimeType?: string } | null> {
  try {
    if (!item || typeof item !== 'object') return null;
    const cdnUrl = String(item.cdn_url || '').trim();
    const meta = item.encryption_metadata;
    if (!cdnUrl || !meta?.encryption_key || !meta?.iv) return null;

    const res = await axios.get<ArrayBuffer>(cdnUrl, {
      responseType: 'arraybuffer',
      timeout: 20000,
    });
    const encryptedWithHmac = Buffer.from(res.data);
    // Meta CDN media format: ciphertext || 10-byte HMAC-SHA256 tag
    const ciphertext =
      encryptedWithHmac.length > 10
        ? encryptedWithHmac.subarray(0, encryptedWithHmac.length - 10)
        : encryptedWithHmac;

    const aesKey = Buffer.from(String(meta.encryption_key), 'base64');
    const iv = Buffer.from(String(meta.iv), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

    const mimeType = String(item.mime_type || 'image/jpeg');
    const fileName = String(item.file_name || `grievance_${Date.now()}.jpg`);
    const uploadedUrl = await uploadBufferToGCS(
      decrypted,
      fileName,
      mimeType,
      `companies/${companyId}/grievance-flow`
    );
    if (!uploadedUrl) return null;

    return {
      url: uploadedUrl,
      type: 'image',
      filename: fileName,
      mimeType,
    };
  } catch (err: any) {
    logger.warn('⚠️ Failed to decrypt/upload Flow PhotoPicker media:', err?.message || err);
    return null;
  }
}

/**
 * Sends the trilingual Language Selection prompt before launching the Grievance Meta Flow.
 */
export async function sendGrievanceLanguagePrompt(
  company: any,
  from: string,
  session: UserSession
): Promise<boolean> {
  const gCfg = company?.whatsappConfig?.grievanceFlowConfig;
  if (!gCfg?.enabled || !gCfg?.flowId) {
    return false;
  }

  const companyName = String(company?.name || 'PugArch Connect').trim();
  const promptText =
    `🇮🇳 Welcome to ${companyName}\n` +
    `आपका स्वागत है | ଆପଣଙ୍କୁ ସ୍ୱାଗତ\n\n` +
    `You can register your grievances easily through this platform.\n\n` +
    `👇 Please select your preferred language:\n\n` +
    `_Type STOP to unsubscribe._`;

  await sendWhatsAppButtons(
    company,
    from,
    promptText,
    [
      { id: 'ext_grv_lang_or', title: '🇮🇳 ଓଡ଼ିଆ' },
      { id: 'ext_grv_lang_hi', title: '🇮🇳 हिंदी' },
      { id: 'ext_grv_lang_en', title: '🇮🇳 English' },
    ],
    { includeComplianceFooter: false, skipComplianceLookup: true }
  );

  session.data = {
    ...(session.data || {}),
    pendingGrievanceLangSelect: true,
  };
  await updateSession(session);
  return true;
}

/**
 * Launches the single-screen Meta Grievance WhatsApp Flow for a company if configured.
 * Returns true if launched, false if not configured/enabled.
 */
export async function launchGrievanceMetaFlow(
  company: any,
  from: string,
  session: UserSession
): Promise<boolean> {
  const gCfg = company?.whatsappConfig?.grievanceFlowConfig;
  if (!gCfg?.enabled || !gCfg?.flowId) {
    return false;
  }

  const rawLang = String(session.language || 'en').toLowerCase();
  const lang: 'en' | 'hi' | 'or' =
    rawLang === 'hi' || rawLang === 'or' ? rawLang : 'en';

  const launchCopy = {
    en: {
      header: 'Submit Grievance',
      body: '📝 Tap below to submit your grievance in one form (includes details, location, photo evidence & consent).',
      cta: 'Submit Grievance',
    },
    hi: {
      header: 'शिकायत दर्ज करें',
      body: '📝 एक ही फॉर्म में अपनी शिकायत दर्ज करने के लिए नीचे टैप करें (विवरण, स्थान, फोटो और सहमति सहित)।',
      cta: 'शिकायत दर्ज करें',
    },
    or: {
      header: 'ଅଭିଯୋଗ ଦାଖଲ',
      body: '📝 ଗୋଟିଏ ଫର୍ମରେ ଆପଣଙ୍କ ଅଭିଯୋଗ ଦାଖଲ କରିବାକୁ ତଳେ ଟ୍ୟାପ୍ କରନ୍ତୁ (ବିବରଣୀ, ସ୍ଥାନ, ଫଟୋ ଏବଂ ସମ୍ମତି ସହିତ)।',
      cta: 'ଅଭିଯୋଗ ଦାଖଲ',
    },
  }[lang];

  try {
    const initialScreen = await buildInitialGrievanceFlowScreen(company, from, lang);
    await sendWhatsAppFlow(
      company,
      from,
      {
        headerText: launchCopy.header,
        bodyText: launchCopy.body,
        flowId: gCfg.flowId,
        flowCta: launchCopy.cta,
        flowToken: `grievance:${String(company._id)}:${lang}:${from}`,
        mode: gCfg.flowMode === 'published' ? 'published' : 'draft',
        singleScreen: true,
        initialScreen,
      },
      { includeComplianceFooter: false, skipComplianceLookup: true }
    );

    session.data = {
      ...(session.data || {}),
      pendingGrievanceFlow: true,
    };
    await updateSession(session);
    return true;
  } catch (err: any) {
    logger.error('⚠️ Failed to launch Grievance Meta Flow:', err?.message || err);
    return false;
  }
}

/**
 * Processes the `nfm_reply` submission from the single-screen Grievance Meta Flow.
 */
export async function handleGrievanceFlowSubmission(
  company: any,
  from: string,
  session: UserSession,
  payload: Record<string, unknown>
): Promise<boolean> {
  const citizenName = cleanField(payload.citizen_name) || 'Citizen';
  const rawDeptId = cleanField(payload.department_id);
  const rawSubDeptId = cleanField(payload.sub_department_id);
  const locationAddress = cleanField(payload.location_address);
  const description = cleanField(payload.description);
  const dataConsent = isTruthyFlag(payload.data_consent, true);
  const notificationConsent = isTruthyFlag(payload.notification_consent, true);
  const wantsWhatsAppMediaLocation = isTruthyFlag(payload.send_whatsapp_media_location, false);

  if (!dataConsent) {
    await sendWhatsAppMessage(
      company,
      from,
      '⚠️ Data processing consent is required to register your grievance. Please open the form and accept consent to submit.'
    );
    return true;
  }

  if (!description) {
    await sendWhatsAppMessage(
      company,
      from,
      '⚠️ Grievance description is required. Please open the form and try again.'
    );
    return true;
  }

  const departmentId =
    rawDeptId && rawDeptId !== 'GENERAL' && rawDeptId !== 'NONE' ? rawDeptId : undefined;
  const subDepartmentId =
    rawSubDeptId && rawSubDeptId !== 'NONE' && rawSubDeptId !== 'GENERAL'
      ? rawSubDeptId
      : undefined;

  let deptName = 'General';
  if (departmentId) {
    const dept = await Department.findById(departmentId).select('name').lean().catch(() => null);
    if (dept?.name) deptName = dept.name;
  }

  const uploadedMedia: Array<{ url: string; type: 'image'; filename?: string; mimeType?: string }> = [];
  if (Array.isArray(payload.evidence_photos)) {
    const results = await Promise.all(
      payload.evidence_photos.slice(0, 3).map((item) => decryptAndUploadFlowPhoto(item, String(company._id)))
    );
    for (const r of results) {
      if (r) uploadedMedia.push(r);
    }
  }

  session.data = {
    ...(session.data || {}),
    citizenName,
    userName: citizenName,
    departmentId,
    subDepartmentId,
    category: deptName,
    locationAddress: locationAddress || undefined,
    description,
    notificationConsent,
    ...(uploadedMedia.length > 0 ? { media: uploadedMedia } : {}),
  };
  await updateSession(session);

  try {
    await ActionService.createGrievance(session, company, from);
    const grievanceId = String(session.data?.grievanceId || '').trim();
    const deptDisplay = String(session.data?.departmentName || deptName);
    const subDeptDisplay = String(session.data?.subDepartmentName || '').trim();

    const confirmLines = [
      '✅ *Grievance Submitted Successfully!*',
      '',
      ...(grievanceId ? [`🆔 *Reference ID:* ${grievanceId}`] : []),
      `👤 *Name:* ${citizenName}`,
      `🏢 *Department:* ${deptDisplay}${subDeptDisplay ? ` → ${subDeptDisplay}` : ''}`,
      ...(locationAddress ? [`📍 *Location:* ${locationAddress}`] : []),
      ...(uploadedMedia.length > 0 ? [`📷 *Photos Attached:* ${uploadedMedia.length}`] : []),
      `📝 *Description:* ${description.slice(0, 200)}`,
      `✅ *Data Consent:* Given`,
      `🔔 *WhatsApp Updates:* ${notificationConsent ? 'Enabled' : 'Disabled'}`,
      `📌 *Status:* PENDING`,
    ];

    if (wantsWhatsAppMediaLocation && grievanceId) {
      confirmLines.push(
        '',
        '📍🎥 *Next (Optional):* Send your WhatsApp *Location pin* or *Video/Photo* now to attach it to this grievance, or type *done* to finish.'
      );
      session.data = {
        ...(session.data || {}),
        awaitingGrievanceMediaForId: grievanceId,
      };
      await updateSession(session);
    } else {
      confirmLines.push(
        '',
        '_You will receive updates here on WhatsApp. Type *Hi* anytime to return to the menu._'
      );
    }

    await sendWhatsAppMessage(company, from, confirmLines.join('\n'), {
      skipComplianceLookup: true,
    });
  } catch (err: any) {
    logger.error('❌ Grievance Flow submission failed:', err?.message || err);
    await sendWhatsAppMessage(
      company,
      from,
      `❌ Could not submit your grievance right now: ${err?.message || 'Please try again later.'}`
    );
  } finally {
    if (session.data) {
      delete session.data.pendingGrievanceFlow;
      await updateSession(session);
    }
  }

  return true;
}

/**
 * Handles follow-up WhatsApp Location pin or Video/Photo sent right after Grievance Meta Flow submit.
 */
export async function handleGrievanceFollowUpAttachment(
  company: any,
  from: string,
  session: UserSession,
  message: any
): Promise<boolean> {
  const grievanceId = String(session.data?.awaitingGrievanceMediaForId || '').trim();
  if (!grievanceId) return false;

  const text = String(message?.text || '').trim().toLowerCase();
  if (text === 'done' || text === 'skip' || text === 'no') {
    delete session.data.awaitingGrievanceMediaForId;
    await updateSession(session);
    await sendWhatsAppMessage(
      company,
      from,
      `👍 All set! Your grievance *${grievanceId}* is saved. Type *Hi* anytime to return to the menu.`,
      { skipComplianceLookup: true }
    );
    return true;
  }

  if (message?.location && (message.location.latitude !== undefined || message.location.address)) {
    const lat = Number(message.location.latitude);
    const lng = Number(message.location.longitude);
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
    const addr = String(
      message.location.address || message.location.name || (hasCoords ? `${lat}, ${lng}` : '')
    ).trim();

    await Grievance.findOneAndUpdate(
      { companyId: company._id, grievanceId },
      {
        $set: {
          location: {
            type: 'Point',
            ...(hasCoords ? { coordinates: [lng, lat] } : {}),
            address: addr,
          },
        },
      }
    );

    await sendWhatsAppMessage(
      company,
      from,
      `📍 Location attached to grievance *${grievanceId}*!\nSend a Video/Photo if needed, or type *done* to finish.`,
      { skipComplianceLookup: true }
    );
    return true;
  }

  const mediaUrl = String(message?.mediaUrl || '').trim();
  const msgType = String(message?.type || '').toLowerCase();
  if (mediaUrl && (msgType === 'image' || msgType === 'video' || msgType === 'document')) {
    await Grievance.findOneAndUpdate(
      { companyId: company._id, grievanceId },
      {
        $push: {
          media: {
            url: mediaUrl,
            type: msgType === 'video' ? 'video' : msgType === 'document' ? 'document' : 'image',
            uploadedAt: new Date(),
          },
        },
      }
    );

    await sendWhatsAppMessage(
      company,
      from,
      `📎 ${msgType === 'video' ? 'Video' : 'File'} attached to grievance *${grievanceId}*!\nSend more or type *done* to finish.`,
      { skipComplianceLookup: true }
    );
    return true;
  }

  return false;
}
