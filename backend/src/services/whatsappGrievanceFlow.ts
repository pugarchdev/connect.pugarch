import Department from '../models/Department';
import { logger } from '../config/logger';
import { UserSession, updateSession } from './sessionService';
import { sendWhatsAppFlow, sendWhatsAppMessage } from './whatsappService';
import { buildInitialGrievanceFlowScreen } from './whatsappFlowService';
import { ActionService } from './actionService';

function cleanField(val: unknown): string {
  const s = String(val ?? '').trim();
  if (!s || s === 'undefined' || s === 'null' || s.startsWith('${')) return '';
  return s;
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

  try {
    const initialScreen = await buildInitialGrievanceFlowScreen(company, from);
    await sendWhatsAppFlow(
      company,
      from,
      {
        headerText: 'Submit Grievance',
        bodyText:
          '📝 Please tap the button below to fill out and submit your grievance in one quick form.',
        flowId: gCfg.flowId,
        flowCta: 'Submit Grievance',
        flowToken: `grievance:${String(company._id)}:${from}`,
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

  session.data = {
    ...(session.data || {}),
    citizenName,
    userName: citizenName,
    departmentId,
    subDepartmentId,
    category: deptName,
    locationAddress: locationAddress || undefined,
    description,
    notificationConsent: true,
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
      `📝 *Description:* ${description.slice(0, 200)}`,
      `📌 *Status:* PENDING`,
      '',
      '_You will receive updates here on WhatsApp. Type *Hi* anytime to return to the menu._',
    ];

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
