import axios from 'axios';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import Company from '../models/Company';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import { logger } from '../config/logger';
import { META_GRIEVANCE_TEMPLATE_VARIABLE_COUNT } from '../constants/metaGrievanceTemplates';
import { syncTemplatesForCompany } from './whatsappTemplateSyncService';

const GRAPH_VERSION = 'v19.0';
const DEFAULT_LANGUAGE = 'en';

export interface ProvisionTemplateOptions {
  language?: string;
  includeOtp?: boolean;
  includeMedia?: boolean;
  dryRun?: boolean;
  dashboardUrl?: string;
  sampleImagePath?: string;
  sampleDocumentPath?: string;
  sampleVideoPath?: string;
}

export interface ProvisionItemResult {
  name: string;
  language: string;
  category: string;
  status: 'CREATED' | 'SKIPPED_EXISTS' | 'SKIPPED_NO_SAMPLE' | 'DRY_RUN' | 'FAILED';
  metaStatus?: string;
  metaTemplateId?: string;
  reason?: string;
}

export interface ProvisionResult {
  companyId: string;
  companyName: string;
  businessAccountId: string;
  dryRun: boolean;
  summary: {
    created: number;
    skipped: number;
    failed: number;
  };
  results: ProvisionItemResult[];
  syncResult?: any;
}

interface TextTemplateSpec {
  name: string;
  category: 'UTILITY' | 'AUTHENTICATION';
  headerText?: string;
  bodyText: string;
  sampleValues: string[];
  footerText: string;
  button?: { text: string; url: string };
}

interface MediaTemplateSpec {
  name: string;
  format: 'IMAGE' | 'DOCUMENT' | 'VIDEO';
  mimeType: string;
  samplePath?: string;
  bodyText: string;
  sampleValues: string[];
  footerText: string;
}

function resolveBrandLabels(company: any): { headerBrand: string; footerBrand: string; dashboardUrl: string } {
  const rawName = String(company?.branding?.brandTitle || company?.name || 'PugArch Connect').trim();
  const headerBrand = rawName.length <= 60 ? rawName : rawName.slice(0, 57) + '...';
  const footerBrand = rawName.length <= 60 ? rawName : rawName.slice(0, 57) + '...';
  const envUrl = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  const isPublicHttps = envUrl.startsWith('https://') && !/localhost|127\.0\.0\.1/i.test(envUrl);
  const dashboardUrl = isPublicHttps ? `${envUrl}/` : 'https://connect.pugarch.in/';
  return { headerBrand, footerBrand, dashboardUrl };
}

function buildTextTemplateSpecs(brand: { headerBrand: string; footerBrand: string; dashboardUrl: string }, includeOtp: boolean): TextTemplateSpec[] {
  const specs: TextTemplateSpec[] = [
    {
      name: 'grievance_received_admin_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        '*New grievance received*',
        '',
        'Hello {{1}},',
        '',
        'A new grievance has been submitted.',
        '',
        '*Reference ID*: {{2}}',
        '*Citizen Name*: {{3}}',
        '*Department*: {{4}}',
        '*Office/Team*: {{5}}',
        '*Grievance Summary*: {{6}}',
        '*Received On*: {{7}}',
        '',
        '*Please review this grievance promptly.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Rajesh Sharma',
        'GRV000101',
        'Amit Verma',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        '30 Nov 2026, 12:30 PM'
      ],
      footerText: 'Type STOP to Unsubscribe.',
      button: { text: 'Access Dashboard', url: brand.dashboardUrl }
    },
    {
      name: 'grievance_assigned_admin_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        'Hello {{1}},',
        '',
        'A grievance has been assigned to you.',
        '',
        '*Reference ID*: {{2}}',
        '*Citizen Name*: {{3}}',
        '*Department*: {{4}}',
        '*Office/Team*: {{5}}',
        '*Grievance Summary*: {{6}}',
        '*Assigned By*: {{7}}',
        '*Assigned On*: {{8}}',
        '*Remarks*: {{9}}',
        '',
        '*Please investigate and take required action.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Priya Nair',
        'GRV000101',
        'Amit Verma',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        'Rajesh Sharma',
        '30 Nov 2026, 01:00 PM',
        'Please check device sync logs.'
      ],
      footerText: 'Type STOP to Unsubscribe.',
      button: { text: 'Access Dashboard', url: brand.dashboardUrl }
    },
    {
      name: 'grievance_reassigned_admin_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        'Hello {{1}},',
        '',
        'A grievance has been reassigned to you.',
        '',
        '*Reference ID*: {{2}}',
        '*Citizen Name*: {{3}}',
        '*Previously Assigned Department*: {{4}}',
        '*Previously Assigned Office*: {{5}}',
        '*Grievance Summary*: {{6}}',
        '*Submitted On*: {{7}}',
        '*Reassigned By*: {{8}}',
        '*Reassignment Note*: {{9}}',
        '*Reassigned On*: {{10}}',
        '*Reassigned Department*: {{11}}',
        '*Reassigned Office*: {{12}}',
        '',
        '*Please review and take necessary action.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Suresh Patil',
        'GRV000101',
        'Amit Verma',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        '30 Nov 2026, 12:30 PM',
        'Priya Nair',
        'Requires backend API log inspection.',
        '30 Nov 2026, 02:15 PM',
        'Backend Engineering',
        'API Team'
      ],
      footerText: 'Type STOP to Unsubscribe.',
      button: { text: 'Access Dashboard', url: brand.dashboardUrl }
    },
    {
      name: 'grievance_reverted_company_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        'Hello {{1}},',
        '',
        'A grievance has been reverted for reassignment.',
        '',
        '*Reference ID*: {{2}}',
        '*Citizen Name*: {{3}}',
        '*Department*: {{4}}',
        '*Office/Team*: {{5}}',
        '*Grievance Summary*: {{6}}',
        '*Reverted By*: {{7}}',
        '*Revert Reason*: {{8}}',
        '*Reverted On*: {{9}}',
        '',
        '*Please review and reassign the grievance.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Rajesh Sharma',
        'GRV000101',
        'Amit Verma',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        'Suresh Patil',
        'Issue belongs to field device configuration.',
        '30 Nov 2026, 03:00 PM'
      ],
      footerText: 'Type STOP to Unsubscribe.',
      button: { text: 'Access Dashboard', url: brand.dashboardUrl }
    },
    {
      name: 'grievance_reminder_admin_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        'Hello {{1}},',
        '',
        'A reminder has been issued for this pending grievance. Please update the status or resolve it promptly.',
        '',
        '*Reference ID*: {{2}}',
        '*Citizen Name*: {{3}}',
        '*Department*: {{4}}',
        '*Office/Team*: {{5}}',
        '*Grievance Summary*: {{6}}',
        '*Reminder Remarks*: {{7}}',
        '*Submitted On*: {{8}}',
        '',
        '*Please review immediately and take necessary action.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Priya Nair',
        'GRV000101',
        'Amit Verma',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        'Pending beyond SLA target.',
        '29 Nov 2026, 12:30 PM'
      ],
      footerText: 'Type STOP to Unsubscribe.',
      button: { text: 'Access Dashboard', url: brand.dashboardUrl }
    },
    {
      name: 'grievance_status_inprogress_citizen_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        'Hello {{1}},',
        '',
        'Your grievance status has been updated.',
        '',
        '*Reference ID*: {{2}}',
        '*Department*: {{3}}',
        '*Office/Team*: {{4}}',
        '*Grievance Summary*: {{5}}',
        '*Status*: _In Progress_',
        '*In Progress By*: {{6}}',
        '*In Progress On*: {{7}}',
        '*Remarks*: {{8}}',
        '',
        '*This message is regarding your registered grievance.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Amit Verma',
        'GRV000101',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        'Priya Nair',
        '30 Nov 2026, 02:30 PM',
        'Our engineering team is investigating the sync logs.'
      ],
      footerText: 'Type STOP to Unsubscribe.'
    },
    {
      name: 'grievance_status_resolved_citizen_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        'Hello {{1}},',
        '',
        'Your grievance status has been updated.',
        '',
        '*Reference ID*: {{2}}',
        '*Department*: {{3}}',
        '*Office/Team*: {{4}}',
        '*Grievance Summary*: {{5}}',
        '*Status*: _Resolved_',
        '*Resolved By*: {{6}}',
        '*Resolved On*: {{7}}',
        '*Remarks*: {{8}}',
        '',
        '*This message is regarding your registered grievance.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Amit Verma',
        'GRV000101',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        'Priya Nair',
        '30 Nov 2026, 05:00 PM',
        'Permissions refreshed and mobile sync verified.'
      ],
      footerText: 'Type STOP to Unsubscribe.'
    },
    {
      name: 'grievance_status_rejected_citizen_v2',
      category: 'UTILITY',
      headerText: brand.headerBrand,
      bodyText: [
        'Hello {{1}},',
        '',
        'Your grievance status has been updated.',
        '',
        '*Reference ID*: {{2}}',
        '*Department*: {{3}}',
        '*Office/Team*: {{4}}',
        '*Grievance Summary*: {{5}}',
        '*Status*: _Rejected_',
        '*Rejected By*: {{6}}',
        '*Rejected On*: {{7}}',
        '*Remarks*: {{8}}',
        '',
        '*This message is regarding your registered grievance.*',
        `*${brand.footerBrand}*`
      ].join('\n'),
      sampleValues: [
        'Amit Verma',
        'GRV000101',
        'Technical Support',
        'FSM Operations',
        'Unable to sync daily report from mobile app.',
        'Priya Nair',
        '30 Nov 2026, 05:00 PM',
        'Duplicate request already resolved under GRV000099.'
      ],
      footerText: 'Type STOP to Unsubscribe.'
    }
  ];

  if (includeOtp) {
    specs.push({
      name: 'number_admin_v1_',
      category: 'UTILITY',
      bodyText: 'Your verification code is {{1}}. For your security, do not share this code with anyone.',
      sampleValues: ['482910'],
      footerText: brand.footerBrand
    });
  }

  return specs;
}

function buildMediaTemplateSpecs(
  brand: { headerBrand: string; footerBrand: string },
  options: ProvisionTemplateOptions
): MediaTemplateSpec[] {
  const repoRoot = path.resolve(__dirname, '../../../');
  const defaultImage = path.join(repoRoot, 'frontend', 'public', 'assets', 'sahaj.png');
  const defaultDoc = path.join(repoRoot, 'docs', 'PugArch_Connect_Portal_Documentation.pdf');

  const resolveExisting = (customPath?: string, fallbackPath?: string): string | undefined => {
    if (customPath && fs.existsSync(customPath)) return customPath;
    if (fallbackPath && fs.existsSync(fallbackPath)) return fallbackPath;
    return undefined;
  };

  return [
    {
      name: 'media_image_v1',
      format: 'IMAGE',
      mimeType: 'image/png',
      samplePath: resolveExisting(options.sampleImagePath, defaultImage),
      bodyText: `*${brand.headerBrand}*\n\nHello {{1}},\n\n*Please review the attached image.*\n\nThis message is regarding your grievance update.`,
      sampleValues: ['Amit Verma'],
      footerText: brand.footerBrand
    },
    {
      name: 'media_document_v1',
      format: 'DOCUMENT',
      mimeType: 'application/pdf',
      samplePath: resolveExisting(options.sampleDocumentPath, defaultDoc),
      bodyText: `*${brand.headerBrand}*\n\nHello {{1}},\n\n*Please review the attached document.*\n\nThis message is regarding your grievance update.`,
      sampleValues: ['Amit Verma'],
      footerText: brand.footerBrand
    },
    {
      name: 'media_video_v1',
      format: 'VIDEO',
      mimeType: 'video/mp4',
      samplePath: resolveExisting(options.sampleVideoPath, process.env.TEMPLATE_SAMPLE_VIDEO_PATH),
      bodyText: `*${brand.headerBrand}*\n\nHello {{1}},\n\n*Please review the attached video.*\n\nThis message is regarding your grievance update.`,
      sampleValues: ['Amit Verma'],
      footerText: brand.footerBrand
    }
  ];
}

function validateSpecSamples(name: string, sampleValues: string[]): void {
  const expected = META_GRIEVANCE_TEMPLATE_VARIABLE_COUNT[name];
  if (typeof expected === 'number' && sampleValues.length !== expected) {
    throw new Error(`Template ${name} sample count (${sampleValues.length}) does not match expected (${expected}).`);
  }
}

function buildTextComponents(spec: TextTemplateSpec): any[] {
  const components: any[] = [];
  if (spec.headerText) {
    components.push({
      type: 'HEADER',
      format: 'TEXT',
      text: spec.headerText.slice(0, 60)
    });
  }
  components.push({
    type: 'BODY',
    text: spec.bodyText,
    example: {
      body_text: [spec.sampleValues]
    }
  });
  if (spec.footerText) {
    components.push({
      type: 'FOOTER',
      text: spec.footerText.slice(0, 60)
    });
  }
  if (spec.button) {
    components.push({
      type: 'BUTTONS',
      buttons: [
        {
          type: 'URL',
          text: spec.button.text.slice(0, 25),
          url: spec.button.url
        }
      ]
    });
  }
  return components;
}

async function fetchExistingMetaTemplates(
  wabaId: string,
  accessToken: string
): Promise<Map<string, { id: string; status: string }>> {
  const existing = new Map<string, { id: string; status: string }>();
  let nextUrl: string | null = `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/message_templates?limit=200`;

  while (nextUrl) {
    const response: any = await axios.get(nextUrl, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    const batch = response.data?.data || [];
    for (const item of batch) {
      const key = `${String(item.name || '').trim()}::${String(item.language || '').trim()}`;
      existing.set(key, { id: String(item.id || ''), status: String(item.status || '') });
    }
    nextUrl = response.data?.paging?.next || null;
  }

  return existing;
}

async function resolveMetaAppId(accessToken: string): Promise<string | null> {
  try {
    const response = await axios.get(`https://graph.facebook.com/${GRAPH_VERSION}/app`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    return response.data?.id ? String(response.data.id) : null;
  } catch (err: any) {
    logger.warn('Could not resolve Meta App ID for media header upload', {
      error: err?.response?.data?.error?.message || err.message
    });
    return null;
  }
}

async function uploadSampleMediaForTemplate(
  appId: string,
  accessToken: string,
  filePath: string,
  mimeType: string
): Promise<string> {
  const fileBuffer = fs.readFileSync(filePath);
  const startRes = await axios.post(
    `https://graph.facebook.com/${GRAPH_VERSION}/${appId}/uploads`,
    null,
    {
      params: {
        file_length: fileBuffer.length,
        file_type: mimeType,
        access_token: accessToken
      }
    }
  );

  const uploadSessionId = startRes.data?.id;
  if (!uploadSessionId) {
    throw new Error('Meta Resumable Upload API did not return an upload session id.');
  }

  const uploadRes = await axios.post(
    `https://graph.facebook.com/${GRAPH_VERSION}/${uploadSessionId}`,
    fileBuffer,
    {
      headers: {
        Authorization: `OAuth ${accessToken}`,
        file_offset: '0',
        'Content-Type': mimeType
      },
      maxBodyLength: Infinity
    }
  );

  const handle = uploadRes.data?.h;
  if (!handle) {
    throw new Error('Meta Resumable Upload API did not return a header handle.');
  }
  return String(handle);
}

async function submitTemplateToMeta(
  wabaId: string,
  accessToken: string,
  payload: { name: string; language: string; category: string; components: any[] }
): Promise<{ id?: string; status?: string }> {
  const response = await axios.post(
    `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/message_templates`,
    payload,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      }
    }
  );
  return {
    id: response.data?.id ? String(response.data.id) : undefined,
    status: response.data?.status ? String(response.data.status) : 'PENDING'
  };
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]);
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length || 1);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * Provision standard Meta WhatsApp templates for a company via Meta Graph API,
 * skipping any templates already present on the WABA, then syncing to MongoDB.
 */
export async function provisionDefaultTemplatesForCompany(
  companyIdentifier: string | mongoose.Types.ObjectId,
  options: ProvisionTemplateOptions = {}
): Promise<ProvisionResult> {
  const company = mongoose.Types.ObjectId.isValid(String(companyIdentifier))
    ? await Company.findById(companyIdentifier).lean()
    : await Company.findOne({ companyId: String(companyIdentifier).trim() }).lean();

  if (!company) {
    throw new Error(`Company not found: ${companyIdentifier}`);
  }

  const config = await CompanyWhatsAppConfig.findOne({ companyId: company._id, isActive: true }).lean();
  if (!config?.businessAccountId || !config?.accessToken) {
    throw new Error(`Active WhatsApp config (businessAccountId/accessToken) missing for ${company.name}`);
  }

  const language = String(options.language || DEFAULT_LANGUAGE).trim() || DEFAULT_LANGUAGE;
  const includeOtp = Boolean(options.includeOtp);
  const includeMedia = options.includeMedia !== false;
  const dryRun = Boolean(options.dryRun);

  const brand = resolveBrandLabels(company);
  if (options.dashboardUrl) {
    brand.dashboardUrl = options.dashboardUrl;
  }

  const existing = await fetchExistingMetaTemplates(config.businessAccountId, config.accessToken);
  const textSpecs = buildTextTemplateSpecs(brand, includeOtp);

  const textResults = await runWithConcurrency(textSpecs, 4, async (spec): Promise<ProvisionItemResult> => {
    validateSpecSamples(spec.name, spec.sampleValues);
    const key = `${spec.name}::${language}`;
    const already = existing.get(key);
    if (already) {
      return {
        name: spec.name,
        language,
        category: spec.category,
        status: 'SKIPPED_EXISTS',
        metaStatus: already.status,
        metaTemplateId: already.id
      };
    }

    if (dryRun) {
      return { name: spec.name, language, category: spec.category, status: 'DRY_RUN' };
    }

    try {
      const created = await submitTemplateToMeta(config.businessAccountId, config.accessToken, {
        name: spec.name,
        language,
        category: spec.category,
        components: buildTextComponents(spec)
      });
      return {
        name: spec.name,
        language,
        category: spec.category,
        status: 'CREATED',
        metaStatus: created.status,
        metaTemplateId: created.id
      };
    } catch (err: any) {
      const metaErr = err?.response?.data?.error;
      const reason = metaErr?.error_user_msg || metaErr?.message || err.message;
      return {
        name: spec.name,
        language,
        category: spec.category,
        status: 'FAILED',
        reason
      };
    }
  });

  let mediaResults: ProvisionItemResult[] = [];
  if (includeMedia) {
    const mediaSpecs = buildMediaTemplateSpecs(brand, options);
    const appId = dryRun ? null : await resolveMetaAppId(config.accessToken);

    mediaResults = await runWithConcurrency(mediaSpecs, 3, async (spec): Promise<ProvisionItemResult> => {
      validateSpecSamples(spec.name, spec.sampleValues);
      const key = `${spec.name}::${language}`;
      const already = existing.get(key);
      if (already) {
        return {
          name: spec.name,
          language,
          category: 'UTILITY',
          status: 'SKIPPED_EXISTS',
          metaStatus: already.status,
          metaTemplateId: already.id
        };
      }

      if (!spec.samplePath) {
        return {
          name: spec.name,
          language,
          category: 'UTILITY',
          status: 'SKIPPED_NO_SAMPLE',
          reason: `No sample ${spec.format.toLowerCase()} file found on disk`
        };
      }

      if (dryRun) {
        return { name: spec.name, language, category: 'UTILITY', status: 'DRY_RUN' };
      }

      if (!appId) {
        return {
          name: spec.name,
          language,
          category: 'UTILITY',
          status: 'FAILED',
          reason: 'Unable to resolve Meta App ID for resumable media upload'
        };
      }

      try {
        const handle = await uploadSampleMediaForTemplate(appId, config.accessToken, spec.samplePath, spec.mimeType);
        const created = await submitTemplateToMeta(config.businessAccountId, config.accessToken, {
          name: spec.name,
          language,
          category: 'UTILITY',
          components: [
            {
              type: 'HEADER',
              format: spec.format,
              example: { header_handle: [handle] }
            },
            {
              type: 'BODY',
              text: spec.bodyText,
              example: { body_text: [spec.sampleValues] }
            },
            {
              type: 'FOOTER',
              text: spec.footerText.slice(0, 60)
            }
          ]
        });
        return {
          name: spec.name,
          language,
          category: 'UTILITY',
          status: 'CREATED',
          metaStatus: created.status,
          metaTemplateId: created.id
        };
      } catch (err: any) {
        const metaErr = err?.response?.data?.error;
        const reason = metaErr?.error_user_msg || metaErr?.message || err.message;
        return {
          name: spec.name,
          language,
          category: 'UTILITY',
          status: 'FAILED',
          reason
        };
      }
    });
  }

  const results = [...textResults, ...mediaResults];

  let syncResult: any;
  if (!dryRun) {
    syncResult = await syncTemplatesForCompany(company._id as mongoose.Types.ObjectId);
  }

  const summary = results.reduce(
    (acc, item) => {
      if (item.status === 'CREATED') acc.created += 1;
      else if (item.status === 'FAILED') acc.failed += 1;
      else acc.skipped += 1;
      return acc;
    },
    { created: 0, skipped: 0, failed: 0 }
  );

  return {
    companyId: String(company._id),
    companyName: company.name,
    businessAccountId: config.businessAccountId,
    dryRun,
    summary,
    results,
    syncResult
  };
}
