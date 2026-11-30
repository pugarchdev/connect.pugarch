export type TemplateStatus = "APPROVED" | "PENDING" | "REJECTED";
export type TemplateCategory = "UTILITY" | "AUTHENTICATION" | "MARKETING";

export interface WhatsAppTemplateButton {
  type: "QUICK_REPLY" | "URL" | "PHONE";
  text: string;
  value: string;
}

export interface WhatsAppTemplate {
  _id: string;
  companyId: string;
  name: string;
  language: string;
  category: TemplateCategory;
  status: TemplateStatus;
  header?: {
    type: string | null;
    content: string;
  };
  body: {
    text: string;
    variables: number;
    sampleValues?: string[];
  };
  footer?: string;
  buttons: WhatsAppTemplateButton[];
  lastSyncedAt?: string;
  updatedAt?: string;
  mapping?: Record<string, string>;
}

export interface TemplateListResponse {
  success: boolean;
  data: WhatsAppTemplate[];
  pagination?: {
    page: number;
    limit: number;
    total: number;
    pages: number;
  };
}

export type TemplateValidationState = "READY" | "MISSING_MAPPING" | "NOT_APPROVED";

export interface SendTemplatePayload {
  companyId: string;
  to: string;
  templateName: string;
  parameters: string[];
  language: string;
}

export interface ProvisionTemplatePayload {
  companyId: string;
  language?: string;
  includeOtp?: boolean;
  includeMedia?: boolean;
  dryRun?: boolean;
  dashboardUrl?: string;
}

export interface ProvisionItemResult {
  name: string;
  language: string;
  category: string;
  status: "CREATED" | "SKIPPED_EXISTS" | "SKIPPED_NO_SAMPLE" | "DRY_RUN" | "FAILED";
  metaStatus?: string;
  metaTemplateId?: string;
  reason?: string;
}

export interface ProvisionTemplateResult {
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
  syncResult?: {
    fetchedCount: number;
    upsertedCount: number;
    deactivatedCount: number;
    autoMappedCount: number;
  };
}

export interface ProvisionTemplateResponse {
  success: boolean;
  data: ProvisionTemplateResult;
  message?: string;
}
