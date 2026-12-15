"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useCompanyContext } from "@/contexts/CompanyContext";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiClient } from "@/lib/api/client";
import { chatbotFlowApi } from "@/lib/api/chatbotFlow";
import { whatsappAPI, MetaFlowSummary } from "@/lib/api/whatsapp";
import { toast } from "react-hot-toast";
import { useQueryCache } from "@/lib/query/cache";
import {
  Plus,
  Edit,
  Copy,
  Trash2,
  Workflow,
  Eye,
  MessageSquare,
  CheckCircle,
  Loader2,
  Zap,
  RefreshCw,
  AlertCircle,
} from "lucide-react";
import LoadingSpinner from "@/components/ui/LoadingSpinner";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useFlows } from "@/lib/query/useFlows";
import { useWhatsappConfig } from "@/lib/query/useWhatsappConfig";
import FlowSimulator from "@/components/flow-builder/FlowSimulator";

export interface ChatbotFlowsTabProps {
  companyId: string;
}

interface ConfirmDialogState {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText?: string;
  loadingText?: string;
  variant?: "danger" | "warning" | "info";
  error?: string | null;
  onConfirm: () => void | Promise<void>;
}

function getErrorMessage(error: unknown, fallback: string): string {
  const err = error as any;
  return (
    err?.response?.data?.message ||
    err?.response?.data?.error ||
    err?.message ||
    fallback
  );
}

export default function ChatbotFlowsTab({ companyId }: ChatbotFlowsTabProps) {
  const router = useRouter();
  const { company } = useCompanyContext();
  const { setQueryData, invalidate } = useQueryCache();
  const {
    data: cachedFlows,
    isLoading: flowsQueryLoading,
    error: flowsQueryError,
  } = useFlows(companyId);
  const { data: cachedWhatsappConfig } = useWhatsappConfig(companyId);

  const [loading, setLoading] = useState(!cachedFlows);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [flows, setFlows] = useState<any[]>(Array.isArray(cachedFlows) ? cachedFlows : []);
  const [whatsappConfig, setWhatsappConfig] = useState<any>(cachedWhatsappConfig || null);
  const [hasDefaultFlows, setHasDefaultFlows] = useState<boolean>(false);
  const [checkingDefaults, setCheckingDefaults] = useState(false);
  const [activeTab, setActiveTab] = useState<"your-flows" | "templates" | "meta-flows">(
    "your-flows",
  );
  const [metaFlows, setMetaFlows] = useState<MetaFlowSummary[]>([]);
  const publishedMetaFlows = useMemo(
    () =>
      metaFlows.filter(
        (f) => String(f.status || "").toUpperCase() === "PUBLISHED",
      ),
    [metaFlows],
  );
  const [loadingMetaFlows, setLoadingMetaFlows] = useState(false);
  const [metaFlowsError, setMetaFlowsError] = useState<string | null>(null);
  const [activatingMetaFlowId, setActivatingMetaFlowId] = useState<string | null>(null);

  // Per-button loading: stores { flowId, action } for the currently-loading button
  const [loadingAction, setLoadingAction] = useState<{
    flowId: string;
    action: string;
  } | null>(null);
  const [navigatingKey, setNavigatingKey] = useState<string | null>(null);
  const [selectedFlows, setSelectedFlows] = useState<Set<string>>(new Set());
  const [isDeletingBulk, setIsDeletingBulk] = useState(false);

  // Synchronous ref locks prevent rapid double-clicks before React re-renders
  const inFlightLocksRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic counters prevent an older in-flight GET from overwriting newer mutations or refreshes
  const mutationEpochRef = useRef(0);
  const fetchSeqRef = useRef(0);

  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>({
    isOpen: false,
    title: "",
    message: "",
    error: null,
    onConfirm: () => {},
  });

  const [simulatorState, setSimulatorState] = useState<{
    isOpen: boolean;
    flow: any;
  }>({
    isOpen: false,
    flow: null,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (navTimerRef.current) {
        clearTimeout(navTimerRef.current);
      }
    };
  }, []);

  // Sync with initial cache load (never overwrite local mutations)
  useEffect(() => {
    if (Array.isArray(cachedFlows) && mutationEpochRef.current === 0) {
      setFlows(cachedFlows);
      setLoading(false);
      setFetchError(null);
    } else if (!flowsQueryLoading && flowsQueryError && mutationEpochRef.current === 0) {
      setFetchError(getErrorMessage(flowsQueryError, "Failed to load chatbot flows"));
      setLoading(false);
    } else if (!flowsQueryLoading) {
      setLoading(false);
    }
  }, [cachedFlows, flowsQueryLoading, flowsQueryError]);

  useEffect(() => {
    if (cachedWhatsappConfig !== undefined) {
      setWhatsappConfig(cachedWhatsappConfig);
    }
  }, [cachedWhatsappConfig]);

  const fetchMetaFlows = useCallback(async (configId?: string) => {
    const id = configId || whatsappConfig?._id;
    if (!id) return;
    setLoadingMetaFlows(true);
    setMetaFlowsError(null);
    try {
      const res = await whatsappAPI.listReportFlows(id);
      if (res?.success && Array.isArray(res.data)) {
        setMetaFlows(res.data);
      } else {
        setMetaFlows([]);
      }
    } catch (err: any) {
      setMetaFlowsError(getErrorMessage(err, "Failed to load Meta Flows"));
    } finally {
      setLoadingMetaFlows(false);
    }
  }, [whatsappConfig?._id]);

  useEffect(() => {
    if (whatsappConfig?._id) {
      fetchMetaFlows(whatsappConfig._id);
    }
  }, [whatsappConfig?._id, fetchMetaFlows]);

  const handleSetActiveMetaFlow = async (
    flow: MetaFlowSummary,
    target: "report" | "grievance" = "report",
  ) => {
    if (!whatsappConfig?._id || activatingMetaFlowId) return;
    setActivatingMetaFlowId(`${target}:${flow.id}`);
    try {
      const configKey = target === "grievance" ? "grievanceFlowConfig" : "reportFlowConfig";
      const otherConfigKey = target === "grievance" ? "reportFlowConfig" : "grievanceFlowConfig";
      const existingFlowCfg = whatsappConfig[configKey] || {};
      const existingOtherCfg = whatsappConfig[otherConfigKey] || {};
      const nextFlowCfg = {
        ...existingFlowCfg,
        enabled: true,
        flowId: flow.id,
        flowName: flow.name,
        singleScreen: true,
        flowMode: String(flow.status || "").toUpperCase() === "PUBLISHED" ? "published" : "draft",
      };
      const disabledOtherCfg = {
        ...existingOtherCfg,
        enabled: false,
        flowId: "",
        flowName: "",
      };
      await whatsappAPI.updateConfig(whatsappConfig._id, {
        [configKey]: nextFlowCfg,
        [otherConfigKey]: disabledOtherCfg,
      });
      setWhatsappConfig((prev: any) =>
        prev
          ? { ...prev, [configKey]: nextFlowCfg, [otherConfigKey]: disabledOtherCfg }
          : prev,
      );
      invalidate(JSON.stringify(["whatsapp-config", companyId]));
      toast.success(
        `Active ${target === "grievance" ? "Grievance" : "Report"} Flow set to "${flow.name}" (${flow.id})`,
      );
    } catch (err: any) {
      toast.error(getErrorMessage(err, "Failed to update active Meta Flow"));
    } finally {
      setActivatingMetaFlowId(null);
    }
  };

  const handleDisableMetaFlow = async (target: "report" | "grievance") => {
    if (!whatsappConfig?._id || activatingMetaFlowId) return;
    setActivatingMetaFlowId(`disable:${target}`);
    try {
      const configKey = target === "grievance" ? "grievanceFlowConfig" : "reportFlowConfig";
      const existingFlowCfg = whatsappConfig[configKey] || {};
      const nextFlowCfg = {
        ...existingFlowCfg,
        enabled: false,
        flowId: "",
        flowName: "",
      };
      await whatsappAPI.updateConfig(whatsappConfig._id, {
        [configKey]: nextFlowCfg,
      });
      setWhatsappConfig((prev: any) =>
        prev ? { ...prev, [configKey]: nextFlowCfg } : prev,
      );
      invalidate(JSON.stringify(["whatsapp-config", companyId]));
      toast.success(
        `${target === "grievance" ? "Grievance" : "Report"} Meta Flow disabled`,
      );
    } catch (err: any) {
      toast.error(getErrorMessage(err, "Failed to disable Meta Flow"));
    } finally {
      setActivatingMetaFlowId(null);
    }
  };

  const handleDeactivateFlow = async (flowId: string) => {
    const lockKey = `deactivate:${flowId}`;
    if (inFlightLocksRef.current.has(lockKey)) return;
    inFlightLocksRef.current.add(lockKey);
    setLoadingAction({ flowId, action: "deactivate" });
    try {
      const res = await chatbotFlowApi.deactivateFlow(flowId);
      if (res?.success) {
        applyFlowsMutation((prev) =>
          prev.map((f) => (f._id === flowId ? { ...f, isActive: false } : f)),
        );
        invalidate(JSON.stringify(["whatsapp-config", companyId]));
        toast.success("Flow undeployed successfully");
      } else {
        throw new Error(res?.message || "Failed to undeploy flow");
      }
    } catch (err: any) {
      toast.error(getErrorMessage(err, "Failed to undeploy flow"));
    } finally {
      inFlightLocksRef.current.delete(lockKey);
      if (isMountedRef.current) setLoadingAction(null);
    }
  };

  const checkDefaults = useCallback(async () => {
    if (!companyId) return;
    try {
      const defaultsRes = await apiClient.get(
        `/chatbot-flows/company/${companyId}/has-defaults`,
      );
      if (!isMountedRef.current) return;
      if (defaultsRes?.success) {
        setHasDefaultFlows(Boolean(defaultsRes.hasDefaults));
      } else if (
        defaultsRes &&
        typeof (defaultsRes as any).hasDefaults === "boolean"
      ) {
        setHasDefaultFlows((defaultsRes as any).hasDefaults);
      }
    } catch (defaultsError: any) {
      console.warn("Failed to check default flows:", defaultsError);
    }
  }, [companyId]);

  const applyFlowsMutation = useCallback(
    (updater: (prev: any[]) => any[]) => {
      mutationEpochRef.current += 1;
      fetchSeqRef.current += 1;
      setFlows((prev) => updater(prev));
      if (companyId) {
        setQueryData<any[]>(["flows", companyId], (prevCache) =>
          updater(Array.isArray(prevCache) ? prevCache : []),
        );
      }
    },
    [companyId, setQueryData],
  );

  const fetchData = useCallback(
    async (silent = false, showSuccessToast = false, force = false) => {
      if (!companyId) return;
      if (!force && inFlightLocksRef.current.has("fetch-flows")) {
        return;
      }

      const seq = ++fetchSeqRef.current;
      const epoch = mutationEpochRef.current;
      inFlightLocksRef.current.add("fetch-flows");

      try {
        if (silent) {
          setRefreshing(true);
        } else {
          setLoading(true);
        }
        setFetchError(null);

        const res = await chatbotFlowApi.getFlows(companyId);
        if (
          !isMountedRef.current ||
          seq !== fetchSeqRef.current ||
          epoch !== mutationEpochRef.current
        ) {
          return;
        }

        if (res?.success) {
          const nextFlows = Array.isArray(res.data) ? res.data : [];
          setFlows(nextFlows);
          setQueryData(["flows", companyId], nextFlows);
          if (showSuccessToast) {
            toast.success("Flows refreshed", { duration: 1500 });
          }
        } else {
          throw new Error(res?.message || "Failed to load chatbot flows");
        }

        await checkDefaults();
      } catch (error: any) {
        if (
          !isMountedRef.current ||
          seq !== fetchSeqRef.current ||
          epoch !== mutationEpochRef.current
        ) {
          return;
        }
        const message = getErrorMessage(error, "Failed to load chatbot flows");
        setFetchError(message);
        if (silent || showSuccessToast) {
          toast.error(message);
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          inFlightLocksRef.current.delete("fetch-flows");
          if (isMountedRef.current) {
            setLoading(false);
            setRefreshing(false);
          }
        }
      }
    },
    [companyId, checkDefaults, setQueryData],
  );

  useEffect(() => {
    if (!companyId) return;
    checkDefaults();
  }, [companyId, checkDefaults]);

  // Performance: Memoize filtered lists to avoid re-calculating on every render
  const operationalFlows = useMemo(
    () => flows.filter((f) => !f.isTemplate),
    [flows],
  );
  const templateFlows = useMemo(
    () => flows.filter((f) => f.isTemplate),
    [flows],
  );

  const navigateWithLock = (key: string, path: string) => {
    if (navigatingKey !== null || isDeletingBulk) return;
    setNavigatingKey(key);
    if (navTimerRef.current) {
      clearTimeout(navTimerRef.current);
    }
    // Fallback reset in case navigation is intercepted or stays on the same route
    navTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) {
        setNavigatingKey(null);
      }
    }, 5000);
    router.push(path);
  };

  const handleCreateFlow = () => {
    const isMasterContext =
      typeof window !== "undefined" && window.location.pathname === "/dashboard";
    navigateWithLock(
      "create",
      `/dashboard/company/${companyId}/chatbot-flows/create${isMasterContext ? "?fromMaster=true" : ""}`,
    );
  };

  const handleInitializeWhatsApp = () => {
    if (typeof window !== "undefined" && window.location.pathname === "/dashboard") {
      const searchParams = new URLSearchParams(window.location.search);
      searchParams.set("tab", "whatsapp");
      navigateWithLock("whatsapp", `/dashboard?${searchParams.toString()}`);
      return;
    }
    navigateWithLock("whatsapp", `/superadmin/company/${companyId}/whatsapp-config`);
  };

  const handleGenerateDefaultFlows = async () => {
    if (!companyId || inFlightLocksRef.current.has("generate-defaults") || isDeletingBulk) {
      return;
    }

    inFlightLocksRef.current.add("generate-defaults");
    try {
      setCheckingDefaults(true);
      const res = await apiClient.post(
        `/chatbot-flows/company/${companyId}/generate-defaults`,
      );

      if (res?.success) {
        toast.success(res.message || "Default flows generated successfully", {
          duration: 2500,
        });
        setHasDefaultFlows(true);
        mutationEpochRef.current += 1;
        void fetchData(true, false, true);
      } else {
        toast.error(res?.message || "Failed to generate default flows");
      }
    } catch (error: any) {
      const errorMessage = getErrorMessage(
        error,
        "Failed to generate default flows",
      );
      if (
        error?.response?.status === 400 &&
        errorMessage.includes("already exist")
      ) {
        toast.success("Default flows already exist. Refreshing list...", {
          duration: 2500,
        });
        setHasDefaultFlows(true);
        mutationEpochRef.current += 1;
        void fetchData(true, false, true);
      } else {
        toast.error(errorMessage);
      }
    } finally {
      inFlightLocksRef.current.delete("generate-defaults");
      if (isMountedRef.current) {
        setCheckingDefaults(false);
      }
    }
  };

  const handleEditFlow = (flowId: string) => {
    if (!flowId || isFlowBusy(flowId)) return;
    const isMasterContext =
      typeof window !== "undefined" && window.location.pathname === "/dashboard";
    navigateWithLock(
      `edit:${flowId}`,
      `/dashboard/company/${companyId}/chatbot-flows/${flowId}/edit${isMasterContext ? "?fromMaster=true" : ""}`,
    );
  };

  const handleDuplicateFlow = async (flowId: string) => {
    if (!flowId) {
      toast.error("Invalid flow ID");
      return;
    }
    const lockKey = `duplicate:${flowId}`;
    if (
      inFlightLocksRef.current.has(lockKey) ||
      inFlightLocksRef.current.has(`delete:${flowId}`) ||
      isDeletingBulk
    ) {
      return;
    }

    inFlightLocksRef.current.add(lockKey);
    try {
      setLoadingAction({ flowId, action: "duplicate" });
      const res = await apiClient.post(`/chatbot-flows/${flowId}/duplicate`);
      if (res?.success) {
        toast.success(res.message || "Flow duplicated successfully", {
          duration: 2500,
        });
        if (res.data) {
          applyFlowsMutation((prev) => [res.data, ...prev]);
        } else {
          mutationEpochRef.current += 1;
        }
        void fetchData(true, false, true);
      } else {
        toast.error(res?.message || "Failed to duplicate flow");
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, "Failed to duplicate flow"));
    } finally {
      inFlightLocksRef.current.delete(lockKey);
      if (isMountedRef.current) {
        setLoadingAction(null);
      }
    }
  };

  const handleSetActiveFlow = async (flowId: string) => {
    if (!flowId) {
      toast.error("Invalid flow ID");
      return;
    }
    if (
      inFlightLocksRef.current.has("set-active") ||
      inFlightLocksRef.current.has(`delete:${flowId}`) ||
      isDeletingBulk
    ) {
      return;
    }

    inFlightLocksRef.current.add("set-active");
    try {
      setLoadingAction({ flowId, action: "set-active" });
      const res = await apiClient.post(
        `/chatbot-flows/${flowId}/set-active-flow`,
      );
      if (res?.success) {
        toast.success(res.message || "Flow activated successfully", {
          duration: 2500,
        });
        applyFlowsMutation((prev) =>
          prev.map((f) => ({ ...f, isActive: String(f._id) === String(flowId) })),
        );
        invalidate(JSON.stringify(["whatsapp-config", companyId]));
        void fetchData(true, false, true);
      } else {
        toast.error(res?.message || "Failed to set active flow");
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, "Failed to set active flow"));
    } finally {
      inFlightLocksRef.current.delete("set-active");
      if (isMountedRef.current) {
        setLoadingAction(null);
      }
    }
  };

  const handleDeleteFlow = (flow: any) => {
    const flowId = typeof flow === "string" ? flow : flow?._id;
    const flowName = typeof flow === "object" ? flow?.flowName || flow?.name : "";
    if (!flowId) {
      toast.error("Invalid flow ID");
      return;
    }
    if (
      inFlightLocksRef.current.has(`delete:${flowId}`) ||
      isDeletingBulk ||
      confirmDialog.isOpen
    ) {
      return;
    }

    setConfirmDialog({
      isOpen: true,
      title: "Delete Flow",
      message: flowName
        ? `Are you sure you want to delete "${flowName}"? This action cannot be undone.`
        : "Are you sure you want to delete this chatbot flow? This action cannot be undone.",
      confirmText: "Delete",
      loadingText: "Deleting...",
      variant: "danger",
      error: null,
      onConfirm: async () => {
        const lockKey = `delete:${flowId}`;
        if (inFlightLocksRef.current.has(lockKey)) return;

        inFlightLocksRef.current.add(lockKey);
        setLoadingAction({ flowId, action: "delete" });
        setConfirmDialog((prev) => ({ ...prev, error: null }));

        try {
          const res = await apiClient.delete(`/chatbot-flows/${flowId}`);
          if (res?.success === true) {
            toast.success(res.message || "Flow deleted successfully", {
              duration: 2500,
            });
            applyFlowsMutation((prev) =>
              prev.filter((f) => String(f._id) !== String(flowId)),
            );
            setSelectedFlows((prev) => {
              if (!prev.has(flowId)) return prev;
              const next = new Set(prev);
              next.delete(flowId);
              return next;
            });
            setConfirmDialog((prev) => ({ ...prev, isOpen: false, error: null }));
            void fetchData(true, false, true);
          } else {
            throw new Error(res?.message || "Failed to delete flow");
          }
        } catch (error: any) {
          if (error?.response?.status === 404) {
            applyFlowsMutation((prev) =>
              prev.filter((f) => String(f._id) !== String(flowId)),
            );
            setSelectedFlows((prev) => {
              if (!prev.has(flowId)) return prev;
              const next = new Set(prev);
              next.delete(flowId);
              return next;
            });
            toast.success("Flow was already deleted. List updated.", {
              duration: 2500,
            });
            setConfirmDialog((prev) => ({ ...prev, isOpen: false, error: null }));
          } else {
            const msg = getErrorMessage(error, "Failed to delete flow");
            toast.error(msg);
            setConfirmDialog((prev) => ({ ...prev, error: msg }));
          }
        } finally {
          inFlightLocksRef.current.delete(lockKey);
          if (isMountedRef.current) {
            setLoadingAction(null);
          }
        }
      },
    });
  };

  const handleBulkDeleteFlows = () => {
    if (
      selectedFlows.size === 0 ||
      inFlightLocksRef.current.has("bulk-delete") ||
      isDeletingBulk ||
      confirmDialog.isOpen
    ) {
      return;
    }

    const idsToDelete = Array.from(selectedFlows);
    setConfirmDialog({
      isOpen: true,
      title: "Delete Selected Flows",
      message: `Are you sure you want to delete ${idsToDelete.length} chatbot flow(s)? This action cannot be undone.`,
      confirmText: "Delete All",
      loadingText: "Deleting...",
      variant: "danger",
      error: null,
      onConfirm: async () => {
        if (inFlightLocksRef.current.has("bulk-delete")) return;

        inFlightLocksRef.current.add("bulk-delete");
        setIsDeletingBulk(true);
        setConfirmDialog((prev) => ({ ...prev, error: null }));

        try {
          const response = await chatbotFlowApi.deleteBulk(idsToDelete);
          if (response?.success) {
            toast.success(
              response.message ||
                `${idsToDelete.length} flow(s) deleted successfully`,
              { duration: 2500 },
            );
            const deleteSet = new Set(idsToDelete.map(String));
            applyFlowsMutation((prev) =>
              prev.filter((f) => !deleteSet.has(String(f._id))),
            );
            setSelectedFlows(new Set());
            setConfirmDialog((prev) => ({ ...prev, isOpen: false, error: null }));
            void fetchData(true, false, true);
          } else {
            throw new Error(response?.message || "Failed to delete flows");
          }
        } catch (error: any) {
          const msg = getErrorMessage(error, "Failed to delete selected flows");
          toast.error(msg);
          setConfirmDialog((prev) => ({ ...prev, error: msg }));
        } finally {
          inFlightLocksRef.current.delete("bulk-delete");
          if (isMountedRef.current) {
            setIsDeletingBulk(false);
          }
        }
      },
    });
  };

  const handleSimulateFlow = async (flow: any) => {
    if (!flow?._id) {
      toast.error("Unable to open simulator for this flow.");
      return;
    }

    const lockKey = `simulate:${flow._id}`;
    if (
      inFlightLocksRef.current.has(lockKey) ||
      inFlightLocksRef.current.has(`delete:${flow._id}`) ||
      isDeletingBulk
    ) {
      return;
    }

    inFlightLocksRef.current.add(lockKey);
    try {
      setLoadingAction({ flowId: flow._id, action: "simulate" });

      let fullFlow = flow;
      const needsFullFetch =
        !Array.isArray(flow.nodes) || !Array.isArray(flow.edges);

      if (needsFullFetch) {
        const res = await chatbotFlowApi.getFlowById(flow._id);
        if (!res?.success || !res?.data) {
          throw new Error(res?.message || "Failed to load flow design");
        }
        fullFlow = res.data;
      }

      if (!Array.isArray(fullFlow.nodes) || !Array.isArray(fullFlow.edges)) {
        toast.error(
          "This flow has no design nodes to simulate. Please open the builder to design the flow first.",
        );
        return;
      }

      setSimulatorState({
        isOpen: true,
        flow: fullFlow,
      });
    } catch (error: any) {
      toast.error(getErrorMessage(error, "Failed to open flow simulator"));
    } finally {
      inFlightLocksRef.current.delete(lockKey);
      if (isMountedRef.current) {
        setLoadingAction(null);
      }
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12">
        <LoadingSpinner text="Retrieving response pipelines..." />
      </div>
    );
  }

  const activeFlow = flows.find((f) => f.isActive);
  const isActionLoading = (flowId: string, action: string) =>
    loadingAction?.flowId === flowId && loadingAction?.action === action;
  const isFlowBusy = (flowId: string) =>
    loadingAction?.flowId === flowId ||
    navigatingKey === `edit:${flowId}` ||
    isDeletingBulk;
  const isActivatingAny = loadingAction?.action === "set-active";

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-200">
        <div className="min-w-0 flex-1">
          <h2 className="text-[10px] sm:text-sm font-bold text-slate-800 uppercase tracking-tight truncate">
            Response Pipelines
          </h2>
          <p className="text-[13px] sm:text-[14px] text-slate-500 font-medium font-mono uppercase tracking-widest truncate">
            {company?.name || "Neural Node"}
          </p>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2 self-end sm:self-auto">
          <Button
            type="button"
            onClick={() => fetchData(true, true)}
            disabled={refreshing || isDeletingBulk}
            variant="ghost"
            aria-label="Refresh flows"
            title="Refresh flows"
            className="h-7 w-7 sm:h-8 sm:w-8 p-0 text-slate-400 hover:text-slate-700 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${refreshing ? "animate-spin text-indigo-600" : ""}`}
            />
          </Button>
          <Button
            type="button"
            onClick={handleCreateFlow}
            disabled={navigatingKey !== null || isDeletingBulk}
            className="h-8 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg px-2.5 sm:px-4 text-[12px] sm:text-[14px] font-bold uppercase tracking-wider disabled:opacity-70"
          >
            {navigatingKey === "create" ? (
              <Loader2 className="w-3 h-3 sm:w-3.5 sm:h-3.5 mr-1 sm:mr-1.5 animate-spin" />
            ) : (
              <Plus className="w-3 h-3 sm:w-3.5 sm:h-3.5 mr-1 sm:mr-1.5" />
            )}
            <span className="hidden xs:inline">
              {navigatingKey === "create" ? "Opening..." : "Build Custom Pipeline"}
            </span>
            <span className="xs:hidden">
              {navigatingKey === "create" ? "..." : "Build"}
            </span>
          </Button>
        </div>
      </div>

      {fetchError && flows.length > 0 && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>Could not sync latest flows: {fetchError}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => fetchData(true, true)}
            disabled={refreshing}
            className="h-7 border-rose-200 bg-white text-rose-700 hover:bg-rose-100 self-end sm:self-auto"
          >
            {refreshing ? (
              <>
                <Loader2 className="w-3 h-3 mr-1.5 animate-spin" />
                Retrying...
              </>
            ) : (
              "Retry"
            )}
          </Button>
        </div>
      )}

      {whatsappConfig && whatsappConfig._id && whatsappConfig.isActive ? (
        <Card className="rounded-xl border border-slate-200 shadow-sm overflow-hidden bg-slate-50/30">
          <CardContent className="p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-[auto_1fr_auto_auto] items-center gap-3 sm:gap-8">
            <div className="flex items-center gap-2.5 sm:gap-3">
              <div className="w-8 h-8 sm:w-10 sm:h-10 bg-emerald-100 rounded-lg sm:rounded-xl flex items-center justify-center shrink-0">
                <MessageSquare className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-600" />
              </div>
              <div className="min-w-0">
                <p className="text-[10px] sm:text-[15px] text-slate-400 font-black uppercase tracking-widest truncate">
                  Active Endpoint
                </p>
                <p className="text-[11px] sm:text-xs font-bold text-slate-700 truncate">
                  {whatsappConfig.displayPhoneNumber ||
                    whatsappConfig.phoneNumber}
                </p>
              </div>
            </div>
            <div className="hidden sm:block w-px h-10 bg-slate-200" />
            <div className="flex items-center gap-2.5 sm:gap-3">
              <div className="w-8 h-8 sm:w-10 sm:h-10 bg-indigo-100 rounded-lg sm:rounded-xl flex items-center justify-center shrink-0">
                <Workflow className="w-4 h-4 sm:w-5 sm:h-5 text-indigo-600" />
              </div>
              <div className="min-w-0">
                <p className="text-[10px] sm:text-[15px] text-slate-400 font-black uppercase tracking-widest truncate">
                  Active Logic Matrix
                </p>
                <p className="text-[11px] sm:text-xs font-bold text-slate-700 truncate">
                  {activeFlow ? (
                    activeFlow.flowName || activeFlow.name
                  ) : (
                    <span className="text-slate-400 italic font-medium">
                      None Selected
                    </span>
                  )}
                  {activeFlow && (
                    <span className="ml-1.5 px-1 py-0.5 bg-indigo-50 text-indigo-600 rounded text-[10px] font-black uppercase tracking-tighter">
                      v{activeFlow.version || 1}
                    </span>
                  )}
                </p>
              </div>
            </div>
            {activeFlow && (
              <Button
                type="button"
                onClick={() => handleSimulateFlow(activeFlow)}
                disabled={isFlowBusy(activeFlow._id)}
                variant="outline"
                className="w-full sm:w-auto h-8 sm:h-9 rounded-lg sm:rounded-xl border-indigo-200 text-indigo-600 hover:bg-indigo-50 font-bold text-[12px] sm:text-[14px] uppercase tracking-wider mt-1 sm:mt-0 disabled:opacity-60"
              >
                {isActionLoading(activeFlow._id, "simulate") ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" />
                    Loading Matrix...
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5 mr-2" />
                    Simulate Matrix
                  </>
                )}
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <Card className="rounded-xl border border-amber-200 bg-amber-50/50">
          <CardContent className="p-4 sm:p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-10 h-10 sm:w-12 sm:h-12 bg-amber-100 rounded-2xl flex items-center justify-center shrink-0">
                <MessageSquare className="w-5 h-5 sm:w-6 sm:h-6 text-amber-600" />
              </div>
              <div>
                <h4 className="text-xs sm:text-sm font-bold text-slate-800">
                  Infrastructure Mismatch
                </h4>
                <p className="text-[14px] sm:text-xs text-slate-600 mt-0.5 sm:mt-1">
                  Chatbot flows require an active WhatsApp configuration to
                  deploy.
                </p>
              </div>
            </div>
            <Button
              type="button"
              onClick={handleInitializeWhatsApp}
              disabled={navigatingKey !== null}
              className="w-full sm:w-auto bg-amber-600 hover:bg-amber-700 h-9 font-bold text-[14px] sm:text-xs uppercase tracking-wider disabled:opacity-70"
            >
              {navigatingKey === "whatsapp" ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" />
                  Opening...
                </>
              ) : (
                "Initialize WhatsApp"
              )}
            </Button>
          </CardContent>
        </Card>
      )}

      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as any)}
        className="space-y-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-full sm:w-auto overflow-x-auto no-scrollbar -mx-1 px-1">
            <TabsList className="w-max sm:w-auto flex min-w-full">
              <TabsTrigger
                value="your-flows"
                className="flex-1 sm:flex-none px-4 sm:px-6 h-8 rounded-lg text-[12px] sm:text-[14px] font-black uppercase tracking-widest data-[state=active]:bg-white data-[state=active]:text-indigo-600 data-[state=active]:shadow-sm whitespace-nowrap"
              >
                Operational Nodes ({operationalFlows.length})
              </TabsTrigger>
              <TabsTrigger
                value="templates"
                className="flex-1 sm:flex-none px-4 sm:px-6 h-8 rounded-lg text-[12px] sm:text-[14px] font-black uppercase tracking-widest data-[state=active]:bg-white data-[state=active]:text-indigo-600 data-[state=active]:shadow-sm whitespace-nowrap"
              >
                Templates ({templateFlows.length})
              </TabsTrigger>
              {whatsappConfig?._id && (
                <TabsTrigger
                  value="meta-flows"
                  className="flex-1 sm:flex-none px-4 sm:px-6 h-8 rounded-lg text-[12px] sm:text-[14px] font-black uppercase tracking-widest data-[state=active]:bg-white data-[state=active]:text-indigo-600 data-[state=active]:shadow-sm whitespace-nowrap"
                >
                  Meta Flows ({publishedMetaFlows.length})
                </TabsTrigger>
              )}
            </TabsList>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedFlows.size > 0 && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handleBulkDeleteFlows}
                disabled={isDeletingBulk || Boolean(loadingAction)}
                className="h-7 sm:h-8 text-[11px] sm:text-[15px] font-black uppercase tracking-widest bg-red-600 hover:bg-red-700 animate-in zoom-in duration-200 disabled:opacity-70"
              >
                {isDeletingBulk ? (
                  <>
                    <Loader2 className="w-3 h-3 mr-1 sm:mr-1.5 animate-spin" />
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3 h-3 mr-1 sm:mr-1.5" />
                    Delete ({selectedFlows.size})
                  </>
                )}
              </Button>
            )}
            {operationalFlows.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isDeletingBulk}
                onClick={() => {
                  const filtered = operationalFlows.map((f) => f._id);
                  if (selectedFlows.size === filtered.length) {
                    setSelectedFlows(new Set());
                  } else {
                    setSelectedFlows(new Set(filtered));
                  }
                }}
                className="h-7 sm:h-8 text-[11px] sm:text-[15px] font-black uppercase tracking-widest border-slate-200 hover:bg-slate-50 disabled:opacity-50"
              >
                {selectedFlows.size === operationalFlows.length
                  ? "Deselect All"
                  : "Select All"}
              </Button>
            )}
          </div>
        </div>

        <TabsContent value="your-flows" className="space-y-4 pt-2">
          {fetchError && operationalFlows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-14 px-4 bg-rose-50/40 border border-rose-200 rounded-2xl text-center">
              <AlertCircle className="w-10 h-10 text-rose-500 mb-3" />
              <p className="text-xs font-bold text-rose-700 uppercase tracking-widest">
                Unable to Retrieve Pipelines
              </p>
              <p className="text-xs text-rose-600 mt-1 max-w-md">{fetchError}</p>
              <Button
                type="button"
                onClick={() => fetchData(false, true)}
                disabled={refreshing}
                variant="outline"
                className="mt-4 border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-bold uppercase tracking-wider"
              >
                {refreshing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                    Retrying...
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                    Retry Loading
                  </>
                )}
              </Button>
            </div>
          ) : operationalFlows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 sm:py-20 bg-white border border-slate-200 rounded-2xl border-dashed">
              <Workflow className="w-10 h-10 sm:w-12 sm:h-12 text-slate-200 mb-4" />
              <p className="text-[14px] sm:text-xs font-bold text-slate-400 uppercase tracking-widest text-center">
                No Operational Pipelines Found
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {!hasDefaultFlows && (
                  <Button
                    type="button"
                    onClick={handleGenerateDefaultFlows}
                    disabled={checkingDefaults || isDeletingBulk}
                    variant="outline"
                    className="text-[14px] font-bold uppercase text-indigo-600 border-indigo-200 hover:bg-indigo-50"
                  >
                    {checkingDefaults ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                        Generating...
                      </>
                    ) : (
                      <>
                        <Zap className="w-3.5 h-3.5 mr-1.5" />
                        Generate Default Flows
                      </>
                    )}
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={handleCreateFlow}
                  disabled={navigatingKey !== null}
                  variant="ghost"
                  className="text-[15px] sm:text-[14px] font-black uppercase text-indigo-600 hover:bg-indigo-50"
                >
                  {navigatingKey === "create" ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                      Opening Builder...
                    </>
                  ) : (
                    "Start Architecture Design"
                  )}
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4">
              {operationalFlows.map((flow) => {
                const rowBusy = isFlowBusy(flow._id);
                const isDeletingRow = isActionLoading(flow._id, "delete");
                const isSimulatingRow = isActionLoading(flow._id, "simulate");
                const isDuplicatingRow = isActionLoading(flow._id, "duplicate");
                const isActivatingRow = isActionLoading(flow._id, "set-active");
                const isEditingRow = navigatingKey === `edit:${flow._id}`;

                return (
                  <Card
                    key={flow._id}
                    className={`rounded-xl border transition-all hover:shadow-md relative group/card ${
                      flow.isActive
                        ? "border-indigo-200 bg-white shadow-indigo-50"
                        : "border-slate-100 bg-white shadow-sm"
                    } ${isDeletingRow ? "opacity-60" : ""}`}
                  >
                    <CardHeader className="py-4 px-4 sm:px-6 border-b border-slate-50">
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <div className="pt-0.5 shrink-0">
                            <input
                              type="checkbox"
                              aria-label={`Select ${flow.flowName || flow.name || "flow"}`}
                              disabled={isDeletingBulk || isDeletingRow}
                              checked={selectedFlows.has(flow._id)}
                              onChange={() => {
                                if (isDeletingBulk || isDeletingRow) return;
                                const next = new Set(selectedFlows);
                                if (next.has(flow._id)) next.delete(flow._id);
                                else next.add(flow._id);
                                setSelectedFlows(next);
                              }}
                              className="h-4 w-4 accent-indigo-600 text-indigo-600 border-slate-300 rounded focus:ring-indigo-500 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                            />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 sm:gap-2 mb-1 flex-wrap">
                              <h3 className="text-[13px] sm:text-xs font-bold text-slate-800 uppercase tracking-tight truncate max-w-[180px] sm:max-w-none">
                                {flow.flowName || flow.name}
                              </h3>
                            {flow.isActive && (
                              <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-600 rounded text-[10px] font-black uppercase tracking-widest border border-emerald-100">
                                Deployed
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 bg-slate-100 text-slate-500 rounded text-[10px] font-black uppercase tracking-widest border border-slate-200">
                              v{flow.version || 1}
                            </span>
                          </div>
                          <p className="text-[12px] sm:text-[15px] text-slate-500 line-clamp-1">
                            {flow.flowDescription ||
                              flow.description ||
                              "Experimental pipeline node"}
                          </p>
                          <div className="flex items-center gap-3 sm:gap-4 mt-2.5 sm:mt-3">
                            <span className="text-[10px] sm:text-[15px] font-black text-slate-400 uppercase tracking-widest">
                              Type:{" "}
                              <span className="text-indigo-600 font-black">
                                {flow.flowType || "Custom"}
                              </span>
                            </span>
                            <span className="text-[10px] sm:text-[15px] font-black text-slate-400 uppercase tracking-widest">
                              Steps:{" "}
                                <span className="text-slate-800 font-black">
                                  {flow.steps?.length || 0}
                                </span>
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 sm:gap-2 self-end sm:self-auto sm:ml-4 bg-slate-50/50 sm:bg-transparent p-1 sm:p-0 rounded-lg">
                          <Button
                            type="button"
                            onClick={() => handleEditFlow(flow._id)}
                            disabled={rowBusy || navigatingKey !== null}
                            title="Edit Flow"
                            aria-label="Edit Flow"
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg disabled:opacity-50"
                          >
                            {isEditingRow ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                            ) : (
                              <Edit className="w-3.5 h-3.5" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            onClick={() => handleSimulateFlow(flow)}
                            disabled={rowBusy}
                            title="Simulate Flow"
                            aria-label="Simulate Flow"
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg disabled:opacity-50"
                          >
                            {isSimulatingRow ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            onClick={() => handleDuplicateFlow(flow._id)}
                            disabled={rowBusy}
                            title="Duplicate Flow"
                            aria-label="Duplicate Flow"
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg disabled:opacity-50"
                          >
                            {isDuplicatingRow ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            onClick={() => handleDeleteFlow(flow)}
                            disabled={rowBusy}
                            title="Delete Flow"
                            aria-label="Delete Flow"
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50"
                          >
                            {isDeletingRow ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-red-600" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                          </Button>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="py-3 px-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/20">
                      <div className="text-[15px] sm:text-[14px] text-slate-500 font-medium overflow-x-auto no-scrollbar whitespace-nowrap pb-1 sm:pb-0">
                        <span className="font-bold text-slate-700 uppercase tracking-widest mr-2">
                          Triggers:
                        </span>
                        {flow.triggers?.map((t: any, i: number) => (
                          <span
                            key={i}
                            className="inline-block px-2 py-0.5 bg-white border border-slate-200 rounded text-[15px] sm:text-[14px] font-bold text-slate-600 mr-1.5"
                          >
                            &quot;{t.triggerValue}&quot;
                          </span>
                        )) || <span className="italic">N/A</span>}
                      </div>
                      {flow.isActive ? (
                        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                          <div className="flex items-center justify-center gap-1 px-2.5 py-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-[12px] sm:text-[13px] font-black uppercase tracking-widest">
                            <CheckCircle className="w-3 h-3 sm:w-3.5 sm:h-3.5" />{" "}
                            Deployed Matrix
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleDeactivateFlow(flow._id)}
                            disabled={rowBusy || Boolean(loadingAction)}
                            className="h-8 px-3 rounded-lg border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 font-bold text-xs uppercase tracking-wider"
                          >
                            {isActionLoading(flow._id, "deactivate") ? (
                              <>
                                <Loader2 className="w-3 h-3 mr-1.5 animate-spin" />
                                Removing...
                              </>
                            ) : (
                              "Undeploy"
                            )}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          onClick={() => handleSetActiveFlow(flow._id)}
                          disabled={rowBusy || isActivatingAny}
                          className="bg-indigo-600 hover:bg-indigo-700 h-8 sm:h-8 px-4 rounded-lg font-black text-[12px] sm:text-[14px] uppercase tracking-widest shadow-md w-full sm:w-auto disabled:opacity-65"
                        >
                          {isActivatingRow ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                              Activating...
                            </>
                          ) : (
                            <>
                              <Zap className="w-3.5 h-3.5 mr-1.5" />
                              Activate Node
                            </>
                          )}
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent
          value="templates"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 pt-2"
        >
          {templateFlows.length === 0 ? (
            <div className="col-span-full py-16 sm:py-20 text-center bg-white rounded-2xl border border-slate-100 border-dashed">
              <Workflow className="w-10 h-10 sm:w-12 sm:h-12 text-slate-200 mx-auto mb-3" />
              <p className="text-[14px] sm:text-xs font-bold text-slate-400 uppercase tracking-widest">
                Library is currently empty
              </p>
            </div>
          ) : (
            templateFlows.map((template) => {
              const isInstantiating = isActionLoading(
                template._id,
                "duplicate",
              );
              return (
                <Card
                  key={template._id}
                  className="rounded-xl border-slate-100 shadow-sm overflow-hidden hover:shadow-md transition-all flex flex-col"
                >
                  <div className="h-1.5 sm:h-2 bg-gradient-to-r from-purple-500 to-indigo-600 shrink-0" />
                  <CardHeader className="py-4 px-4 sm:px-6">
                    <CardTitle className="text-[15px] sm:text-sm font-bold text-slate-800 uppercase tracking-tight truncate">
                      {template.name || template.flowName}
                    </CardTitle>
                    <p className="text-[15px] sm:text-[14px] text-slate-500 line-clamp-2 mt-1 min-h-[2.5rem]">
                      {template.description ||
                        "Reusable blueprint for organizational workflows"}
                    </p>
                  </CardHeader>
                  <CardContent className="pb-4 px-4 sm:px-6 space-y-4 mt-auto">
                    <div className="flex items-center gap-4 text-[15px] sm:text-[14px] font-bold text-slate-400 uppercase tracking-widest">
                      <span>
                        Nodes:{" "}
                        <span className="text-slate-700">
                          {template.nodes?.length || 0}
                        </span>
                      </span>
                      <span>
                        Edges:{" "}
                        <span className="text-slate-700">
                          {template.edges?.length || 0}
                        </span>
                      </span>
                    </div>
                    <Button
                      type="button"
                      onClick={() => handleDuplicateFlow(template._id)}
                      disabled={isFlowBusy(template._id)}
                      className="w-full bg-slate-900 hover:bg-black text-white h-9 rounded-lg font-black text-[15px] sm:text-[14px] uppercase tracking-widest disabled:opacity-70"
                    >
                      {isInstantiating ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 mr-2 animate-spin" />
                          Instantiating...
                        </>
                      ) : (
                        "Instantiate Template"
                      )}
                    </Button>
                  </CardContent>
                </Card>
              );
            })
          )}
        </TabsContent>

        <TabsContent value="meta-flows" className="space-y-4 pt-2">
          {(() => {
            const REPORT_OPERATIONAL_FLOW_ID = "pugarch_saafai_fsm_reports";
            const reportCfg = whatsappConfig?.reportFlowConfig;
            const grievanceCfg = whatsappConfig?.grievanceFlowConfig;
            const isReportMetaActive = Boolean(reportCfg?.enabled && reportCfg?.flowId);
            const isGrievanceMetaActive = Boolean(grievanceCfg?.enabled && grievanceCfg?.flowId);
            const hasDualActiveMetaFlows = isReportMetaActive && isGrievanceMetaActive;
            const isReportOperationalActive = activeFlow?.flowId === REPORT_OPERATIONAL_FLOW_ID;
            const isNonReportOperationalActive = Boolean(
              activeFlow && activeFlow.flowId !== REPORT_OPERATIONAL_FLOW_ID,
            );
            const matchingReportOperationalFlow = operationalFlows.find(
              (f) => f.flowId === REPORT_OPERATIONAL_FLOW_ID,
            );
            const matchingGrievanceOperationalFlow = operationalFlows.find(
              (f) =>
                f.flowId !== REPORT_OPERATIONAL_FLOW_ID &&
                /pugarch|grievance/i.test(String(f.flowName || f.name || "")),
            );
            const hasOperationalMismatch =
              !hasDualActiveMetaFlows &&
              ((isReportOperationalActive && isGrievanceMetaActive) ||
                (isNonReportOperationalActive && isReportMetaActive));

            const activeTarget: "report" | "grievance" | null = isReportMetaActive
              ? "report"
              : isGrievanceMetaActive
                ? "grievance"
                : null;
            const activeCfg =
              activeTarget === "report"
                ? reportCfg
                : activeTarget === "grievance"
                  ? grievanceCfg
                  : null;
            const activeMetaFlowName =
              activeCfg?.flowName ||
              metaFlows.find((f) => f.id === activeCfg?.flowId)?.name ||
              "";

            return (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-bold text-slate-800">
                      Meta WhatsApp Flows (WABA)
                    </h4>
                    <p className="text-xs text-slate-500">
                      Only one Meta Flow (Report Flow or Grievance Flow) can be active at a time.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loadingMetaFlows}
                    onClick={() => fetchMetaFlows()}
                    className="gap-1.5 self-start sm:self-auto"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingMetaFlows ? "animate-spin" : ""}`} />
                    {loadingMetaFlows ? "Syncing..." : "Refresh Meta Flows"}
                  </Button>
                </div>

                {hasDualActiveMetaFlows ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <div className="text-xs text-rose-800">
                        <p className="font-bold">
                          Both Report Flow and Grievance Flow are currently active.
                        </p>
                        <p className="text-rose-700 mt-0.5">
                          Only one Meta Flow should be active at a time
                          {activeFlow
                            ? ` (Operational Node "${activeFlow.flowName || activeFlow.name}" is deployed).`
                            : "."}
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(activatingMetaFlowId)}
                      onClick={() =>
                        handleDisableMetaFlow(
                          isNonReportOperationalActive ? "report" : "grievance",
                        )
                      }
                      className="h-8 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shrink-0"
                    >
                      {isNonReportOperationalActive
                        ? "Disable Report Flow"
                        : "Disable Grievance Flow"}
                    </Button>
                  </div>
                ) : (
                  <div
                    className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      activeTarget === "grievance"
                        ? "border-emerald-200 bg-emerald-50/40"
                        : activeTarget === "report"
                          ? "border-indigo-200 bg-indigo-50/40"
                          : "border-slate-200 bg-slate-50/60"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p
                          className={`text-[10px] font-black uppercase tracking-widest ${
                            activeTarget === "grievance"
                              ? "text-emerald-600"
                              : activeTarget === "report"
                                ? "text-indigo-600"
                                : "text-slate-500"
                          }`}
                        >
                          Active Meta Flow
                        </p>
                        {activeTarget && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider border ${
                              activeTarget === "grievance"
                                ? "bg-emerald-100 text-emerald-700 border-emerald-200"
                                : "bg-indigo-100 text-indigo-700 border-indigo-200"
                            }`}
                          >
                            {activeTarget === "grievance" ? "Grievance Flow" : "Report Flow"}
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-bold text-slate-900 truncate mt-0.5">
                        {activeTarget
                          ? activeMetaFlowName || activeCfg?.flowId
                          : "No Active Meta Flow — select one below to activate"}
                      </p>
                    </div>
                    {activeTarget && activeCfg?.flowId && (
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`rounded bg-white px-2 py-0.5 text-[10px] font-mono border ${
                            activeTarget === "grievance"
                              ? "text-emerald-700 border-emerald-200"
                              : "text-indigo-700 border-indigo-200"
                          }`}
                        >
                          {activeCfg.flowId}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={Boolean(activatingMetaFlowId)}
                          onClick={() => handleDisableMetaFlow(activeTarget)}
                          className="h-7 px-2.5 border-rose-200 text-rose-600 hover:bg-rose-50 text-[11px] font-bold"
                        >
                          {activatingMetaFlowId === `disable:${activeTarget}` ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            "Disable"
                          )}
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {hasOperationalMismatch && (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div className="text-xs text-amber-900">
                        <p className="font-bold">
                          Operational Node mismatch
                        </p>
                        <p className="text-amber-800 mt-0.5">
                          {isReportOperationalActive
                            ? `Operational Node "${activeFlow?.flowName || activeFlow?.name}" is deployed for Reports, while a Grievance Meta Flow is active.`
                            : `Operational Node "${activeFlow?.flowName || activeFlow?.name}" is deployed, while a Report Meta Flow is active.`}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {isReportOperationalActive && matchingGrievanceOperationalFlow && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={isActivatingAny}
                          onClick={() =>
                            handleSetActiveFlow(matchingGrievanceOperationalFlow._id)
                          }
                          className="h-8 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
                        >
                          Switch to {matchingGrievanceOperationalFlow.flowName || "Grievance Node"}
                        </Button>
                      )}
                      {isNonReportOperationalActive && matchingReportOperationalFlow && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={isActivatingAny}
                          onClick={() =>
                            handleSetActiveFlow(matchingReportOperationalFlow._id)
                          }
                          className="h-8 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
                        >
                          Switch to {matchingReportOperationalFlow.flowName || "Reports Node"}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          {loadingMetaFlows && metaFlows.length === 0 ? (
            <div className="flex min-h-[220px] items-center justify-center rounded-2xl border border-slate-200 bg-white">
              <LoadingSpinner text="Loading Meta WhatsApp Flows..." />
            </div>
          ) : metaFlowsError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-6 text-center">
              <p className="text-xs font-bold text-rose-700">{metaFlowsError}</p>
            </div>
          ) : publishedMetaFlows.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center">
              <p className="text-xs font-semibold text-slate-500">
                No published Meta WhatsApp Flows found on this WABA.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[...publishedMetaFlows]
                .sort((a, b) => {
                  const aActive =
                    (whatsappConfig?.reportFlowConfig?.enabled &&
                      a.id === whatsappConfig?.reportFlowConfig?.flowId) ||
                    (whatsappConfig?.grievanceFlowConfig?.enabled &&
                      a.id === whatsappConfig?.grievanceFlowConfig?.flowId);
                  const bActive =
                    (whatsappConfig?.reportFlowConfig?.enabled &&
                      b.id === whatsappConfig?.reportFlowConfig?.flowId) ||
                    (whatsappConfig?.grievanceFlowConfig?.enabled &&
                      b.id === whatsappConfig?.grievanceFlowConfig?.flowId);
                  if (aActive !== bActive) return aActive ? -1 : 1;
                  return String(a.name || "").localeCompare(String(b.name || ""));
                })
                .map((flow) => {
                  const isGrievanceCategory = /grievance/i.test(String(flow.name || ""));
                  const isActiveReportFlow = Boolean(
                    whatsappConfig?.reportFlowConfig?.enabled &&
                      whatsappConfig?.reportFlowConfig?.flowId === flow.id,
                  );
                  const isActiveGrievanceFlow = Boolean(
                    whatsappConfig?.grievanceFlowConfig?.enabled &&
                      whatsappConfig?.grievanceFlowConfig?.flowId === flow.id,
                  );
                  const isActive = isGrievanceCategory
                    ? isActiveGrievanceFlow
                    : isActiveReportFlow;
                  const isPublished =
                    String(flow.status || "").toUpperCase() === "PUBLISHED";
                  const isActivating =
                    activatingMetaFlowId === `${isGrievanceCategory ? "grievance" : "report"}:${flow.id}`;

                  return (
                    <Card
                      key={flow.id}
                      className={`rounded-xl border shadow-sm transition-all ${
                        isActive
                          ? isGrievanceCategory
                            ? "border-emerald-300 bg-emerald-50/20"
                            : "border-indigo-300 bg-indigo-50/20"
                          : "border-slate-200 bg-white"
                      }`}
                    >
                      <CardHeader className="p-4 pb-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span
                              className={`inline-block mb-1 rounded px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider ${
                                isGrievanceCategory
                                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  : "bg-indigo-50 text-indigo-700 border border-indigo-200"
                              }`}
                            >
                              {isGrievanceCategory ? "Grievance Flow" : "Report Flow"}
                            </span>
                            <CardTitle className="text-sm font-bold text-slate-900 truncate">
                              {flow.name}
                            </CardTitle>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                              isPublished
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-amber-100 text-amber-700"
                            }`}
                          >
                            {flow.status || "DRAFT"}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-slate-500">
                          ID: {flow.id}
                        </p>
                      </CardHeader>
                      <CardContent className="p-4 pt-2 space-y-2.5">
                        {isActive ? (
                          <div className="flex items-center gap-2">
                            <div
                              className={`flex-1 flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold ${
                                isGrievanceCategory
                                  ? "bg-emerald-600/10 text-emerald-700"
                                  : "bg-indigo-600/10 text-indigo-700"
                              }`}
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                              {isGrievanceCategory ? "Active Grievance Flow" : "Active Report Flow"}
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={Boolean(activatingMetaFlowId)}
                              onClick={() =>
                                handleDisableMetaFlow(
                                  isGrievanceCategory ? "grievance" : "report",
                                )
                              }
                              className="h-8 px-2.5 border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-bold shrink-0"
                            >
                              {activatingMetaFlowId ===
                              `disable:${isGrievanceCategory ? "grievance" : "report"}` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                "Disable"
                              )}
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(activatingMetaFlowId)}
                            onClick={() =>
                              handleSetActiveMetaFlow(
                                flow,
                                isGrievanceCategory ? "grievance" : "report",
                              )
                            }
                            className="w-full bg-slate-900 hover:bg-black text-white h-8 text-xs font-bold"
                          >
                            {isActivating ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                                Activating...
                              </>
                            ) : isGrievanceCategory ? (
                              "Set as Active Grievance Flow"
                            ) : (
                              "Set as Active Report Flow"
                            )}
                          </Button>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        onCancel={() => {
          if (loadingAction?.action === "delete" || isDeletingBulk) return;
          setConfirmDialog((prev) => ({
            ...prev,
            isOpen: false,
            error: null,
          }));
        }}
        onConfirm={confirmDialog.onConfirm}
        title={confirmDialog.title}
        message={confirmDialog.message}
        confirmText={confirmDialog.confirmText}
        loadingText={confirmDialog.loadingText}
        error={confirmDialog.error}
        isLoading={
          loadingAction?.action === "delete" || isDeletingBulk
        }
        variant={confirmDialog.variant}
      />

      {simulatorState.isOpen && (
        <FlowSimulator
          nodes={simulatorState.flow.nodes || []}
          edges={simulatorState.flow.edges || []}
          flowName={
            simulatorState.flow.flowName ||
            simulatorState.flow.name ||
            "Flow Simulation"
          }
          companyId={companyId}
          onClose={() => setSimulatorState({ isOpen: false, flow: null })}
        />
      )}
    </div>
  );
}
