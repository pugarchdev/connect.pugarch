import { apiClient } from "./client";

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
};
