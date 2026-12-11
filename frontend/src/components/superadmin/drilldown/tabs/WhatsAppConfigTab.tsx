"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  RefreshCw,
  Smartphone,
  ShieldCheck,
  Key,
  Settings,
  MessageSquare,
  AlertCircle,
  Eye,
  EyeOff,
  Copy,
  Check,
  UploadCloud,
  CheckCircle2,
  Clock,
  XCircle,
} from "lucide-react";
import { useWhatsappConfig } from "@/lib/query/useWhatsappConfig";
import { useCachedQuery, useQueryCache } from "@/lib/query/cache";
import { templateAPI } from "@/lib/api/template";
import { MetaFlowSummary, whatsappAPI } from "@/lib/api/whatsapp";
import toast from "react-hot-toast";
import LoadingSpinner from "@/components/ui/LoadingSpinner";
import TemplateFilters from "@/components/templates/TemplateFilters";
import TemplateTable from "@/components/templates/TemplateTable";
import TemplateDrawer from "@/components/templates/TemplateDrawer";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ProvisionTemplateResult, WhatsAppTemplate } from "@/types/whatsappTemplate";

interface WhatsAppConfigTabProps {
  companyId: string;
}

const WhatsAppConfigTab: React.FC<WhatsAppConfigTabProps> = ({ companyId }) => {
  const { data: config, isLoading: loadingConfig, refetch: refetchConfig } = useWhatsappConfig(companyId);
  const { invalidate } = useQueryCache();

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [language, setLanguage] = useState("");
  const [category, setCategory] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState<WhatsAppTemplate | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [savingMapping, setSavingMapping] = useState(false);
  const [sendingTemplate, setSendingTemplate] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [editingConfig, setEditingConfig] = useState(false);
  const [autoProvisionOnSave, setAutoProvisionOnSave] = useState(true);
  const [isProvisionOpen, setIsProvisionOpen] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [provisionLanguage, setProvisionLanguage] = useState("en");
  const [provisionIncludeMedia, setProvisionIncludeMedia] = useState(true);
  const [provisionIncludeOtp, setProvisionIncludeOtp] = useState(false);
  const [provisionDashboardUrl, setProvisionDashboardUrl] = useState("");
  const [provisionResult, setProvisionResult] = useState<ProvisionTemplateResult | null>(null);
  const [configForm, setConfigForm] = useState({
    phoneNumber: "",
    displayPhoneNumber: "",
    phoneNumberId: "",
    businessAccountId: "",
    accessToken: "",
    verifyToken: "",
    webhookSecret: "",
    reportFlowEnabled: false,
    reportFlowId: "",
    reportFlowName: "",
    reportFlowMode: "draft" as "draft" | "published",
    reportFlowSingleScreen: false,
  });
  const [registeringFlowKey, setRegisteringFlowKey] = useState(false);
  const [savingFlowConfig, setSavingFlowConfig] = useState(false);
  const [metaFlows, setMetaFlows] = useState<MetaFlowSummary[]>([]);
  const [loadingMetaFlows, setLoadingMetaFlows] = useState(false);
  const [publishingReportFlow, setPublishingReportFlow] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [showToken, setShowToken] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const copyToClipboard = useCallback(async (value: string, fieldKey: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(fieldKey);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // fallback for older browsers
      const el = document.createElement("textarea");
      el.value = value;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
      setCopiedField(fieldKey);
      setTimeout(() => setCopiedField(null), 2000);
    }
  }, []);

  useEffect(() => {
    if (!config) return;
    setConfigForm({
      phoneNumber: config.phoneNumber || "",
      displayPhoneNumber: config.displayPhoneNumber || "",
      phoneNumberId: config.phoneNumberId || "",
      businessAccountId: config.businessAccountId || config.wabaId || "",
      accessToken: config.accessToken || "",
      verifyToken: config.verifyToken || "",
      webhookSecret: config.webhookSecret || "",
      reportFlowEnabled: Boolean(config.reportFlowConfig?.enabled),
      reportFlowId: config.reportFlowConfig?.flowId || "",
      reportFlowName: config.reportFlowConfig?.flowName || "",
      reportFlowMode: config.reportFlowConfig?.flowMode === "published" ? "published" : "draft",
      reportFlowSingleScreen: Boolean(config.reportFlowConfig?.singleScreen),
    });
  }, [config]);

  const {
    data: templatesResponse,
    isLoading: loadingTemplates,
    error: templatesError,
  } = useCachedQuery({
    queryKey: [
      "whatsapp-templates",
      companyId,
      search,
      status,
      language,
      category,
      refreshTick,
    ],
    queryFn: () =>
      templateAPI.getTemplates({
        companyId,
        search: search || undefined,
        status: status || undefined,
        language: language || undefined,
        category: category || undefined,
      }),
    staleTime: 60 * 1000,
    enabled: Boolean(companyId),
  });

  const templates = useMemo(() => templatesResponse?.data ?? [], [templatesResponse?.data]);
  const templateStats = useMemo(() => {
    let approved = 0;
    let pending = 0;
    let rejected = 0;
    for (const t of templates) {
      if (t.status === "APPROVED") approved += 1;
      else if (t.status === "PENDING") pending += 1;
      else if (t.status === "REJECTED") rejected += 1;
    }
    return { approved, pending, rejected, total: templates.length };
  }, [templates]);
  const languages = useMemo(
    () => Array.from(new Set(templates.map((template) => template.language))),
    [templates],
  );
  const categories = useMemo(() => {
    const fromTemplates = templates.map((template) => template.category);
    // Ensure standard Meta categories are always available for filtering
    return Array.from(new Set([...fromTemplates, "UTILITY", "MARKETING", "AUTHENTICATION"]));
  }, [templates]);

  const triggerRefresh = () => setRefreshTick((prev) => prev + 1);

  const handleSync = async () => {
    try {
      setSyncing(true);
      await templateAPI.syncTemplates(companyId);
      triggerRefresh();
      toast.success("Templates synced from Meta successfully");
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Failed to sync templates");
    } finally {
      setSyncing(false);
    }
  };

  const handleProvisionTemplates = async (dryRun: boolean) => {
    try {
      setProvisioning(true);
      const res = await templateAPI.provisionTemplates({
        companyId,
        language: provisionLanguage,
        includeMedia: provisionIncludeMedia,
        includeOtp: provisionIncludeOtp,
        dryRun,
        ...(provisionDashboardUrl.trim() ? { dashboardUrl: provisionDashboardUrl.trim() } : {}),
      });
      if (res?.data) {
        setProvisionResult(res.data);
        const { created, skipped, failed } = res.data.summary;
        if (dryRun) {
          toast.success(`Dry run complete: ${skipped} ready to review`);
        } else {
          triggerRefresh();
          if (failed > 0) {
            toast.error(`Submitted ${created} template(s), ${skipped} skipped, ${failed} failed`);
          } else {
            toast.success(`Submitted ${created} template(s) to Meta for review (${skipped} skipped)`);
          }
        }
      }
    } catch (error: any) {
      toast.error(error?.response?.data?.message || error?.message || "Failed to provision Meta templates");
    } finally {
      setProvisioning(false);
    }
  };

  const handleSaveMapping = async (
    templateName: string,
    mappings: Record<string, string>,
  ) => {
    try {
      setSavingMapping(true);
      await templateAPI.saveMapping({ companyId, templateName, mappings });
      triggerRefresh();
      setSelectedTemplate((prev) =>
        prev ? { ...prev, mapping: mappings } : prev,
      );
      toast.success("Template mapping saved");
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Failed to save template mapping");
    } finally {
      setSavingMapping(false);
    }
  };

  const handleSaveConfig = async () => {
    if (!config?._id && !creatingNew) {
      toast.error("Configuration ID missing");
      return;
    }

    try {
      setSavingConfig(true);
      const payload = {
        companyId, // Ensure companyId is included for new configs
        phoneNumber: configForm.phoneNumber.trim(),
        displayPhoneNumber: configForm.displayPhoneNumber.trim(),
        phoneNumberId: configForm.phoneNumberId.trim(),
        businessAccountId: configForm.businessAccountId.trim(),
        wabaId: configForm.businessAccountId.trim(),
        accessToken: configForm.accessToken.trim(),
        verifyToken: configForm.verifyToken.trim(),
        webhookSecret: configForm.webhookSecret.trim(),
        reportFlowConfig: {
          enabled: configForm.reportFlowEnabled,
          flowId: configForm.reportFlowId.trim(),
          ...(configForm.reportFlowName.trim() ? { flowName: configForm.reportFlowName.trim() } : {}),
          flowMode: configForm.reportFlowMode,
          singleScreen: configForm.reportFlowSingleScreen,
        },
        autoProvisionTemplates: autoProvisionOnSave,
        provisionOptions: {
          language: provisionLanguage,
          includeMedia: provisionIncludeMedia,
          includeOtp: provisionIncludeOtp,
        },
      };

      const wasCreatingNew = creatingNew;
      let response;
      if (wasCreatingNew) {
        response = await whatsappAPI.saveConfig(payload);
        setCreatingNew(false);
      } else {
        response = await whatsappAPI.updateConfig(config!._id, payload);
      }

      setEditingConfig(false);
      toast.success(response?.message || `WhatsApp configuration ${wasCreatingNew ? "created" : "updated"}`);

      const tp = response?.templateProvisioning;
      if (tp?.attempted) {
        if (tp.success && tp.data) {
          setProvisionResult(tp.data);
          const { created, skipped, failed } = tp.data.summary;
          if (failed > 0) {
            toast.error(`Auto-provision: ${created} submitted, ${skipped} skipped, ${failed} failed`);
          } else {
            toast.success(`Meta templates: ${created} submitted for review, ${skipped} skipped & synced`);
          }
        } else if (tp.error) {
          toast.error(`Config saved, but template auto-provision failed: ${tp.error}`);
        }
      }

      invalidate(JSON.stringify(["whatsapp-config", companyId]));
      await refetchConfig();
      triggerRefresh();
    } catch (error: any) {
      toast.error(error?.response?.data?.message || `Failed to ${creatingNew ? "create" : "update"} WhatsApp configuration`);
    } finally {
      setSavingConfig(false);
    }
  };

  const hasFlowChanges = useMemo(() => {
    const savedEnabled = Boolean(config?.reportFlowConfig?.enabled);
    const savedFlowId = String(config?.reportFlowConfig?.flowId || "").trim();
    const savedFlowName = String(config?.reportFlowConfig?.flowName || "").trim();
    const savedMode = config?.reportFlowConfig?.flowMode === "published" ? "published" : "draft";
    const savedSingleScreen = Boolean(config?.reportFlowConfig?.singleScreen);
    return (
      configForm.reportFlowEnabled !== savedEnabled ||
      configForm.reportFlowId.trim() !== savedFlowId ||
      configForm.reportFlowName.trim() !== savedFlowName ||
      configForm.reportFlowMode !== savedMode ||
      configForm.reportFlowSingleScreen !== savedSingleScreen
    );
  }, [
    config,
    configForm.reportFlowEnabled,
    configForm.reportFlowId,
    configForm.reportFlowName,
    configForm.reportFlowMode,
    configForm.reportFlowSingleScreen,
  ]);

  const handleSaveFlowSettings = async () => {
    if (!config?._id) {
      toast.error("Save the WhatsApp configuration first");
      return;
    }
    try {
      setSavingFlowConfig(true);
      await whatsappAPI.updateConfig(config._id, {
        reportFlowConfig: {
          enabled: configForm.reportFlowEnabled,
          flowId: configForm.reportFlowId.trim(),
          flowName: configForm.reportFlowName.trim(),
          flowMode: configForm.reportFlowMode,
          singleScreen: configForm.reportFlowSingleScreen,
        },
      });
      toast.success("WhatsApp Flow settings saved");
      invalidate(JSON.stringify(["whatsapp-config", companyId]));
      await refetchConfig();
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Failed to save Flow settings");
    } finally {
      setSavingFlowConfig(false);
    }
  };

  const handleLoadMetaFlows = async (silent = false) => {
    if (!config?._id) return;
    try {
      setLoadingMetaFlows(true);
      const res = await whatsappAPI.listReportFlows(config._id);
      const list = Array.isArray(res?.data) ? res.data : [];
      setMetaFlows(list);
      if (!silent) {
        toast.success(`Loaded ${list.length} Meta Flow(s)`);
      }
    } catch (error: any) {
      if (!silent) {
        toast.error(error?.response?.data?.message || error?.message || "Failed to load Meta Flows");
      }
    } finally {
      setLoadingMetaFlows(false);
    }
  };

  useEffect(() => {
    if (config?._id && (config?.wabaId || config?.businessAccountId)) {
      handleLoadMetaFlows(true);
    }
  }, [config?._id, config?.wabaId, config?.businessAccountId]);

  const handleSelectMetaFlow = (selectedId: string) => {
    const matched = metaFlows.find((f) => f.id === selectedId);
    if (!matched) {
      setConfigForm((prev) => ({ ...prev, reportFlowId: selectedId }));
      return;
    }
    setConfigForm((prev) => ({
      ...prev,
      reportFlowEnabled: true,
      reportFlowId: matched.id,
      reportFlowName: matched.name || "",
      reportFlowMode: matched.status === "PUBLISHED" ? "published" : "draft",
      reportFlowSingleScreen: true,
    }));
  };

  const handlePublishV2Flow = async () => {
    if (!config?._id) return;
    try {
      setPublishingReportFlow(true);
      const res = await whatsappAPI.publishReportFlow(config._id, {
        flowName: "FSM & Saafai v2",
        publish: true,
        singleScreen: true,
      });
      const published = res?.data;
      if (published?.flowId) {
        setConfigForm((prev) => ({
          ...prev,
          reportFlowEnabled: true,
          reportFlowId: published.flowId,
          reportFlowName: published.flowName || "FSM & Saafai v2",
          reportFlowMode: published.status === "PUBLISHED" ? "published" : "draft",
          reportFlowSingleScreen: true,
        }));
      }
      toast.success(res?.message || "FSM & Saafai v2 Flow published & wired");
      invalidate(JSON.stringify(["whatsapp-config", companyId]));
      await refetchConfig();
      try {
        const flowsRes = await whatsappAPI.listReportFlows(config._id);
        if (Array.isArray(flowsRes?.data)) setMetaFlows(flowsRes.data);
      } catch {
        // non-fatal refresh error
      }
    } catch (error: any) {
      toast.error(error?.response?.data?.message || error?.message || "Failed to publish FSM & Saafai v2 Flow");
    } finally {
      setPublishingReportFlow(false);
    }
  };

  const handleRegisterFlowKey = async () => {
    if (!config?._id) return;
    try {
      setRegisteringFlowKey(true);
      const res = await whatsappAPI.registerFlowKey(config._id, false);
      toast.success(res?.message || "Flow encryption key registered with Meta");
      invalidate(JSON.stringify(["whatsapp-config", companyId]));
      await refetchConfig();
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Failed to register Flow encryption key");
    } finally {
      setRegisteringFlowKey(false);
    }
  };

  const flowEndpointUrl = useMemo(() => {
    const apiBase = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/api\/?$/, "").replace(/\/+$/, "");
    if (apiBase) return `${apiBase}/webhook/flow`;
    if (typeof window !== "undefined") return `${window.location.origin}/webhook/flow`;
    return "/webhook/flow";
  }, []);

  const handleSendTemplate = async (payload: {
    to: string;
    templateName: string;
    parameters: string[];
    language: string;
  }) => {
    try {
      setSendingTemplate(true);
      await templateAPI.sendTemplate({
        companyId,
        to: payload.to,
        templateName: payload.templateName,
        parameters: payload.parameters,
        language: payload.language,
      });
      toast.success("Template message sent");
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Failed to send template");
    } finally {
      setSendingTemplate(false);
    }
  };

  if (loadingConfig) {
    return (
      <div className="py-20 flex justify-center">
        <LoadingSpinner text="Loading WhatsApp configuration..." />
      </div>
    );
  }

  if (!config && !creatingNew) {
    return (
      <div className="py-20 text-center">
        <div className="flex flex-col items-center gap-4 max-w-md mx-auto">
          <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center">
            <Smartphone className="w-8 h-8 text-slate-300" />
          </div>
          <h3 className="text-lg font-bold text-slate-900">No Configuration Found</h3>
          <p className="text-sm text-slate-500">
            This company does not have an active WhatsApp configuration.
          </p>
          <Button 
            className="mt-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-8 rounded-xl shadow-lg shadow-indigo-200"
            onClick={() => {
              setCreatingNew(true);
              setEditingConfig(true);
              setAutoProvisionOnSave(true);
            }}
          >
            Configure WhatsApp Now
          </Button>
        </div>
      </div>
    );
  }

  const isActuallyEditing = editingConfig || creatingNew;

  return (
    <div className="space-y-6">
      <Card className="border-0 shadow-sm bg-white overflow-hidden">
        <CardHeader className="bg-slate-50 border-b border-slate-100 py-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-indigo-600 rounded-lg flex items-center justify-center shadow-sm">
                <Key className="w-4 h-4 text-white" />
              </div>
              <div>
                <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-900">
                  Meta API Credentials
                </CardTitle>
                <CardDescription className="text-[14px] font-bold text-slate-400 uppercase tracking-tight">
                  Manage WhatsApp Business Account access tokens
                </CardDescription>
              </div>
            </div>
            <div className="flex gap-2">
              {editingConfig ? (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={savingConfig}
                    onClick={() => {
                      setEditingConfig(false);
                      setCreatingNew(false);
                      if (config) {
                        setConfigForm({
                          phoneNumber: config.phoneNumber || "",
                          displayPhoneNumber: config.displayPhoneNumber || "",
                          phoneNumberId: config.phoneNumberId || "",
                          businessAccountId: config.businessAccountId || config.wabaId || "",
                          accessToken: config.accessToken || "",
                          verifyToken: config.verifyToken || "",
                          webhookSecret: config.webhookSecret || "",
                          reportFlowEnabled: Boolean(config.reportFlowConfig?.enabled),
                          reportFlowId: config.reportFlowConfig?.flowId || "",
                          reportFlowName: config.reportFlowConfig?.flowName || "",
                          reportFlowMode: config.reportFlowConfig?.flowMode === "published" ? "published" : "draft",
                          reportFlowSingleScreen: Boolean(config.reportFlowConfig?.singleScreen),
                        });
                      }
                    }}
                  >
                    Cancel
                  </Button>
                  <Button size="sm" disabled={savingConfig} onClick={handleSaveConfig}>
                    {savingConfig ? "Saving..." : "Save"}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setAutoProvisionOnSave(false);
                    setEditingConfig(true);
                  }}
                >
                  Edit Configuration
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-4 sm:p-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
            {/* Phone Number */}
            <div className="space-y-2">
              <label className="text-[15px] font-black text-slate-400 uppercase tracking-widest ml-1">Phone Number</label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={isActuallyEditing ? configForm.phoneNumber : (config?.phoneNumber ?? "")}
                  onChange={(e) => setConfigForm({...configForm, phoneNumber: e.target.value})}
                  readOnly={!isActuallyEditing}
                  className={`w-full p-3 pr-10 border rounded-xl text-xs ${
                    isActuallyEditing
                      ? "bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                  placeholder="e.g. 9821550841"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(isActuallyEditing ? configForm.phoneNumber : (config?.phoneNumber ?? ""), "phoneNumber")}
                  className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Copy Phone Number"
                >
                  {copiedField === "phoneNumber" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Display Phone Number */}
            <div className="space-y-2">
              <label className="text-[15px] font-black text-slate-400 uppercase tracking-widest ml-1">Display Phone Number</label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={isActuallyEditing ? configForm.displayPhoneNumber : (config?.displayPhoneNumber ?? "")}
                  onChange={(e) => setConfigForm({...configForm, displayPhoneNumber: e.target.value})}
                  readOnly={!isActuallyEditing}
                  className={`w-full p-3 pr-10 border rounded-xl text-xs ${
                    isActuallyEditing
                      ? "bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                  placeholder="e.g. +91 98215 50841"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(isActuallyEditing ? configForm.displayPhoneNumber : (config?.displayPhoneNumber ?? ""), "displayPhoneNumber")}
                  className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Copy Display Phone Number"
                >
                  {copiedField === "displayPhoneNumber" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Phone Number ID */}
            <div className="space-y-2">
              <label className="text-[15px] font-black text-slate-400 uppercase tracking-widest ml-1">Phone Number ID</label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={isActuallyEditing ? configForm.phoneNumberId : (config?.phoneNumberId ?? "")}
                  onChange={(e) => setConfigForm({...configForm, phoneNumberId: e.target.value})}
                  readOnly={!isActuallyEditing}
                  className={`w-full p-3 pr-10 border rounded-xl text-xs ${
                    isActuallyEditing
                      ? "bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                  placeholder="Enter Meta Phone Number ID"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(isActuallyEditing ? configForm.phoneNumberId : (config?.phoneNumberId ?? ""), "phoneNumberId")}
                  className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Copy Phone Number ID"
                >
                  {copiedField === "phoneNumberId" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Business Account ID */}
            <div className="space-y-2">
              <label className="text-[15px] font-black text-slate-400 uppercase tracking-widest ml-1">Business Account ID</label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={isActuallyEditing ? configForm.businessAccountId : (config?.businessAccountId ?? "")}
                  onChange={(e) => setConfigForm({...configForm, businessAccountId: e.target.value})}
                  readOnly={!isActuallyEditing}
                  className={`w-full p-3 pr-10 border rounded-xl text-xs ${
                    isActuallyEditing
                      ? "bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                  placeholder="Enter WABA ID"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(isActuallyEditing ? configForm.businessAccountId : (config?.businessAccountId ?? ""), "businessAccountId")}
                  className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Copy Business Account ID"
                >
                  {copiedField === "businessAccountId" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Permanent Access Token — full width, eye + copy */}
            <div className="space-y-2 sm:col-span-2">
              <label className="text-[15px] font-black text-slate-400 uppercase tracking-widest ml-1">Permanent Access Token</label>
              <div className="relative flex items-center">
                <input
                  type={showToken ? "text" : "password"}
                  value={isActuallyEditing ? configForm.accessToken : (config?.accessToken ?? "")}
                  onChange={(e) => setConfigForm({...configForm, accessToken: e.target.value})}
                  readOnly={!isActuallyEditing}
                  className={`w-full p-3 pr-20 border rounded-xl text-xs ${
                    isActuallyEditing
                      ? "bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                  placeholder="Enter Meta System User Token"
                />
                {/* Eye toggle */}
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  className="absolute right-10 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title={showToken ? "Hide token" : "Show token"}
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
                {/* Copy button */}
                <button
                  type="button"
                  onClick={() => copyToClipboard(isActuallyEditing ? configForm.accessToken : (config?.accessToken ?? ""), "accessToken")}
                  className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Copy Access Token"
                >
                  {copiedField === "accessToken" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Webhook Verify Token */}
            <div className="space-y-2">
              <label className="text-[15px] font-black text-slate-400 uppercase tracking-widest ml-1">Webhook Verify Token</label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={isActuallyEditing ? configForm.verifyToken : (config?.verifyToken ?? "")}
                  onChange={(e) => setConfigForm({...configForm, verifyToken: e.target.value})}
                  readOnly={!isActuallyEditing}
                  className={`w-full p-3 pr-10 border rounded-xl text-xs ${
                    isActuallyEditing
                      ? "bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                  placeholder="Your custom verify string"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(isActuallyEditing ? configForm.verifyToken : (config?.verifyToken ?? ""), "verifyToken")}
                  className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Copy Webhook Verify Token"
                >
                  {copiedField === "verifyToken" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Webhook Secret */}
            <div className="space-y-2">
              <label className="text-[15px] font-black text-slate-400 uppercase tracking-widest ml-1">Webhook Secret</label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={isActuallyEditing ? configForm.webhookSecret : (config?.webhookSecret ?? "")}
                  onChange={(e) => setConfigForm({...configForm, webhookSecret: e.target.value})}
                  readOnly={!isActuallyEditing}
                  className={`w-full p-3 pr-10 border rounded-xl text-xs ${
                    isActuallyEditing
                      ? "bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                  placeholder="Your webhook secret"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(isActuallyEditing ? configForm.webhookSecret : (config?.webhookSecret ?? ""), "webhookSecret")}
                  className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Copy Webhook Secret"
                >
                  {copiedField === "webhookSecret" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Meta WhatsApp Flow (Dynamic Reports) */}
            <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-bold text-slate-900">Meta WhatsApp Flow (Saafai / FSM Reports)</h4>
                    {(configForm.reportFlowName || config?.reportFlowConfig?.flowName) && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        {configForm.reportFlowName || config?.reportFlowConfig?.flowName}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">
                    Replaces multi-step chat menus with a 1–2 screen native WhatsApp form stored per company.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={configForm.reportFlowSingleScreen}
                      onChange={(e) => setConfigForm((prev) => ({ ...prev, reportFlowSingleScreen: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Single-Screen Flow
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={configForm.reportFlowEnabled}
                      onChange={(e) => setConfigForm((prev) => ({ ...prev, reportFlowEnabled: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Enable Flow
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 uppercase tracking-wider">Meta Flow ID</label>
                  <input
                    type="text"
                    value={configForm.reportFlowId}
                    onChange={(e) => setConfigForm((prev) => ({ ...prev, reportFlowId: e.target.value }))}
                    className="w-full p-2.5 border rounded-xl text-xs bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                    placeholder="e.g. 1985905269460388"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 uppercase tracking-wider">Flow Name</label>
                  <input
                    type="text"
                    value={configForm.reportFlowName}
                    onChange={(e) => setConfigForm((prev) => ({ ...prev, reportFlowName: e.target.value }))}
                    className="w-full p-2.5 border rounded-xl text-xs bg-white border-indigo-200 text-slate-700 focus:ring-2 focus:ring-indigo-100"
                    placeholder="e.g. FSM & Saafai v2"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 uppercase tracking-wider">Flow Mode</label>
                  <select
                    value={configForm.reportFlowMode}
                    onChange={(e) => setConfigForm((prev) => ({ ...prev, reportFlowMode: e.target.value as "draft" | "published" }))}
                    className="w-full p-2.5 border rounded-xl text-xs bg-white border-indigo-200 text-slate-700"
                  >
                    <option value="draft">Draft (Testing)</option>
                    <option value="published">Published (Live)</option>
                  </select>
                </div>

                {!creatingNew && config?._id && metaFlows.length > 0 && (
                  <div className="md:col-span-2 space-y-1.5">
                    <label className="text-[12px] font-bold text-slate-500 uppercase tracking-wider">
                      Synced Meta Flows ({metaFlows.length})
                    </label>
                    <select
                      value={metaFlows.some((f) => f.id === configForm.reportFlowId) ? configForm.reportFlowId : ""}
                      onChange={(e) => {
                        if (e.target.value) handleSelectMetaFlow(e.target.value);
                      }}
                      className="w-full p-2.5 border rounded-xl text-xs bg-white border-indigo-200 text-slate-700"
                    >
                      <option value="">Select a Meta Flow to wire...</option>
                      {metaFlows.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name} ({f.status}) — {f.id}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="md:col-span-2 space-y-1.5">
                  <label className="text-[12px] font-bold text-slate-500 uppercase tracking-wider">Flow Endpoint URL (Paste in Meta Flows Editor)</label>
                  <div className="relative flex items-center">
                    <input
                      type="text"
                      readOnly
                      value={flowEndpointUrl}
                      className="w-full p-2.5 pr-10 border rounded-xl text-xs bg-white border-slate-200 text-slate-600"
                    />
                    <button
                      type="button"
                      onClick={() => copyToClipboard(flowEndpointUrl, "flowEndpointUrl")}
                      className="absolute right-2 p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                      title="Copy Flow Endpoint URL"
                    >
                      {copiedField === "flowEndpointUrl" ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              {!creatingNew && config?._id && (
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-2 border-t border-slate-200">
                  <div className="text-xs text-slate-600 flex items-center gap-1.5">
                    {config?.reportFlowConfig?.keyRegisteredAt ? (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span>
                          Encryption key registered with Meta ({new Date(config.reportFlowConfig.keyRegisteredAt).toLocaleDateString()})
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-4 h-4 text-amber-600" />
                        <span>Encryption key not registered with Meta yet</span>
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={loadingMetaFlows || publishingReportFlow}
                      onClick={() => handleLoadMetaFlows(false)}
                      className="gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingMetaFlows ? "animate-spin" : ""}`} />
                      {loadingMetaFlows ? "Syncing Flows..." : "Sync Meta Flows"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      disabled={publishingReportFlow || loadingMetaFlows}
                      onClick={handlePublishV2Flow}
                      className="gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white"
                    >
                      <UploadCloud className="w-3.5 h-3.5" />
                      {publishingReportFlow ? "Publishing..." : "Create & Publish FSM & Saafai v2"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={hasFlowChanges ? "default" : "outline"}
                      disabled={savingFlowConfig || !hasFlowChanges}
                      onClick={handleSaveFlowSettings}
                      className="gap-1.5"
                    >
                      {!hasFlowChanges && !savingFlowConfig && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                      {savingFlowConfig ? "Saving..." : hasFlowChanges ? "Save Flow Settings" : "Saved"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={registeringFlowKey}
                      onClick={handleRegisterFlowKey}
                      className="gap-1.5"
                    >
                      <Key className="w-3.5 h-3.5" />
                      {registeringFlowKey
                        ? "Registering..."
                        : config?.reportFlowConfig?.keyRegisteredAt
                        ? "Re-register Key with Meta"
                        : "Generate & Register Key with Meta"}
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {isActuallyEditing && (
              <div className="sm:col-span-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3.5 flex items-start gap-3">
                <input
                  id="auto-provision-templates"
                  type="checkbox"
                  checked={autoProvisionOnSave}
                  onChange={(e) => setAutoProvisionOnSave(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500"
                />
                <label htmlFor="auto-provision-templates" className="cursor-pointer space-y-0.5">
                  <span className="block text-xs font-bold text-slate-900">
                    Auto-submit &amp; sync default Meta templates on Save
                  </span>
                  <span className="block text-[12px] text-slate-600">
                    Automatically submits missing grievance &amp; media templates to Meta for review using this WABA ID and token, then syncs them into the portal.
                  </span>
                </label>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {!creatingNew && config && (
        <>
          <Card className="border-0 shadow-sm bg-white overflow-hidden">
            <CardHeader className="bg-slate-50 border-b border-slate-100 py-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-base font-bold text-slate-900">
                    Template Management Dashboard
                  </CardTitle>
                  <CardDescription>
                    Submit default templates to Meta for approval, sync statuses, map variables, and send previews.
                  </CardDescription>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                  <Button
                    variant="outline"
                    onClick={() => setIsProvisionOpen(true)}
                    disabled={provisioning || syncing}
                    className="w-full sm:w-auto border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                  >
                    <UploadCloud className="w-4 h-4 mr-2" />
                    Submit Default Templates
                  </Button>
                  <Button onClick={handleSync} disabled={syncing || provisioning} className="w-full sm:w-auto">
                    <RefreshCw className={`w-4 h-4 mr-2 ${syncing ? "animate-spin" : ""}`} />
                    {syncing ? "Syncing..." : "Sync Templates"}
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 font-semibold text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Approved: {templateStats.approved}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 font-semibold text-amber-700">
                  <Clock className="w-3.5 h-3.5" />
                  Pending Meta Review: {templateStats.pending}
                </span>
                {templateStats.rejected > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 border border-red-200 px-3 py-1 font-semibold text-red-700">
                    <XCircle className="w-3.5 h-3.5" />
                    Rejected: {templateStats.rejected}
                  </span>
                )}
              </div>

              {provisionResult && !isProvisionOpen && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <p className="font-bold text-indigo-950">
                      Last Meta Provisioning ({provisionResult.dryRun ? "Dry Run" : "Submitted"}): {provisionResult.summary.created} created, {provisionResult.summary.skipped} skipped, {provisionResult.summary.failed} failed
                    </p>
                    <p className="text-indigo-800">
                      Meta reviews Utility templates automatically (usually within minutes). Click &ldquo;Sync Templates&rdquo; to refresh approval status.
                    </p>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <Button size="sm" variant="outline" onClick={() => setIsProvisionOpen(true)}>
                      View Details
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setProvisionResult(null)}>
                      Dismiss
                    </Button>
                  </div>
                </div>
              )}

              <TemplateFilters
                search={search}
                status={status}
                language={language}
                category={category}
                languages={languages}
                categories={categories}
                onSearchChange={setSearch}
                onStatusChange={setStatus}
                onLanguageChange={setLanguage}
                onCategoryChange={setCategory}
              />

              {loadingTemplates ? (
                <div className="py-16 flex justify-center">
                  <LoadingSpinner text="Loading templates..." />
                </div>
              ) : templatesError ? (
                <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                  Failed to load templates. Please retry sync or refresh.
                </div>
              ) : (
                <TemplateTable
                  templates={templates}
                  onView={(template) => {
                    setSelectedTemplate(template);
                    setIsDrawerOpen(true);
                  }}
                  onUse={(template) => {
                    setSelectedTemplate(template);
                    setIsDrawerOpen(true);
                  }}
                />
              )}
            </CardContent>
          </Card>

          <div className="p-4 bg-amber-50 border border-amber-100 rounded-xl flex items-start gap-4">
            <div className="w-10 h-10 bg-amber-100 rounded-lg flex items-center justify-center shrink-0">
              <AlertCircle className="w-5 h-5 text-amber-600" />
            </div>
            <div>
              <h5 className="text-[15px] font-black text-amber-900 uppercase tracking-wider mb-1">
                Production Security Protocol
              </h5>
              <p className="text-[15px] text-amber-700/80 font-medium leading-relaxed">
                Changing credentials affects all active WhatsApp sessions for this organization.
                Verify webhook URL and token in Meta before syncing or sending templates.
              </p>
            </div>
          </div>
        </>
      )}

      <TemplateDrawer
        open={isDrawerOpen}
        template={selectedTemplate}
        companyId={companyId}
        isSavingMapping={savingMapping}
        isSending={sendingTemplate}
        onClose={() => setIsDrawerOpen(false)}
        onSaveMapping={handleSaveMapping}
        onSend={handleSendTemplate}
      />

      <Dialog open={isProvisionOpen} onOpenChange={setIsProvisionOpen}>
        <DialogContent className="w-[96vw] sm:w-full max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Submit Default Meta Templates</DialogTitle>
            <DialogDescription>
              Automatically submit missing grievance &amp; media templates to Meta WABA{" "}
              <span className="font-semibold text-slate-700">{config?.businessAccountId || "-"}</span>{" "}
              for review and sync them into this company.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Template Language
                </label>
                <select
                  value={provisionLanguage}
                  onChange={(e) => setProvisionLanguage(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800"
                >
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="or">Odia (or)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Dashboard Button URL (Optional)
                </label>
                <input
                  type="url"
                  value={provisionDashboardUrl}
                  onChange={(e) => setProvisionDashboardUrl(e.target.value)}
                  placeholder="https://connect.pugarch.in/"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={provisionIncludeMedia}
                  onChange={(e) => setProvisionIncludeMedia(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600"
                />
                <span className="text-xs">
                  <strong className="block text-slate-800">Include Media Templates</strong>
                  <span className="text-slate-500">Submits media_image_v1, media_document_v1 (and media_video_v1 if sample exists)</span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={provisionIncludeOtp}
                  onChange={(e) => setProvisionIncludeOtp(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600"
                />
                <span className="text-xs">
                  <strong className="block text-slate-800">Include OTP Template</strong>
                  <span className="text-slate-500">Submits number_admin_v1_ for WhatsApp OTP verification</span>
                </span>
              </label>
            </div>

            {provisionResult && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700">
                  <span>
                    {provisionResult.dryRun ? "Dry Run Preview" : "Submission & Sync Results"}
                  </span>
                  <span>
                    Created: {provisionResult.summary.created} • Skipped: {provisionResult.summary.skipped} • Failed: {provisionResult.summary.failed}
                  </span>
                </div>
                <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                  {provisionResult.results.map((item) => (
                    <div key={`${item.name}-${item.language}`} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-800 truncate">{item.name}</p>
                        {item.reason && <p className="text-[11px] text-slate-500">{item.reason}</p>}
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                          item.status === "CREATED"
                            ? "bg-emerald-100 text-emerald-700"
                            : item.status === "FAILED"
                              ? "bg-red-100 text-red-700"
                              : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {item.status}{item.metaStatus ? ` (${item.metaStatus})` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={provisioning}
              onClick={() => handleProvisionTemplates(true)}
            >
              Preview (Dry Run)
            </Button>
            <Button
              type="button"
              disabled={provisioning}
              onClick={() => handleProvisionTemplates(false)}
            >
              <UploadCloud className="w-4 h-4 mr-2" />
              {provisioning ? "Submitting to Meta..." : "Submit to Meta & Sync"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WhatsAppConfigTab;
