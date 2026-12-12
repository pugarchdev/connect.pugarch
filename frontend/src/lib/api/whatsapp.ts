import { apiClient } from "./client";

export interface MetaFlowSummary {
  id: string;
  name: string;
  status: string;
  categories?: string[];
  validation_errors?: any[];
  endpoint_uri?: string;
}

export interface PublishReportFlowPayload {
  flowType?: "report" | "grievance";
  flowName?: string;
  endpointUri?: string;
  publish?: boolean;
  flowId?: string;
  singleScreen?: boolean;
  forceNew?: boolean;
}

export const whatsappAPI = {
  getConfig: async (companyId: string): Promise<any> =>
    apiClient.get(`/whatsapp-config/company/${companyId}`),

  updateConfig: async (configId: string, payload: Record<string, any>): Promise<any> =>
    apiClient.put(
      `/whatsapp-config/${configId}`,
      payload,
      payload.autoProvisionTemplates ? { timeout: 120000 } : undefined,
    ),

  saveConfig: async (payload: Record<string, any>): Promise<any> =>
    apiClient.post(
      `/whatsapp-config`,
      payload,
      payload.autoProvisionTemplates ? { timeout: 120000 } : undefined,
    ),

  registerFlowKey: async (configId: string, regenerate = false): Promise<any> =>
    apiClient.post(`/whatsapp-config/${configId}/register-flow-key`, { regenerate }),

  listReportFlows: async (
    configId: string,
  ): Promise<{ success: boolean; data: MetaFlowSummary[] }> =>
    apiClient.get(`/whatsapp-config/${configId}/report-flows`),

  publishReportFlow: async (
    configId: string,
    payload: PublishReportFlowPayload = {},
  ): Promise<any> =>
    apiClient.post(`/whatsapp-config/${configId}/report-flow/publish`, payload, {
      timeout: 60000,
    }),
};
