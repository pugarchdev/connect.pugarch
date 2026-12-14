import ChatbotFlow, { IChatbotFlow, IFlowStep, IFlowTrigger } from '../models/ChatbotFlow';
import User from '../models/User';
import { buildVisualNodesAndEdges } from './defaultFlowGenerator';
import { FlowCacheService } from './flowCacheService';
import {
  ExternalFilterOption,
  ExternalPortalCompany,
  ExternalPortalKey,
  ExternalReportDefinition,
  ExternalUserContextResult,
  generateExternalReport,
  isPugarchCompany,
  isSingleEmployeeOnlyReport,
  lookupAllPugarchPortalsForPhone,
  lookupExternalFilterOptions,
  lookupExternalUserContext,
} from './externalReportService';
import {
  sendWhatsAppButtons,
  sendWhatsAppFlow,
  sendWhatsAppList,
  sendWhatsAppMedia,
  sendWhatsAppMessage,
} from './whatsappService';
import { UserSession, updateSession } from './sessionService';
import {
  buildInitialFlowScreen,
  getCachedFilterOptions,
  getCachedUserContext,
  prewarmCompanyFilters,
  primeFlowContextCache,
} from './whatsappFlowService';

export const PUGARCH_EXTERNAL_REPORT_FLOW_ID = 'pugarch_saafai_fsm_reports';
const EXTERNAL_FLOW_CACHE_TTL_MS = 60 * 1000;
const externalFlowL1Cache = new Map<string, { flow: IChatbotFlow; expiresAt: number }>();

export function clearExternalFlowL1Cache(): void {
  externalFlowL1Cache.clear();
}

function buildDefaultPugarchReportTriggers(): IFlowTrigger[] {
  return ['hi', 'hello', 'start', 'menu', 'reports', 'report'].map((triggerValue) => ({
    triggerType: 'keyword',
    triggerValue,
    startStepId: 'start',
  }));
}

function buildDefaultPugarchReportSteps(): Partial<IFlowStep>[] {
  return [
    {
      stepId: 'start',
      stepType: 'start',
      stepName: 'Start',
      nextStepId: 'portal_prompt',
    },
    {
      stepId: 'portal_prompt',
      stepType: 'buttons',
      stepName: 'Portal Selection',
      messageText: 'You have report access on both *Saafai* and *FSM*. Select a portal to download reports:',
      buttons: [
        { id: 'ext_report_portal_fsm', title: '🔧 FSM Reports', nextStepId: 'select_report' },
        { id: 'ext_report_portal_saafai', title: '📊 Saafai Reports', nextStepId: 'select_report' },
      ],
    },
    {
      stepId: 'single_portal_prompt',
      stepType: 'message',
      stepName: 'Single Portal Prompt',
      messageText:
        '👋 Welcome, *{{userName}}*!\n\nYou have report access on:\n📊 *Portal:* {{portalLabel}}\n🏢 *Organization:* {{companyName}}\n👤 *Role:* {{role}}\n\nTap the button below to view and download your reports.',
    },
    {
      stepId: 'select_report',
      stepType: 'list',
      stepName: 'Select Report',
      messageText:
        '📊 *{{portalLabel}}*\n🏢 *Organization:* {{companyName}}\n👤 *Role:* {{role}}\n\nPlease select a report to download:',
      listConfig: {
        listSource: 'manual',
        buttonText: 'Choose Report',
        sections: [
          {
            title: 'Available Reports',
            rows: [
              {
                id: 'ext_report_dynamic',
                title: 'Dynamic Report List',
                description: 'Populated automatically from Saafai / FSM user permissions',
                nextStepId: 'select_format',
              },
            ],
          },
        ],
      },
    },
    {
      stepId: 'select_format',
      stepType: 'buttons',
      stepName: 'Select File Format',
      messageText: 'Selected *{{reportTitle}}*.\nChoose file format:',
      buttons: [
        { id: 'ext_report_fmt_pdf', title: 'PDF', nextStepId: 'select_date_range' },
        { id: 'ext_report_fmt_xlsx', title: 'XLSX', nextStepId: 'select_date_range' },
        { id: 'ext_report_fmt_csv', title: 'CSV', nextStepId: 'select_date_range' },
      ],
    },
    {
      stepId: 'select_date_range',
      stepType: 'buttons',
      stepName: 'Select Date Range',
      messageText: 'Select a date range for *{{reportTitle}}*:',
      buttons: [
        { id: 'ext_report_date_today', title: 'Today', nextStepId: 'generating_report' },
        { id: 'ext_report_date_month', title: 'This Month', nextStepId: 'generating_report' },
        { id: 'ext_report_date_custom', title: 'Custom Date Range', nextStepId: 'custom_date_prompt' },
      ],
    },
    {
      stepId: 'custom_date_prompt',
      stepType: 'input',
      stepName: 'Custom Date Input',
      messageText:
        'Please enter the custom date range for *{{reportTitle}}* in `YYYY-MM-DD to YYYY-MM-DD` format (e.g., `2026-11-01 to 2026-11-30`):',
      inputConfig: {
        inputType: 'text',
        saveToField: 'customDateRange',
        placeholder: 'YYYY-MM-DD to YYYY-MM-DD',
        nextStepId: 'generating_report',
      },
    },
    {
      stepId: 'generating_report',
      stepType: 'message',
      stepName: 'Generating Report',
      messageText: 'Generating *{{reportTitle}}* ({{format}})... Please wait a moment.',
    },
  ];
}

/**
 * Ensures the editable "Saafai & FSM Reports" flow exists in ChatbotFlow for PugArch.
 */
export async function ensurePugarchExternalReportFlow(
  company: any,
  createdByUserId?: any
): Promise<IChatbotFlow | null> {
  if (!isPugarchCompany(company) || !company?._id) return null;

  const companyKey = String(company._id);
  const cached = externalFlowL1Cache.get(companyKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.flow;
  }

  const existing = await ChatbotFlow.findOne({
    companyId: company._id,
    flowId: PUGARCH_EXTERNAL_REPORT_FLOW_ID,
  });

  const defaultSteps = buildDefaultPugarchReportSteps() as IFlowStep[];
  const { nodes: defaultNodes, edges: defaultEdges } = buildVisualNodesAndEdges(defaultSteps);

  if (existing) {
    let dirty = false;
    const hasStartNode = Array.isArray(existing.nodes) && existing.nodes.some((n: any) => n.type === 'start');
    const existingDateStep = Array.isArray(existing.steps)
      ? existing.steps.find((s: any) => s.stepId === 'select_date_range')
      : null;
    const needsDateListUpgrade =
      !existingDateStep ||
      existingDateStep.stepType !== 'buttons' ||
      !existingDateStep.buttons?.some((b: any) => b.id === 'ext_report_date_custom');

    if (!Array.isArray(existing.nodes) || existing.nodes.length === 0 || !hasStartNode || needsDateListUpgrade) {
      let baseSteps = (Array.isArray(existing.steps) && existing.steps.length > 0 ? existing.steps : defaultSteps) as IFlowStep[];
      if (needsDateListUpgrade) {
        const defaultDateStep = defaultSteps.find((s) => s.stepId === 'select_date_range');
        const defaultCustomStep = defaultSteps.find((s) => s.stepId === 'custom_date_prompt');
        baseSteps = baseSteps.filter((s) => s.stepId !== 'select_date_range' && s.stepId !== 'custom_date_prompt');
        const genIdx = baseSteps.findIndex((s) => s.stepId === 'generating_report');
        const toInsert = [defaultDateStep, defaultCustomStep].filter(Boolean) as IFlowStep[];
        if (genIdx >= 0) {
          baseSteps.splice(genIdx, 0, ...toInsert);
        } else {
          baseSteps.push(...toInsert);
        }
      }
      const stepsToUse = baseSteps.some((s: any) => s.stepId === 'start' || s.stepType === 'start')
        ? baseSteps
        : ([{ stepId: 'start', stepType: 'start', stepName: 'Start', nextStepId: baseSteps[0]?.stepId || 'portal_prompt' }, ...baseSteps] as IFlowStep[]);
      const visual = buildVisualNodesAndEdges(stepsToUse);
      existing.steps = stepsToUse;
      existing.nodes = visual.nodes;
      existing.edges = visual.edges;
      existing.startStepId = 'start';
      dirty = true;
    }

    const existingTriggers = Array.isArray(existing.triggers) ? existing.triggers : [];
    const hasValidTriggers =
      existingTriggers.length > 0 &&
      existingTriggers.every((t: any) => Boolean(t?.triggerType && t?.triggerValue && t?.startStepId)) &&
      existingTriggers.some((t: any) => String(t?.triggerValue || '').toLowerCase() === 'reports') &&
      existingTriggers.some((t: any) => String(t?.triggerValue || '').toLowerCase() === 'report');

    if (!hasValidTriggers) {
      existing.triggers = buildDefaultPugarchReportTriggers();
      dirty = true;
    }

    if (existing.isActive) {
      const otherActive = await ChatbotFlow.findOne({
        companyId: company._id,
        _id: { $ne: existing._id },
        isActive: true,
      }).select('_id').lean();
      if (otherActive) {
        existing.isActive = false;
        dirty = true;
      }
    }

    if (dirty) {
      await existing.save();
      await FlowCacheService.invalidateCompanyCache(companyKey);
    }
    externalFlowL1Cache.set(companyKey, {
      flow: existing,
      expiresAt: Date.now() + EXTERNAL_FLOW_CACHE_TTL_MS,
    });
    return existing;
  }

  let resolvedCreatorId = createdByUserId || company.createdBy;
  if (!resolvedCreatorId) {
    const companyUser = await User.findOne({ companyId: company._id }).select('_id').lean();
    resolvedCreatorId = companyUser?._id;
  }
  if (!resolvedCreatorId) {
    const fallbackUser = await User.findOne().select('_id').lean();
    resolvedCreatorId = fallbackUser?._id;
  }
  if (!resolvedCreatorId) return null;

  const hasAnotherActive = await ChatbotFlow.exists({
    companyId: company._id,
    isActive: true,
  });

  const created = await ChatbotFlow.create({
    companyId: company._id,
    flowId: PUGARCH_EXTERNAL_REPORT_FLOW_ID,
    flowName: 'Saafai & FSM Reports',
    flowDescription:
      'Editable wording & button labels for PugArch Saafai/FSM WhatsApp report downloads. Report lists & permissions are fetched live.',
    flowType: 'custom',
    triggers: buildDefaultPugarchReportTriggers(),
    isActive: !hasAnotherActive,
    isDefault: false,
    version: 1,
    startStepId: 'start',
    steps: defaultSteps,
    nodes: defaultNodes,
    edges: defaultEdges,
    createdBy: resolvedCreatorId,
    updatedBy: resolvedCreatorId,
  });
  await FlowCacheService.invalidateCompanyCache(companyKey);
  externalFlowL1Cache.set(companyKey, {
    flow: created,
    expiresAt: Date.now() + EXTERNAL_FLOW_CACHE_TTL_MS,
  });
  return created;
}

function fillPlaceholders(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => vars[key] ?? '');
}

function getStep(flow: IChatbotFlow | null, stepId: string): IFlowStep | undefined {
  return flow?.steps?.find((s) => s.stepId === stepId);
}

function getButtonTitle(
  step: IFlowStep | undefined,
  buttonId: string,
  fallback: string
): string {
  const found = step?.buttons?.find((b) => b.id === buttonId)?.title?.trim();
  return (found || fallback).slice(0, 20);
}

function formatIsoDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function getMonthStartIsoDate(d: Date): string {
  const istToday = formatIsoDate(d);
  return `${istToday.slice(0, 7)}-01`;
}

async function generateAndDeliverReport(
  company: any,
  from: string,
  session: UserSession,
  portalKey: ExternalPortalKey,
  companyId: string,
  reportKey: string,
  reportTitle: string,
  format: string,
  flow: IChatbotFlow | null,
  fromDate?: string,
  toDate?: string
): Promise<void> {
  const genStep = getStep(flow, 'generating_report');
  const genMsg = fillPlaceholders(
    genStep?.messageText?.trim() ||
      'Generating *{{reportTitle}}* ({{format}})... Please wait a moment.',
    { reportTitle, format: format.toUpperCase() }
  );

  try {
    const [, result] = await Promise.all([
      sendWhatsAppMessage(company, from, genMsg, { skipComplianceLookup: true }),
      generateExternalReport(portalKey, {
        phone: from,
        companyId,
        reportKey,
        format,
        fromDate,
        toDate,
        filters: session.data?.extReportFilters || {},
      }),
    ]);

    const caption = `${reportTitle}${fromDate && toDate ? ` (${fromDate} to ${toDate})` : ''}`;
    await sendWhatsAppMedia(
      company,
      from,
      result.downloadUrl,
      'document',
      caption,
      result.fileName
    );
  } catch (err: any) {
    const msg = err?.response?.data?.message || err?.message || 'Could not generate report';
    await sendWhatsAppMessage(
      company,
      from,
      `Unable to generate *${reportTitle}*: ${msg}`
    );
  } finally {
    if (session.data) {
      delete session.data.extReportStep;
      delete session.data.extReportKey;
      delete session.data.extReportFormat;
      delete session.data.extReportCompanyId;
      delete session.data.extReportFilters;
      delete session.data.extReportFilterIndex;
      delete session.data.extReportFilterPage;
      delete session.data.extReportFilterOptions;
      delete session.data.extReportFromDate;
      delete session.data.extReportToDate;
      await updateSession(session);
    }
  }
}

async function sendCompanyListForPortal(
  company: any,
  from: string,
  session: UserSession,
  portal: ExternalUserContextResult
): Promise<void> {
  session.data = {
    ...(session.data || {}),
    extReportPortalKey: portal.portalKey,
    extReportStep: 'select_company',
  };
  await updateSession(session);
  await sendWhatsAppList(
    company,
    from,
    `*${portal.portalLabel}*\nSelect an organization/company:`,
    'Choose Company',
    [
      {
        title: 'Your Organizations',
        rows: portal.companies.slice(0, 10).map((c) => ({
          id: `ext_report_company_${c.companyId}`,
          title: c.companyName.slice(0, 24),
          description: `Role: ${c.role} · ${c.reports.length} reports`.slice(0, 72),
        })),
      },
    ],
    { includeComplianceFooter: false }
  );
}

async function sendReportListForCompanyHelper(
  company: any,
  from: string,
  session: UserSession,
  portal: ExternalUserContextResult,
  comp: ExternalPortalCompany,
  flow?: IChatbotFlow | null
): Promise<void> {
  session.data = {
    ...(session.data || {}),
    extReportPortalKey: portal.portalKey,
    extReportCompanyId: comp.companyId,
    extReportStep: 'select_report',
  };
  await updateSession(session);

  const resolvedFlow = flow !== undefined ? flow : await ensurePugarchExternalReportFlow(company);
  const listStep = getStep(resolvedFlow, 'select_report');
  const rawListMsg = listStep?.messageText?.trim();
  const isDefaultListMsg =
    !rawListMsg ||
    rawListMsg === '*{{portalLabel}}* ({{companyName}})\nSelect a report to download:' ||
    rawListMsg === '*{{portalLabel}}* ({{companyName}} · {{role}})\nSelect a report to download:';

  const listMsg = fillPlaceholders(
    isDefaultListMsg
      ? '📊 *{{portalLabel}}*\n🏢 *Organization:* {{companyName}}\n👤 *Role:* {{role}}\n\nPlease select a report to download:'
      : rawListMsg,
    {
      portalLabel: portal.portalLabel,
      companyName: comp.companyName,
      role: comp.role,
    }
  );
  const buttonText = (listStep?.listConfig?.buttonText?.trim() || 'Choose Report').slice(0, 20);
  const sectionTitle = (
    listStep?.listConfig?.sections?.[0]?.title?.trim() || 'Available Reports'
  ).slice(0, 24);

  const reports = comp.reports;
  const rows = (reports.length <= 10 ? reports : reports.slice(0, 9)).map((r) => ({
    id: `ext_report_pick_${r.reportKey}`,
    title: r.title.slice(0, 24),
    description: (r.description || '').slice(0, 72),
  }));
  if (reports.length > 10) {
    rows.push({
      id: 'ext_report_more',
      title: 'More Reports →',
      description: `View remaining ${reports.length - 9} reports`,
    });
  }

  await sendWhatsAppList(
    company,
    from,
    listMsg,
    buttonText,
    [{ title: sectionTitle, rows }],
    { includeComplianceFooter: false }
  );
}

/**
 * After a PugArch greeting, checks if the sender has report access on Saafai and/or FSM.
 * Sends quick-reply button(s) using editable wording from the PugArch ChatbotFlow.
 */
export async function handleExternalReportGreetingExtension(
  company: any,
  from: string,
  session: UserSession
): Promise<boolean> {
  if (!isPugarchCompany(company)) return false;

  const [foundPortals, flow] = await Promise.all([
    lookupAllPugarchPortalsForPhone(from),
    ensurePugarchExternalReportFlow(company),
  ]);

  if (foundPortals.length === 0 || (flow && !flow.isActive)) return false;

  const orderedPortals = [...foundPortals].sort((a, b) => {
    const order: Record<string, number> = { fsm: 0, saafai: 1 };
    return (order[a.portalKey] ?? 9) - (order[b.portalKey] ?? 9);
  });

  session.data = {
    ...(session.data || {}),
    externalReportPortals: orderedPortals,
  };

  // Pre-warm L1 + Redis cache in parallel with session update & message send
  const sessionUpdatePromise = updateSession(session);
  const primePromises = orderedPortals.map((p) => primeFlowContextCache(p.portalKey, from, p));
  const softPrewarm = (promise: Promise<unknown>, maxMs = 2000) =>
    Promise.race([promise.catch(() => {}), new Promise<void>((resolve) => setTimeout(resolve, maxMs))]);

  const portalStep = getStep(flow, 'portal_prompt');
  const singleStep = getStep(flow, 'single_portal_prompt');

  if (orderedPortals.length === 1) {
    const p = orderedPortals[0];
    const comp = p.companies[0];
    const userName = p.user?.name?.trim() || '';
    const greetingLine = userName ? `👋 Welcome, *${userName}*!` : '👋 Welcome!';
    const defaultSingleTemplate =
      `${greetingLine}\n\n` +
      `You have report access on:\n` +
      `📊 *Portal:* {{portalLabel}}\n` +
      `🏢 *Organization:* {{companyName}}\n` +
      `👤 *Role:* {{role}}\n\n` +
      `Tap the button below to view and download your reports.`;

    const rawSingleMsg = singleStep?.messageText?.trim();
    const isDefaultSingleMsg =
      !rawSingleMsg ||
      rawSingleMsg === 'You have report access on *{{portalLabel}}* ({{companyName}} · {{role}}).' ||
      rawSingleMsg.startsWith('👋 Welcome, *{{userName}}*!\n\nYou have report access on:');

    const msg = fillPlaceholders(
      isDefaultSingleMsg ? defaultSingleTemplate : rawSingleMsg,
      {
        userName: userName || 'User',
        portalLabel: p.portalLabel,
        companyName: comp.companyName,
        role: comp.role,
      }
    );

    const flowCfg = (company as any)?.whatsappConfig?.reportFlowConfig;
    if (flowCfg?.enabled && flowCfg?.flowId) {
      try {
        const singleScreen = Boolean(flowCfg.singleScreen);
        const initialScreen = await buildInitialFlowScreen(p.portalKey, from, p, { singleScreen });
        // For 2-screen Flow or multi-company, pre-warm unfiltered lists in parallel alongside sendWhatsAppFlow
        const filterPrewarmPromise =
          !singleScreen || p.companies.length > 1
            ? softPrewarm(prewarmCompanyFilters(p.portalKey, from, comp))
            : Promise.resolve();
        await Promise.all([
          sessionUpdatePromise,
          ...primePromises,
          filterPrewarmPromise,
          sendWhatsAppFlow(
            company,
            from,
            {
              headerText: p.portalKey === 'fsm' ? 'FSM Reports' : 'Saafai Reports',
              bodyText: msg,
              flowId: flowCfg.flowId,
              flowCta: 'Download Report',
              flowToken: `${p.portalKey}:${from}`,
              mode: flowCfg.flowMode === 'published' ? 'published' : 'draft',
              singleScreen,
              initialScreen,
            },
            { includeComplianceFooter: false, skipComplianceLookup: true }
          ),
        ]);
        return true;
      } catch (flowErr: any) {
        console.error('⚠️ sendWhatsAppFlow failed, falling back to direct list:', flowErr?.message || flowErr);
      }
    }

    await Promise.all([
      sessionUpdatePromise,
      ...primePromises,
      softPrewarm(prewarmCompanyFilters(p.portalKey, from, comp)),
    ]);
    if (p.companies.length > 1) {
      await sendCompanyListForPortal(company, from, session, p);
    } else {
      await sendReportListForCompanyHelper(company, from, session, p, comp, flow);
    }
    return true;
  }

  const userName =
    orderedPortals.find((p) => p.user?.name?.trim())?.user?.name?.trim() || '';
  const greetingLine = userName ? `👋 Welcome, *${userName}*!` : '👋 Welcome!';

  const portalSummary = orderedPortals
    .map((p) => {
      const comp = p.companies[0];
      return comp
        ? `• *${p.portalLabel}* — ${comp.companyName} (${comp.role})`
        : `• *${p.portalLabel}*`;
    })
    .join('\n');

  const rawPortalMsg = portalStep?.messageText?.trim();
  const isDefaultBothMsg =
    !rawPortalMsg ||
    rawPortalMsg === 'You have report access on both *Saafai* and *FSM*. Select a portal to download reports:' ||
    rawPortalMsg === 'You have report access on:\n{{portalSummary}}\n\nSelect a portal to download reports:';
  const bothMsg = fillPlaceholders(
    isDefaultBothMsg
      ? `${greetingLine}\n\nYou have report access on:\n{{portalSummary}}\n\nSelect a portal below to download your reports:`
      : rawPortalMsg,
    { userName: userName || 'User', portalSummary }
  );

  await Promise.all([
    sessionUpdatePromise,
    ...primePromises,
    softPrewarm(
      Promise.allSettled(
        orderedPortals.map((p) => prewarmCompanyFilters(p.portalKey, from, p.companies?.[0]))
      )
    ),
    sendWhatsAppButtons(
      company,
      from,
      bothMsg,
      [
        ...orderedPortals.slice(0, 2).map((p) => {
          const defaultBtn = p.portalKey === 'fsm' ? '🔧 FSM Reports' : '📊 Saafai Reports';
          return {
            id: `ext_report_portal_${p.portalKey}`,
            title: getButtonTitle(portalStep, `ext_report_portal_${p.portalKey}`, defaultBtn),
          };
        }),
        ...(company?.whatsappConfig?.grievanceFlowConfig?.enabled &&
        company?.whatsappConfig?.grievanceFlowConfig?.flowId
          ? [{ id: 'ext_grievance_open', title: '📝 File Grievance' }]
          : []),
      ],
      { includeComplianceFooter: false, skipComplianceLookup: true }
    ),
  ]);
  return true;
}

/**
 * Handles interactive clicks / date inputs for Saafai & FSM report downloading.
 * Returns true if the message belonged to the external report flow.
 */
export async function handleExternalReportInteraction(
  company: any,
  from: string,
  buttonId: string | undefined,
  rawInput: string,
  session: UserSession
): Promise<boolean> {
  if (!isPugarchCompany(company)) return false;

  // 0. Handle Meta WhatsApp Flow submission (nfm_reply)
  if (buttonId === 'ext_report_flow_submit') {
    let payload: Record<string, any> = {};
    try {
      payload = JSON.parse(rawInput || '{}');
    } catch {
      await sendWhatsAppMessage(company, from, 'Could not read report form submission. Send "Hi" to try again.');
      return true;
    }

    const cleanFlowValue = (val: unknown): string => {
      if (val === undefined || val === null) return '';
      const s = String(val).trim();
      if (!s || s === 'undefined' || s === 'null' || /^\$\{.*\}$/.test(s)) return '';
      return s;
    };

    const portalKey: ExternalPortalKey =
      cleanFlowValue(payload.portal_key).toLowerCase() === 'fsm' ? 'fsm' : 'saafai';
    const ctx = await getCachedUserContext(portalKey, from);
    const requestedCompanyId =
      cleanFlowValue(payload.company_id) || cleanFlowValue(payload.fallback_company_id);
    const comp =
      ctx.companies.find((c) => String(c.companyId) === requestedCompanyId) || ctx.companies[0];
    const rawReportKey =
      cleanFlowValue(payload.report_type) || cleanFlowValue(payload.fallback_report_type);
    const reportKey = rawReportKey === 'none' ? '' : rawReportKey;
    const report =
      (reportKey ? comp?.reports.find((r) => r.reportKey === reportKey) : undefined) ||
      comp?.reports?.[0];

    if (!ctx.found || !comp || !report) {
      await sendWhatsAppMessage(company, from, 'Report permissions could not be verified. Send "Hi" to start again.', { skipComplianceLookup: true });
      return true;
    }

    const normalizeFlowDate = (val: unknown): string | undefined => {
      if (!val) return undefined;
      const str = String(val).trim();
      const isoMatch = str.match(/^(\d{4}-\d{2}-\d{2})/);
      if (isoMatch) return isoMatch[1];
      const num = Number(str);
      if (Number.isFinite(num) && num > 1000000000) {
        const ms = num < 1e12 ? num * 1000 : num;
        return formatIsoDate(new Date(ms));
      }
      return undefined;
    };

    let fromDate: string | undefined;
    let toDate: string | undefined;
    if (report.requiresDateRange !== false) {
      const now = new Date();
      fromDate = formatIsoDate(now);
      toDate = formatIsoDate(now);
      const preset = (cleanFlowValue(payload.date_preset) || 'TODAY').toUpperCase();

      if (preset === 'THIS_MONTH') {
        fromDate = getMonthStartIsoDate(now);
      } else if (preset === 'CUSTOM') {
        const customFrom = normalizeFlowDate(payload.start_date);
        const customTo = normalizeFlowDate(payload.end_date);
        if (customFrom && customTo) {
          fromDate = customFrom;
          toDate = customTo;
        }
      }
    }

    const hasFilterDefs = Array.isArray(report.extraFilters);
    const allowFilter = (key: string) => (hasFilterDefs ? report.extraFilters!.includes(key) : true);
    const isAllVal = (v: unknown) => {
      const s = cleanFlowValue(v);
      return !s || s.toUpperCase() === 'ALL';
    };
    const filters: Record<string, unknown> = {};

    if (portalKey === 'saafai') {
      if (!isAllVal(payload.zone_id) && allowFilter('type_id')) {
        filters.type_id = String(payload.zone_id).trim();
      }
      if (!isAllVal(payload.washroom_id) && allowFilter('location_id')) {
        filters.location_id = String(payload.washroom_id).trim();
      }
      if (!isAllVal(payload.cleaner_id) && allowFilter('cleaner_id')) {
        filters.cleaner_id = String(payload.cleaner_id).trim();
      }
      if (!isAllVal(payload.review_status) && allowFilter('review_filter')) {
        filters.review_filter = String(payload.review_status).trim();
      }

      if (filters.type_id && filters.location_id) {
        const validWashrooms = await getCachedFilterOptions(
          'saafai',
          from,
          comp.companyId,
          'location_id',
          { type_id: filters.type_id }
        );
        if (!validWashrooms.some((o) => String(o.id) === String(filters.location_id))) {
          delete filters.location_id;
        }
      }
    } else {
      if (!isAllVal(payload.client_id) && allowFilter('client_id')) {
        filters.client_id = String(payload.client_id).trim();
      }
      if (!isAllVal(payload.site_id) && allowFilter('site_id')) {
        filters.site_id = String(payload.site_id).trim();
      }
      if (!isAllVal(payload.user_id) && allowFilter('user_id')) {
        filters.user_id = String(payload.user_id).trim();
      }
      if (!isAllVal(payload.attendance_status) && allowFilter('status')) {
        filters.status = String(payload.attendance_status).trim();
      }

      const clientId = filters.client_id ? String(filters.client_id) : undefined;
      let validSiteId = filters.site_id ? String(filters.site_id) : undefined;
      let siteWasInvalidated = false;

      if (validSiteId) {
        const siteOpts = await getCachedFilterOptions(
          'fsm',
          from,
          comp.companyId,
          'site_id',
          clientId ? { client_id: clientId } : {}
        );
        const effectiveSiteOpts =
          siteOpts.length > 0 || clientId ? siteOpts : comp.filterOptions?.site_id || [];
        if (
          (clientId || effectiveSiteOpts.length > 0) &&
          !effectiveSiteOpts.some((o) => String(o.id) === validSiteId)
        ) {
          delete filters.site_id;
          validSiteId = undefined;
          siteWasInvalidated = true;
        }
      }

      if (filters.user_id) {
        if (siteWasInvalidated) {
          delete filters.user_id;
        } else if (clientId || validSiteId) {
          const userOpts = await getCachedFilterOptions(
            'fsm',
            from,
            comp.companyId,
            'user_id',
            {
              ...(clientId ? { client_id: clientId } : {}),
              ...(validSiteId ? { site_id: validSiteId } : {}),
            }
          );
          if (!userOpts.some((o) => String(o.id) === String(filters.user_id))) {
            delete filters.user_id;
          }
        }
      }
    }

    session.data = {
      ...(session.data || {}),
      extReportPortalKey: portalKey,
      extReportCompanyId: comp.companyId,
      extReportKey: report.reportKey,
      extReportFilters: filters,
    };

    const allowedFormats = Array.isArray(report.formats)
      ? report.formats.map((f) => String(f).trim().toLowerCase()).filter(Boolean)
      : [];
    const requestedFormat = String(
      cleanFlowValue(payload.file_format) || report.defaultFormat || allowedFormats[0] || 'pdf'
    )
      .trim()
      .toLowerCase();
    const format =
      allowedFormats.length === 0 || allowedFormats.includes(requestedFormat)
        ? requestedFormat
        : (report.defaultFormat?.trim().toLowerCase() || allowedFormats[0] || 'pdf');
    const [, flow] = await Promise.all([
      updateSession(session),
      ensurePugarchExternalReportFlow(company),
    ]);
    await generateAndDeliverReport(
      company,
      from,
      session,
      portalKey,
      comp.companyId,
      report.reportKey,
      report.title,
      format,
      flow,
      fromDate,
      toDate
    );
    return true;
  }

  const portals: ExternalUserContextResult[] = Array.isArray(session.data?.externalReportPortals)
    ? session.data.externalReportPortals
    : [];

  const getActivePortal = (): ExternalUserContextResult | undefined => {
    const key = session.data?.extReportPortalKey as ExternalPortalKey | undefined;
    return portals.find((p) => p.portalKey === key) || portals[0];
  };

  const getActiveCompany = (portal?: ExternalUserContextResult): ExternalPortalCompany | undefined => {
    if (!portal) return undefined;
    const compId = session.data?.extReportCompanyId as string | undefined;
    return (compId && portal.companies.find((c) => String(c.companyId) === String(compId))) || portal.companies[0];
  };

  const FILTER_LABELS: Record<string, string> = {
    type_id: 'Zone / Type',
    location_id: 'Location',
    cleaner_id: 'Cleaner',
    client_id: 'Client',
    site_id: 'Site',
    user_id: 'Employee',
    status_filter: 'Task Status',
    status: 'Attendance Status',
    review_filter: 'Review Status',
  };

  const STATIC_FILTER_FALLBACKS: Record<string, ExternalFilterOption[]> = {
    status_filter: [
      { id: 'completed', title: 'Completed', description: 'Completed cleaning tasks' },
      { id: 'ongoing', title: 'Ongoing', description: 'Tasks currently in progress' },
      { id: 'incomplete', title: 'Incomplete', description: 'Incomplete cleaning tasks' },
      { id: 'overdue', title: 'Overdue', description: 'Overdue cleaning tasks' },
    ],
    status: [
      { id: 'present', title: 'Present', description: 'Cleaners marked present' },
      { id: 'absent', title: 'Absent', description: 'Cleaners marked absent' },
    ],
    review_filter: [
      { id: 'reviewed', title: 'Reviewed', description: 'Reviewed locations only' },
      { id: 'unreviewed', title: 'Unreviewed', description: 'Unreviewed locations only' },
    ],
  };

  const formatFilterLabel = (key: string): string => {
    if (FILTER_LABELS[key]) return FILTER_LABELS[key];
    const clean = key.replace(/(_id|Id)$/i, '').replace(/[_-]+/g, ' ').trim();
    return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Filter';
  };

  const sendReportListForCompany = (
    portal: ExternalUserContextResult,
    comp: ExternalPortalCompany
  ): Promise<void> => sendReportListForCompanyHelper(company, from, session, portal, comp);

  const sendDateRangePrompt = async (report: ExternalReportDefinition): Promise<void> => {
    session.data = {
      ...(session.data || {}),
      extReportStep: 'select_date_range',
    };
    await updateSession(session);

    const flow = await ensurePugarchExternalReportFlow(company);
    const dateStep = getStep(flow, 'select_date_range');
    const dateMsg = fillPlaceholders(
      dateStep?.messageText?.trim() || 'Select a date range for *{{reportTitle}}*:',
      { reportTitle: report.title }
    );

    await sendWhatsAppButtons(
      company,
      from,
      dateMsg,
      [
        { id: 'ext_report_date_today', title: getButtonTitle(dateStep, 'ext_report_date_today', 'Today') },
        { id: 'ext_report_date_month', title: getButtonTitle(dateStep, 'ext_report_date_month', 'This Month') },
        { id: 'ext_report_date_custom', title: getButtonTitle(dateStep, 'ext_report_date_custom', 'Custom Date Range') },
      ],
      { includeComplianceFooter: false }
    );
  };

  const sendFormatPrompt = async (report: ExternalReportDefinition): Promise<void> => {
    session.data = {
      ...(session.data || {}),
      extReportStep: 'select_format',
    };
    await updateSession(session);

    const flow = await ensurePugarchExternalReportFlow(company);
    const fmtStep = getStep(flow, 'select_format');
    const fmtMsg = fillPlaceholders(
      fmtStep?.messageText?.trim() || 'Selected *{{reportTitle}}*.\nChoose file format:',
      { reportTitle: report.title }
    );

    const formats = (report.formats?.length ? report.formats : ['pdf', 'xlsx', 'csv']).slice(0, 3);
    await sendWhatsAppButtons(
      company,
      from,
      fmtMsg,
      formats.map((f) => ({
        id: `ext_report_fmt_${f}`,
        title: getButtonTitle(fmtStep, `ext_report_fmt_${f}`, f.toUpperCase()),
      })),
      { includeComplianceFooter: false }
    );
  };

  const sendFilterPage = async (
    filterKey: string,
    options: ExternalFilterOption[],
    pageIndex: number,
    report: ExternalReportDefinition
  ): Promise<void> => {
    const label = formatFilterLabel(filterKey);
    const filteredOptions = options.filter((opt) => String(opt.id).toLowerCase() !== 'all');
    const pageSize = 8;
    const offset = pageIndex * pageSize;
    const slice = filteredOptions.slice(offset, offset + pageSize);
    const hasMore = offset + pageSize < filteredOptions.length;

    const rows: Array<{ id: string; title: string; description?: string }> = [];
    const skipAllRow =
      filterKey === 'user_id' && isSingleEmployeeOnlyReport(report) && filteredOptions.length > 0;
    if (pageIndex === 0 && !skipAllRow) {
      const allTitle = `All (${label})`.slice(0, 24);
      rows.push({
        id: 'ext_report_flt_all',
        title: allTitle,
        description: `Include all permitted ${label.toLowerCase()} options`.slice(0, 72),
      });
    }
    for (const opt of slice) {
      rows.push({
        id: `ext_report_flt_${opt.id}`,
        title: String(opt.title || opt.id).slice(0, 24),
        description: (opt.description || '').slice(0, 72),
      });
    }
    if (hasMore) {
      rows.push({
        id: 'ext_report_flt_more',
        title: `More ${label} →`.slice(0, 24),
        description: `View remaining ${filteredOptions.length - (offset + pageSize)} options`,
      });
    }

    const pageSuffix = pageIndex > 0 ? ` (Page ${pageIndex + 1})` : '';
    const filterMsg =
      `📄 *Report:* ${report.title}\n` +
      `🔍 *Filter by:* ${label}${pageSuffix}\n\n` +
      `Please select an option below:`;

    await sendWhatsAppList(
      company,
      from,
      filterMsg,
      `Choose ${label}`.slice(0, 20),
      [{ title: `${label} Options`.slice(0, 24), rows }],
      { includeComplianceFooter: false }
    );
  };

  const promptNextFilterOrDateOrFormat = async (
    portal: ExternalUserContextResult,
    comp: ExternalPortalCompany,
    report: ExternalReportDefinition,
    startIdx: number
  ): Promise<void> => {
    const extraFilters = Array.isArray(report.extraFilters) ? report.extraFilters : [];
    const currentFilters = (session.data?.extReportFilters || {}) as Record<string, unknown>;

    for (let idx = startIdx; idx < extraFilters.length; idx++) {
      const filterKey = extraFilters[idx];
      let options = await lookupExternalFilterOptions(
        portal.portalKey,
        from,
        comp.companyId,
        filterKey,
        currentFilters
      );
      if (options.length === 0 && Object.keys(currentFilters).length === 0 && comp.filterOptions?.[filterKey]?.length) {
        options = comp.filterOptions[filterKey];
      }
      if (options.length === 0 && STATIC_FILTER_FALLBACKS[filterKey]?.length) {
        options = STATIC_FILTER_FALLBACKS[filterKey];
      }
      if (options.length > 0) {
        session.data = {
          ...(session.data || {}),
          extReportStep: 'select_filter',
          extReportFilterIndex: idx,
          extReportFilterPage: 0,
          extReportFilterOptions: options,
        };
        await updateSession(session);
        await sendFilterPage(filterKey, options, 0, report);
        return;
      }
    }

    if (report.requiresDateRange !== false) {
      await sendDateRangePrompt(report);
    } else {
      await sendFormatPrompt(report);
    }
  };

  // 1. User selected a portal (Saafai or FSM) via buttonId or text fallback
  const normalizedRaw = rawInput.trim().toLowerCase();
  const inferredPortalKey: ExternalPortalKey | null = buttonId?.startsWith('ext_report_portal_')
    ? (buttonId.replace('ext_report_portal_', '') as ExternalPortalKey)
    : (portals.length > 0 || session.data?.extReportStep === 'portal_prompt') && normalizedRaw.includes('saafai')
    ? 'saafai'
    : (portals.length > 0 || session.data?.extReportStep === 'portal_prompt') && normalizedRaw.includes('fsm')
    ? 'fsm'
    : null;

  if (inferredPortalKey) {
    const portalKey = inferredPortalKey;
    let portal = portals.find((p) => p.portalKey === portalKey);
    const flowCfg = (company as any)?.whatsappConfig?.reportFlowConfig;
    if (flowCfg?.enabled && flowCfg?.flowId) {
      try {
        if (!portal) {
          portal = await getCachedUserContext(portalKey, from);
        }
        const singleScreen = Boolean(flowCfg.singleScreen);
        const primePromise = portal?.found ? primeFlowContextCache(portalKey, from, portal) : Promise.resolve();
        const filterPrewarmPromise =
          portal?.found && (!singleScreen || portal.companies.length > 1)
            ? Promise.race([
                prewarmCompanyFilters(portalKey, from, portal.companies?.[0]).catch(() => {}),
                new Promise<void>((resolve) => setTimeout(resolve, 2000)),
              ])
            : Promise.resolve();
        const initialScreen = portal?.found
          ? await buildInitialFlowScreen(portalKey, from, portal, { singleScreen })
          : undefined;
        await Promise.all([
          primePromise,
          filterPrewarmPromise,
          sendWhatsAppFlow(
            company,
            from,
            {
              headerText: portalKey === 'fsm' ? 'FSM Reports' : 'Saafai Reports',
              bodyText: 'Tap below to configure filters and download your report.',
              flowId: flowCfg.flowId,
              flowCta: 'Download Report',
              flowToken: `${portalKey}:${from}`,
              mode: flowCfg.flowMode === 'published' ? 'published' : 'draft',
              singleScreen,
              initialScreen,
            },
            { includeComplianceFooter: false, skipComplianceLookup: true }
          ),
        ]);
        return true;
      } catch (flowErr: any) {
        console.error('⚠️ sendWhatsAppFlow failed on portal selection, falling back to list:', flowErr?.message || flowErr);
      }
    }
    if (!portal) {
      const refreshed = await lookupAllPugarchPortalsForPhone(from);
      portal = refreshed.find((p) => p.portalKey === portalKey);
      if (portal) {
        session.data = { ...(session.data || {}), externalReportPortals: refreshed };
      }
    }
    if (!portal || !portal.companies?.length) {
      await sendWhatsAppMessage(company, from, 'No permitted reports found for your number.');
      return true;
    }

    if (portal.companies.length > 1) {
      await sendCompanyListForPortal(company, from, session, portal);
      return true;
    }

    if (!portal.companies[0]?.reports?.length) {
      await sendWhatsAppMessage(company, from, 'No permitted reports found for your number.');
      return true;
    }
    await sendReportListForCompany(portal, portal.companies[0]);
    return true;
  }

  // 1b. User selected a company (when mapped to multiple companies)
  if (buttonId?.startsWith('ext_report_company_')) {
    const companyId = buttonId.replace('ext_report_company_', '');
    const portal = getActivePortal();
    const comp = portal?.companies.find((c) => String(c.companyId) === companyId);
    if (!portal || !comp || !comp.reports?.length) {
      await sendWhatsAppMessage(company, from, 'No permitted reports found for this company.');
      return true;
    }
    await sendReportListForCompany(portal, comp);
    return true;
  }

  // 2. User clicked "More Reports"
  if (buttonId === 'ext_report_more') {
    const portal = getActivePortal();
    const comp = getActiveCompany(portal);
    const reports = comp?.reports || [];
    const flow = await ensurePugarchExternalReportFlow(company);
    const listStep = getStep(flow, 'select_report');
    const buttonText = (listStep?.listConfig?.buttonText?.trim() || 'Choose Report').slice(0, 20);
    const rows = reports.slice(9, 19).map((r) => ({
      id: `ext_report_pick_${r.reportKey}`,
      title: r.title.slice(0, 24),
      description: (r.description || '').slice(0, 72),
    }));
    if (rows.length > 0) {
      await sendWhatsAppList(
        company,
        from,
        'More available reports:',
        buttonText,
        [{ title: 'More Reports', rows }],
        { includeComplianceFooter: false }
      );
    }
    return true;
  }

  // 3. User selected a report -> start dynamic filters (or Date Range / Format)
  if (buttonId?.startsWith('ext_report_pick_')) {
    const reportKey = buttonId.replace('ext_report_pick_', '');
    const portal = getActivePortal();
    const comp = getActiveCompany(portal);
    const report = comp?.reports.find((r) => r.reportKey === reportKey);
    if (!portal || !comp || !report) {
      await sendWhatsAppMessage(company, from, 'Report session expired. Send "Hi" to start again.');
      return true;
    }

    session.data = {
      ...(session.data || {}),
      extReportKey: reportKey,
      extReportFilters: {},
      extReportFilterIndex: 0,
      extReportFilterPage: 0,
      extReportFromDate: undefined,
      extReportToDate: undefined,
    };
    await updateSession(session);
    await promptNextFilterOrDateOrFormat(portal, comp, report, 0);
    return true;
  }

  // 3b. User paginated or picked a dynamic filter option
  if (buttonId === 'ext_report_flt_more' || buttonId?.startsWith('ext_report_flt_')) {
    const portal = getActivePortal();
    const comp = getActiveCompany(portal);
    const report = comp?.reports.find((r) => r.reportKey === session.data?.extReportKey);
    if (!portal || !comp || !report) {
      await sendWhatsAppMessage(company, from, 'Report session expired. Send "Hi" to start again.');
      return true;
    }

    const extraFilters = Array.isArray(report.extraFilters) ? report.extraFilters : [];
    const idx = Number(session.data?.extReportFilterIndex || 0);
    const filterKey = extraFilters[idx];
    const cachedOptions = (session.data?.extReportFilterOptions || []) as ExternalFilterOption[];

    if (buttonId === 'ext_report_flt_more' && filterKey) {
      const nextPage = Number(session.data?.extReportFilterPage || 0) + 1;
      session.data = { ...(session.data || {}), extReportFilterPage: nextPage };
      await updateSession(session);
      await sendFilterPage(filterKey, cachedOptions, nextPage, report);
      return true;
    }

    const selectedVal = buttonId.replace('ext_report_flt_', '');
    const currentFilters = { ...((session.data?.extReportFilters || {}) as Record<string, unknown>) };
    if (filterKey && selectedVal !== 'all') {
      currentFilters[filterKey] = selectedVal;
    }

    session.data = {
      ...(session.data || {}),
      extReportFilters: currentFilters,
      extReportFilterIndex: idx + 1,
      extReportFilterPage: 0,
    };
    await updateSession(session);
    await promptNextFilterOrDateOrFormat(portal, comp, report, idx + 1);
    return true;
  }

  // 4. User selected or typed a date range -> then prompt Format (PDF / Excel / CSV)
  if (
    buttonId?.startsWith('ext_report_date_') ||
    session.data?.extReportStep === 'select_date_range' ||
    session.data?.extReportStep === 'custom_date_prompt'
  ) {
    const portal = getActivePortal();
    const comp = getActiveCompany(portal);
    const report = comp?.reports.find((r) => r.reportKey === session.data?.extReportKey);
    if (!portal || !comp || !report) {
      await sendWhatsAppMessage(company, from, 'Report session expired. Send "Hi" to start again.');
      return true;
    }

    if (buttonId === 'ext_report_date_custom' || normalizedRaw === '3' || normalizedRaw === 'custom' || normalizedRaw === 'custom date range') {
      session.data = {
        ...(session.data || {}),
        extReportStep: 'custom_date_prompt',
      };
      await updateSession(session);
      const flow = await ensurePugarchExternalReportFlow(company);
      const customStep = getStep(flow, 'custom_date_prompt');
      const customMsg = fillPlaceholders(
        customStep?.messageText?.trim() ||
          'Please enter the custom date range for *{{reportTitle}}* in `YYYY-MM-DD to YYYY-MM-DD` format (e.g., `2026-11-01 to 2026-11-30`):',
        { reportTitle: report.title }
      );
      await sendWhatsAppMessage(company, from, customMsg);
      return true;
    }

    const now = new Date();
    let fromDate = '';
    let toDate = formatIsoDate(now);

    if (buttonId === 'ext_report_date_today' || normalizedRaw === 'today' || normalizedRaw === '1') {
      fromDate = toDate;
    } else if (buttonId === 'ext_report_date_7d') {
      const start = new Date(now);
      start.setDate(start.getDate() - 7);
      fromDate = formatIsoDate(start);
    } else if (buttonId === 'ext_report_date_month' || normalizedRaw === 'this month' || normalizedRaw === '2') {
      fromDate = getMonthStartIsoDate(now);
    } else {
      const match = rawInput.match(/(\d{4}-\d{2}-\d{2})\s*(?:to|-)\s*(\d{4}-\d{2}-\d{2})/i);
      if (!match) {
        await sendWhatsAppMessage(
          company,
          from,
          'Please tap one of the date buttons above or send dates as `YYYY-MM-DD to YYYY-MM-DD`.'
        );
        return true;
      }
      fromDate = match[1];
      toDate = match[2];
    }

    session.data = {
      ...(session.data || {}),
      extReportFromDate: fromDate,
      extReportToDate: toDate,
    };
    await updateSession(session);
    await sendFormatPrompt(report);
    return true;
  }

  // 5. User selected a format -> Generate & Deliver Report
  if (buttonId?.startsWith('ext_report_fmt_')) {
    const requestedFormat = buttonId.replace('ext_report_fmt_', '').trim().toLowerCase();
    const portal = getActivePortal();
    const comp = getActiveCompany(portal);
    const report = comp?.reports.find((r) => r.reportKey === session.data?.extReportKey);
    if (!portal || !comp || !report) {
      await sendWhatsAppMessage(company, from, 'Report session expired. Send "Hi" to start again.');
      return true;
    }

    const allowedFormats = Array.isArray(report.formats)
      ? report.formats.map((f) => String(f).trim().toLowerCase()).filter(Boolean)
      : [];
    const format =
      allowedFormats.length === 0 || allowedFormats.includes(requestedFormat)
        ? requestedFormat
        : (report.defaultFormat?.trim().toLowerCase() || allowedFormats[0] || 'pdf');

    const flow = await ensurePugarchExternalReportFlow(company);
    await generateAndDeliverReport(
      company,
      from,
      session,
      portal.portalKey,
      comp.companyId,
      report.reportKey,
      report.title,
      format,
      flow,
      session.data?.extReportFromDate as string | undefined,
      session.data?.extReportToDate as string | undefined
    );
    return true;
  }

  return false;
}
