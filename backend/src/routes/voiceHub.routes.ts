import express, { Request, Response } from 'express';
import mongoose from 'mongoose';
import { requireDatabaseConnection } from '../middleware/dbConnection';
import Grievance from '../models/Grievance';
import CompanyVoiceConfig, { type VoiceTriggerKey } from '../models/CompanyVoiceConfig';
import User from '../models/User';
import { logger } from '../config/logger';
import {
  getAdminRecipients,
  triggerCitizenStatusTemplate,
  triggerGrievanceEvent,
} from '../services/grievanceTemplateTriggerService';
import { getHierarchicalDepartmentAdmins } from '../services/notificationService';
import { notifyCompanyAdmins, notifyUser } from '../services/inAppNotificationService';
import { GrievanceStatus } from '../config/constants';
import {
  verifyVoiceHubSignature,
  type VoiceHubCallbackBody,
} from '../services/voiceHubService';
import { normalizePhoneNumber } from '../utils/phoneUtils';

const router = express.Router();

type RawBodyRequest = Request & { rawBody?: Buffer };

const VOICE_CONFIG_CACHE_TTL_MS = 60_000;
const companyVoiceTriggersCache = new Map<
  string,
  { triggers: any; expiresAt: number }
>();

async function getCachedCompanyVoiceTriggers(companyId: any) {
  const key = String(companyId);
  const cached = companyVoiceTriggersCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.triggers;
  }
  const voiceCfg = await CompanyVoiceConfig.findOne({ companyId })
    .select('triggers')
    .lean();
  const triggers = voiceCfg?.triggers ?? null;
  companyVoiceTriggersCache.set(key, {
    triggers,
    expiresAt: Date.now() + VOICE_CONFIG_CACHE_TTL_MS,
  });
  return triggers;
}

async function pushTimelineEntryAtomic(
  grievanceId: mongoose.Types.ObjectId,
  dedupKey: string,
  entry: Record<string, any>,
  extraSet?: Record<string, any>
): Promise<boolean> {
  const updateOp: Record<string, any> = {
    $push: { timeline: entry },
  };
  if (extraSet && Object.keys(extraSet).length > 0) {
    updateOp.$set = extraSet;
  }
  const result = await Grievance.updateOne(
    {
      _id: grievanceId,
      'timeline.details.voiceHubDedupKey': { $ne: dedupKey },
    },
    updateOp
  );
  return (result.modifiedCount || 0) > 0;
}

function extractMediaAttachments(grievance: any) {
  const mediaList = Array.isArray(grievance?.media) ? grievance.media : [];
  return mediaList
    .filter((item: any) => Boolean(item?.url))
    .map((item: any) => ({
      url: String(item.url),
      type: (item.type === 'video' || item.type === 'document' ? item.type : 'image') as
        | 'image'
        | 'video'
        | 'document',
    }));
}

router.post('/', requireDatabaseConnection, async (req: RawBodyRequest, res: Response) => {
  try {
    const signature = req.header('x-voicehub-signature');
    const rawPayload = req.rawBody ?? JSON.stringify(req.body ?? {});

    if (!(await verifyVoiceHubSignature(rawPayload, signature))) {
      logger.warn('[VoiceHubCallback] Rejected callback due to invalid X-VoiceHub-Signature');
      return res.status(401).json({ success: false, message: 'Invalid Voice Hub signature' });
    }

    const body = (req.body ?? {}) as VoiceHubCallbackBody;
    const event = body.event || 'call.dtmf';
    const callId = String(body.callId || '').trim();
    const digitPressed = body.digitPressed ? String(body.digitPressed).trim() : null;
    const actionType = body.actionType ? String(body.actionType).toUpperCase() : null;
    const actionPayload =
      body.actionPayload && typeof body.actionPayload === 'object' ? body.actionPayload : {};
    const metadata = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
    const recipientRole = String(
      metadata.recipientRole || actionPayload.recipientRole || 'OFFICER'
    ).toUpperCase();
    const isCitizenCall = recipientRole === 'CITIZEN';

    const grievanceLookupId = String(
      metadata.grievanceObjectId || body.referenceId || ''
    ).trim();

    if (!grievanceLookupId) {
      return res.status(400).json({ success: false, message: 'Missing grievance referenceId' });
    }

    const grievanceQuery = mongoose.Types.ObjectId.isValid(grievanceLookupId)
      ? { _id: grievanceLookupId }
      : { grievanceId: grievanceLookupId };

    const grievance = await Grievance.findOne(grievanceQuery)
      .populate({
        path: 'departmentId',
        select: 'name parentDepartmentId',
        populate: { path: 'parentDepartmentId', select: 'name' },
      })
      .populate('subDepartmentId', 'name');

    if (!grievance) {
      logger.warn(`[VoiceHubCallback] Grievance not found for reference=${grievanceLookupId}`);
      return res.status(404).json({ success: false, message: 'Grievance not found' });
    }

    // Idempotency check against timeline entries
    const dedupKey = `${callId}:${event}:${digitPressed ?? 'none'}`;
    const alreadyProcessed = Array.isArray(grievance.timeline)
      ? grievance.timeline.some(
          (entry: any) => entry?.details?.voiceHubDedupKey === dedupKey
        )
      : false;

    if (alreadyProcessed) {
      return res.status(200).json({ ok: true, deduplicated: true, callId });
    }

    // Resolve officer/admin for officer calls (or assigned officer name for citizen status updates)
    let admin: any = null;
    if (!isCitizenCall) {
      if (metadata.adminUserId && mongoose.Types.ObjectId.isValid(String(metadata.adminUserId))) {
        admin = await User.findById(metadata.adminUserId).lean();
      }
      if (!admin && body.phone) {
        const normalized = normalizePhoneNumber(body.phone);
        admin = await User.findOne({
          companyId: grievance.companyId,
          $or: [{ phone: normalized }, { phone: body.phone }],
        }).lean();
      }
    }

    const populatedDept = grievance.departmentId as any;
    const deptName =
      populatedDept?.parentDepartmentId?.name ||
      populatedDept?.name ||
      grievance.category ||
      'Department';
    const subDeptName =
      (grievance.subDepartmentId as any)?.name ||
      (populatedDept?.parentDepartmentId ? populatedDept?.name : undefined);
    const media = extractMediaAttachments(grievance);

    if (event === 'call.missed') {
      await pushTimelineEntryAtomic(grievance._id, dedupKey, {
        action: 'VOICE_CALL_MISSED',
        details: {
          voiceHubDedupKey: dedupKey,
          recipientRole,
          callId,
          status: body.status,
          hangupCause: body.hangupCause,
          phone: body.phone,
        },
        performedBy: admin?._id,
        timestamp: new Date(),
      });
      return res.status(200).json({ ok: true, action: 'VOICE_CALL_MISSED', callId });
    }

    // Handle citizen feedback / reopen on RESOLVED status-change voice calls
    const isResolvedStatusCall =
      isCitizenCall &&
      metadata.event === 'GRIEVANCE_STATUS_CHANGED' &&
      String(metadata.status || '').toUpperCase() === 'RESOLVED';

    if (
      isCitizenCall &&
      (body.actionKey === 'citizen_feedback_satisfied' ||
        (isResolvedStatusCall && digitPressed === '1' && actionType !== 'WHATSAPP_DISPATCH'))
    ) {
      grievance.timeline.push({
        action: 'CITIZEN_FEEDBACK_SATISFIED',
        details: {
          voiceHubDedupKey: dedupKey,
          recipientRole,
          callId,
          digitPressed,
          actionKey: body.actionKey || 'citizen_feedback_satisfied',
        },
        timestamp: new Date(),
      });
      await grievance.save();

      return res.status(200).json({
        ok: true,
        action: 'CITIZEN_FEEDBACK_SATISFIED',
        callId,
      });
    }

    if (
      isCitizenCall &&
      (body.actionKey === 'citizen_feedback_reopen' ||
        (isResolvedStatusCall && digitPressed === '2'))
    ) {
      const previousStatus = grievance.status;
      grievance.status = GrievanceStatus.REVERTED;
      grievance.timeline.push({
        action: 'CITIZEN_REOPENED_VIA_VOICE',
        details: {
          voiceHubDedupKey: dedupKey,
          recipientRole,
          callId,
          digitPressed,
          actionKey: body.actionKey || 'citizen_feedback_reopen',
          previousStatus,
          newStatus: GrievanceStatus.REVERTED,
        },
        timestamp: new Date(),
      });
      await grievance.save();

      if (grievance.assignedTo) {
        await notifyUser({
          userId: grievance.assignedTo,
          companyId: grievance.companyId,
          eventType: 'GRIEVANCE_REVERTED',
          title: 'Grievance Reopened by Citizen (Voice Call)',
          message: `Citizen was not satisfied and reopened grievance ${grievance.grievanceId} via AI voice call.`,
          grievanceId: grievance.grievanceId,
          grievanceObjectId: grievance._id,
          meta: { previousStatus, newStatus: GrievanceStatus.REVERTED, callId },
        }).catch((err) =>
          logger.warn(`[VoiceHubCallback] Failed notifying assigned officer on reopen: ${err?.message}`)
        );
      } else if (grievance.companyId) {
        await notifyCompanyAdmins({
          companyId: grievance.companyId,
          eventType: 'GRIEVANCE_REVERTED',
          title: 'Grievance Reopened by Citizen (Voice Call)',
          message: `Citizen was not satisfied and reopened grievance ${grievance.grievanceId} via AI voice call.`,
          grievanceId: grievance.grievanceId,
          grievanceObjectId: grievance._id,
          meta: { previousStatus, newStatus: GrievanceStatus.REVERTED, callId },
        }).catch((err) =>
          logger.warn(`[VoiceHubCallback] Failed notifying company admins on reopen: ${err?.message}`)
        );
      }

      return res.status(200).json({
        ok: true,
        action: 'CITIZEN_REOPENED_VIA_VOICE',
        previousStatus,
        newStatus: GrievanceStatus.REVERTED,
        callId,
      });
    }

    // Resolve action type from company's trigger keypad config first, then callback payload, then default digit mapping
    let tenantMatchedAction: string | null = null;
    const triggerKey = metadata.triggerKey as VoiceTriggerKey | undefined;
    if (digitPressed && triggerKey && grievance.companyId) {
      const triggers = await getCachedCompanyVoiceTriggers(grievance.companyId);
      const triggerRules = triggers?.[triggerKey]?.keypadActions;
      const matched = Array.isArray(triggerRules)
        ? triggerRules.find((r) => r.digit === digitPressed)
        : undefined;
      if (matched?.actionType) {
        tenantMatchedAction = matched.actionType.toUpperCase();
      }
    }

    const resolvedAction =
      tenantMatchedAction ||
      actionType ||
      (digitPressed === '1'
        ? 'WHATSAPP_DISPATCH'
        : digitPressed === '2' || digitPressed === '0'
          ? 'OPT_OUT'
          : 'CALLBACK_WEBHOOK');

    if (resolvedAction === 'WHATSAPP_DISPATCH') {
      if (isCitizenCall) {
        const citizenTargetPhone =
          grievance.citizenWhatsApp ||
          grievance.citizenPhone ||
          (body.phone ? normalizePhoneNumber(body.phone) : null);

        let assignedOfficerName = 'Department Officer';
        if (grievance.assignedTo) {
          const assignedUser = await User.findById(grievance.assignedTo)
            .select('firstName lastName')
            .lean();
          if (assignedUser) {
            assignedOfficerName =
              `${assignedUser.firstName || ''} ${assignedUser.lastName || ''}`.trim() ||
              assignedOfficerName;
          }
        }

        const [statusResult] = await Promise.all([
          citizenTargetPhone
            ? triggerCitizenStatusTemplate({
                companyId: grievance.companyId,
                citizenPhone: citizenTargetPhone,
                citizenName: grievance.citizenName || 'Citizen',
                grievanceId: grievance.grievanceId,
                departmentName: deptName,
                subDepartmentName: subDeptName || 'N/A',
                grievanceSummary: grievance.description,
                status: grievance.status || 'PENDING',
                resolvedByName: assignedOfficerName,
                remarks: `Current status: ${grievance.status || 'PENDING'}`,
                language: grievance.language,
                grievance,
                requireNotificationConsent: false,
              })
            : Promise.resolve({ success: false } as { success: boolean; error?: string }),
          pushTimelineEntryAtomic(grievance._id, dedupKey, {
            action: 'VOICE_CITIZEN_STATUS_SENT',
            details: {
              voiceHubDedupKey: dedupKey,
              recipientRole,
              callId,
              digitPressed,
              actionKey: body.actionKey,
            },
            timestamp: new Date(),
          }),
        ]);

        return res.status(200).json({
          ok: true,
          action: 'VOICE_CITIZEN_STATUS_SENT',
          sentWhatsApp: Boolean(citizenTargetPhone && statusResult.success),
          ...(statusResult.error ? { whatsappError: statusResult.error } : {}),
          callId,
        });
      }

      const targetPhone = admin?.phone || (body.phone ? normalizePhoneNumber(body.phone) : null);
      const shouldResend = Boolean(targetPhone && actionPayload.resendMedia !== false);
      const [eventResults] = await Promise.all([
        shouldResend
          ? triggerGrievanceEvent({
              eventKey: 'GRIEVANCE_CREATED',
              companyId: grievance.companyId,
              grievance,
              department: { name: deptName },
              subDept: subDeptName ? { name: subDeptName } : undefined,
              recipientPhones: [targetPhone!],
              admin: admin || undefined,
              citizenPhone: grievance.citizenPhone,
              language: grievance.language,
              media: media.length > 0 ? media : undefined,
              buttonParam: 'https://sahaj.pugarch.in/',
            })
          : Promise.resolve([]),
        pushTimelineEntryAtomic(grievance._id, dedupKey, {
          action: 'VOICE_ACKNOWLEDGED',
          details: {
            voiceHubDedupKey: dedupKey,
            recipientRole,
            callId,
            digitPressed,
            actionKey: body.actionKey,
          },
          performedBy: admin?._id,
          timestamp: new Date(),
        }),
      ]);
      const resentWhatsApp =
        Array.isArray(eventResults) &&
        eventResults.some(
          (r: any) => r.status === 'fulfilled' && r.value?.success !== false
        );

      return res.status(200).json({ ok: true, action: 'VOICE_ACKNOWLEDGED', resentWhatsApp, callId });
    }

    if (resolvedAction === 'OPT_OUT') {
      if (isCitizenCall) {
        return res.status(200).json({ ok: true, action: 'IGNORED_FOR_CITIZEN', callId });
      }

      grievance.timeline.push({
        action: 'VOICE_OPT_OUT',
        details: {
          voiceHubDedupKey: dedupKey,
          recipientRole,
          callId,
          digitPressed,
          actionKey: body.actionKey,
          actionPayload,
        },
        performedBy: admin?._id,
        timestamp: new Date(),
      });
      await grievance.save();

      return res.status(200).json({ ok: true, action: 'VOICE_OPT_OUT', callId });
    }

    if (resolvedAction === 'ESCALATE') {
      const deptId = grievance.subDepartmentId || grievance.departmentId;
      let supervisorPhones: string[] = [];

      if (deptId) {
        const hierarchyAdmins = await getHierarchicalDepartmentAdmins(deptId);
        supervisorPhones = hierarchyAdmins
          .filter((u: any) => !admin || String(u._id) !== String(admin._id))
          .map((u: any) => normalizePhoneNumber(u.phone))
          .filter(Boolean);
      }
      if (supervisorPhones.length === 0) {
        const companyAdmins = await getAdminRecipients(grievance.companyId);
        supervisorPhones = companyAdmins
          .map((a) => a.phone)
          .filter((p) => !admin?.phone || p !== normalizePhoneNumber(admin.phone));
      }

      if (supervisorPhones.length > 0) {
        await triggerGrievanceEvent({
          eventKey: 'GRIEVANCE_CREATED',
          companyId: grievance.companyId,
          grievance,
          department: { name: deptName },
          subDept: subDeptName ? { name: subDeptName } : undefined,
          recipientPhones: supervisorPhones,
          citizenPhone: grievance.citizenPhone,
          language: grievance.language,
          remarks: `Escalated via Voice Call keypress ${digitPressed ?? '2'}`,
          media: media.length > 0 ? media : undefined,
          buttonParam: 'https://sahaj.pugarch.in/',
        });
      }

      await notifyCompanyAdmins({
        companyId: grievance.companyId,
        eventType: 'GRIEVANCE_REMINDER',
        title: 'Grievance Escalated via Voice Call',
        message: `Grievance ${grievance.grievanceId} was escalated via IVR keypress by ${
          admin ? `${admin.firstName || ''} ${admin.lastName || ''}`.trim() : body.phone || 'Officer'
        }.`,
        grievanceId: grievance.grievanceId,
        grievanceObjectId: grievance._id,
        meta: { callId, digitPressed },
      });

      if (actionPayload.flagGrievance !== false) {
        grievance.isFlagged = true;
      }
      grievance.timeline.push({
        action: 'VOICE_ESCALATED',
        details: {
          voiceHubDedupKey: dedupKey,
          recipientRole,
          callId,
          digitPressed,
          actionKey: body.actionKey,
          notifiedSupervisors: supervisorPhones.length,
        },
        performedBy: admin?._id,
        timestamp: new Date(),
      });
      await grievance.save();

      return res.status(200).json({ ok: true, action: 'VOICE_ESCALATED', callId });
    }

    // Generic / Custom Webhook logging
    grievance.timeline.push({
      action: `VOICE_${resolvedAction}`,
      details: {
        voiceHubDedupKey: dedupKey,
        recipientRole,
        callId,
        digitPressed,
        actionKey: body.actionKey,
        actionPayload,
      },
      performedBy: admin?._id,
      timestamp: new Date(),
    });
    await grievance.save();

    return res.status(200).json({ ok: true, action: resolvedAction, callId });
  } catch (error: any) {
    logger.error('[VoiceHubCallback] Failed processing callback:', error);
    return res.status(500).json({ success: false, message: error?.message || 'Callback error' });
  }
});

export default router;
