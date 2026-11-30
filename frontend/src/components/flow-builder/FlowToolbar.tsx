"use client";

import { useState, useEffect, useCallback } from "react";
import { FlowNode, FlowEdge, Flow, BackendFlow } from "@/types/flowTypes";
import {
  transformToBackendFormat,
  transformFromBackendFormat,
} from "@/lib/flowTransform";
import { validateFlow } from "@/lib/flowValidation";
import { Button } from "@/components/ui/button";
import {
  Save,
  FolderOpen,
  Play,
  Download,
  Upload,
  Undo,
  Redo,
  Settings,
  CheckCircle2,
  X,
  FileCode2,
  Database,
} from "lucide-react";
import { toast } from "react-hot-toast";
import axios from "axios";
import FlowSimulator from "./FlowSimulator";
import { chatbotFlowApi } from "@/lib/api/chatbotFlow";
import { BUNDLED_FLOW_TEMPLATES, BundledFlowTemplate } from "@/data/flowTemplatesCatalog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface FlowToolbarProps {
  nodes: FlowNode[];
  edges: FlowEdge[];
  onValidate: () => void;
  onNodesChange: (nodes: FlowNode[]) => void;
  onEdgesChange: (edges: FlowEdge[]) => void;
  showSave?: boolean;
  onSave?: (nodes: FlowNode[], edges: FlowEdge[], name: string) => void;
  name?: string;
  showName?: boolean;
}

// History management
let history: { nodes: FlowNode[]; edges: FlowEdge[] }[] = [];
let historyIndex = -1;

function sanitizeImportedFlow(
  rawNodes: any[],
  rawEdges: any[],
): {
  nodes: FlowNode[];
  edges: FlowEdge[];
  skippedNodes: number;
  skippedEdges: number;
} {
  const nodes: FlowNode[] = [];
  let skippedNodes = 0;

  for (const rawNode of Array.isArray(rawNodes) ? rawNodes : []) {
    if (
      !rawNode ||
      typeof rawNode !== "object" ||
      typeof rawNode.id !== "string" ||
      !rawNode.id.trim() ||
      typeof rawNode.type !== "string" ||
      !rawNode.type.trim() ||
      !rawNode.data ||
      typeof rawNode.data !== "object" ||
      !rawNode.position ||
      typeof rawNode.position.x !== "number" ||
      typeof rawNode.position.y !== "number"
    ) {
      skippedNodes++;
      continue;
    }

    nodes.push({
      ...rawNode,
      id: rawNode.id.trim(),
      data: { ...rawNode.data },
      position: {
        x: rawNode.position.x,
        y: rawNode.position.y,
      },
    } as FlowNode);
  }

  const validNodeIds = new Set(nodes.map((node) => node.id));
  const edges = (Array.isArray(rawEdges) ? rawEdges : []).filter((rawEdge) => {
    return (
      rawEdge &&
      typeof rawEdge === "object" &&
      typeof rawEdge.id === "string" &&
      typeof rawEdge.source === "string" &&
      typeof rawEdge.target === "string" &&
      validNodeIds.has(rawEdge.source) &&
      validNodeIds.has(rawEdge.target)
    );
  }) as FlowEdge[];

  return {
    nodes,
    edges,
    skippedNodes,
    skippedEdges: (Array.isArray(rawEdges) ? rawEdges : []).length - edges.length,
  };
}

export default function FlowToolbar({
  nodes,
  edges,
  onValidate,
  onNodesChange,
  onEdgesChange,
  showSave = true,
  onSave,
  name,
  showName = true,
}: FlowToolbarProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [flowName, setFlowName] = useState("Untitled Flow");
  const [showSettings, setShowSettings] = useState(false);
  const [showTestDialog, setShowTestDialog] = useState(false);
  const [showLoadDialog, setShowLoadDialog] = useState(false);
  const [savedFlows, setSavedFlows] = useState<any[]>([]);
  const [localDraftFlow, setLocalDraftFlow] = useState<Flow | null>(null);
  const [loadingSavedId, setLoadingSavedId] = useState<string | null>(null);

  // Sync name from props
  useEffect(() => {
    if (name) setFlowName(name);
  }, [name]);

  // Settings state
  const [flowType, setFlowType] = useState("grievance");
  const [defaultLanguage, setDefaultLanguage] = useState("en");
  const [enableTypingIndicator, setEnableTypingIndicator] = useState(true);
  const [enableReadReceipts, setEnableReadReceipts] = useState(true);

  // Save current state to history
  const saveToHistory = () => {
    // Remove any future history if we're not at the end
    if (historyIndex < history.length - 1) {
      history = history.slice(0, historyIndex + 1);
    }

    // Add current state
    history.push({ nodes: [...nodes], edges: [...edges] });
    historyIndex = history.length - 1;

    // Limit history to 50 states
    if (history.length > 50) {
      history.shift();
      historyIndex--;
    }
  };

  const handleUndo = useCallback(() => {
    if (historyIndex > 0) {
      historyIndex--;
      const state = history[historyIndex];
      onNodesChange(state.nodes);
      onEdgesChange(state.edges);
      toast.success("Undo");
    } else {
      toast.error("Nothing to undo");
    }
  }, [onNodesChange, onEdgesChange]);

  const handleRedo = useCallback(() => {
    if (historyIndex < history.length - 1) {
      historyIndex++;
      const state = history[historyIndex];
      onNodesChange(state.nodes);
      onEdgesChange(state.edges);
      toast.success("Redo");
    } else {
      toast.error("Nothing to redo");
    }
  }, [onNodesChange, onEdgesChange]);

  // Listen for keyboard shortcuts from FlowCanvas
  useEffect(() => {
    const handleUndoEvent = () => handleUndo();
    const handleRedoEvent = () => handleRedo();

    window.addEventListener("flowbuilder:undo", handleUndoEvent);
    window.addEventListener("flowbuilder:redo", handleRedoEvent);

    return () => {
      window.removeEventListener("flowbuilder:undo", handleUndoEvent);
      window.removeEventListener("flowbuilder:redo", handleRedoEvent);
    };
  }, [nodes, edges, handleUndo, handleRedo]);

  const applyFlowPayload = (rawData: any, fallbackName = "Imported Flow"): boolean => {
    let payload = rawData;

    if (!payload?.nodes && !payload?.steps && payload?.data) {
      payload = payload.data;
    }
    if (Array.isArray(payload)) {
      payload = payload[0];
    }
    if (!payload) {
      toast.error("Flow data is empty or invalid.");
      return false;
    }

    let importedNodes: FlowNode[] = [];
    let importedEdges: FlowEdge[] = [];
    let resolvedName = fallbackName;
    let skippedNodes = 0;
    let skippedEdges = 0;

    if (payload.nodes && Array.isArray(payload.nodes) && payload.nodes.length > 0) {
      const mappedNodes = payload.nodes.map((node: any) => {
        const data = { ...node.data };
        if (node.type === "userInput" && node.data?.promptMessage) {
          data.messageText = node.data.promptMessage;
        }
        if (node.type === "end" && node.data?.message) {
          data.endMessage = node.data.message;
        }
        if (node.type === "textMessage" && node.data?.text) {
          data.messageText = node.data.text;
        }
        if (node.type === "buttonMessage" && node.data?.text) {
          data.messageText = node.data.text;
        }
        return { ...node, data };
      });
      const sanitized = sanitizeImportedFlow(mappedNodes, payload.edges || []);
      importedNodes = sanitized.nodes;
      importedEdges = sanitized.edges;
      skippedNodes = sanitized.skippedNodes;
      skippedEdges = sanitized.skippedEdges;
      resolvedName = (
        payload.metadata?.name ||
        payload.name ||
        payload.flowName ||
        fallbackName
      ).toString();
    } else if (payload.steps && Array.isArray(payload.steps)) {
      const sanitizedData = JSON.parse(
        JSON.stringify(payload),
        (_key, value) => (value && typeof value === "object" && value.$oid ? value.$oid : value),
      );
      const transformed = transformFromBackendFormat(sanitizedData as BackendFlow);
      const sanitized = sanitizeImportedFlow(transformed.nodes, transformed.edges);
      importedNodes = sanitized.nodes;
      importedEdges = sanitized.edges;
      skippedNodes = sanitized.skippedNodes;
      skippedEdges = sanitized.skippedEdges;
      resolvedName = (transformed.metadata?.name || payload.flowName || fallbackName).toString();
    } else {
      toast.error('Unknown flow format. Flow must contain "nodes" or "steps".');
      return false;
    }

    if (importedNodes.length === 0) {
      toast.error("Load failed: no valid nodes were found in this flow.");
      return false;
    }

    if (skippedNodes > 0 || skippedEdges > 0) {
      toast.error(
        `Loaded with warnings: skipped ${skippedNodes} invalid node(s) and ${skippedEdges} broken connection(s).`,
      );
    }

    const resolvedDescription = String(
      payload.metadata?.description || payload.flowDescription || payload.description || "",
    );
    saveToHistory();
    onNodesChange(importedNodes);
    onEdgesChange(importedEdges);
    setFlowName(resolvedName);
    window.dispatchEvent(
      new CustomEvent("flow:metaLoaded", {
        detail: { name: resolvedName, description: resolvedDescription },
      }),
    );
    toast.success(`Flow "${resolvedName}" loaded (${importedNodes.length} nodes)`);
    return true;
  };

  const handleLoad = async () => {
    setShowLoadDialog(true);
    try {
      const rawDraft = localStorage.getItem("flowbuilder_current_flow");
      setLocalDraftFlow(rawDraft ? JSON.parse(rawDraft) : null);
    } catch {
      setLocalDraftFlow(null);
    }

    try {
      setIsLoading(true);
      const response = await chatbotFlowApi.getAllFlows();
      const list = Array.isArray(response?.data) ? response.data : [];
      setSavedFlows(list);
    } catch (error) {
      console.error("Load saved flows error:", error);
      setSavedFlows([]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadBundledTemplate = (template: BundledFlowTemplate) => {
    if (applyFlowPayload(template.flow, template.name)) {
      setShowLoadDialog(false);
    }
  };

  const handleLoadSavedFlow = async (flowSummary: any) => {
    try {
      setLoadingSavedId(flowSummary._id);
      const response = await chatbotFlowApi.getFlowById(flowSummary._id);
      const fullFlow = response?.data || flowSummary;
      if (applyFlowPayload(fullFlow, flowSummary.flowName || "Saved Flow")) {
        setShowLoadDialog(false);
      }
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Failed to load saved flow");
    } finally {
      setLoadingSavedId(null);
    }
  };

  const handleLoadLocalDraft = () => {
    if (!localDraftFlow) return;
    if (applyFlowPayload(localDraftFlow, localDraftFlow.metadata?.name || "Local Draft")) {
      setShowLoadDialog(false);
    }
  };

  const handleTest = () => {
    // Validate first
    const flow: Flow = {
      metadata: {
        name: flowName,
        companyId: "",
        version: 1,
        isActive: false,
      },
      nodes,
      edges,
    };

    const validation = validateFlow(flow);

    if (!validation.isValid) {
      toast.error("Please fix validation errors before testing");
      onValidate();
      return;
    }

    // Show WhatsApp simulator
    setShowTestDialog(true);
  };

  const handleSave = async () => {
    // If a custom onSave handler is provided, use it
    if (onSave) {
      onSave(nodes, edges, flowName);
      return;
    }

    // Save to history before saving
    saveToHistory();

    // Validate first
    const flow: Flow = {
      metadata: {
        name: flowName,
        companyId: "", // Will be set from user context
        version: 1,
        isActive: false,
      },
      nodes,
      edges,
    };

    const validation = validateFlow(flow);

    if (!validation.isValid) {
      toast.error(`Cannot save: Flow has ${validation.errors.length} error(s)`);
      validation.errors.slice(0, 3).forEach((error) => {
        toast.error(error.message, { duration: 2000 });
      });
      return;
    }

    try {
      setIsSaving(true);

      // Save to localStorage as backup
      localStorage.setItem("flowbuilder_current_flow", JSON.stringify(flow));

      // Transform to backend format
      const backendFlow = transformToBackendFormat(flow);

      // Try to save to backend
      try {
        const response = backendFlow._id
          ? await axios.put(
              `/api/chatbot-flows/${backendFlow._id}`,
              backendFlow,
            )
          : await axios.post("/api/chatbot-flows", backendFlow);

        if (response.data.success) {
          toast.success(
            `✅ Flow saved successfully!${backendFlow._id ? " (Updated)" : " (Created)"}`,
          );
          // Update id in metadata if it was a new flow
          if (!backendFlow._id && response.data.data?._id) {
            onNodesChange(nodes.map((n) => ({ ...n }))); // Just trigger a refresh of state
          }
        } else {
          toast.success("✅ Flow saved locally");
        }
      } catch (apiError: any) {
        console.error("API Save error:", apiError);
        const errorMsg =
          apiError.response?.data?.message || apiError.message || "API error";
        toast.error(`❌ Failed to save to server: ${errorMsg}`);
        toast.success("✅ Flow saved locally as backup");
      }
    } catch (error: any) {
      console.error("Save error:", error);
      toast.error("Failed to save flow");
    } finally {
      setIsSaving(false);
    }
  };

  const handleExport = () => {
    const flow: Flow = {
      metadata: {
        name: flowName,
        companyId: "",
        version: 1,
        isActive: false,
      },
      nodes,
      edges,
    };

    const dataStr = JSON.stringify(flow, null, 2);
    const dataBlob = new Blob([dataStr], { type: "application/json" });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${flowName.replace(/\s+/g, "_")}.json`;
    link.click();
    URL.revokeObjectURL(url);

    toast.success("Flow exported successfully");
  };

  const handleImport = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = (e: any) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const fileContent = event.target?.result as string;
          const rawData = JSON.parse(fileContent);
          applyFlowPayload(rawData, "Imported Flow");
        } catch (error: any) {
          console.error("Import error:", error);
          toast.error(`Invalid flow file: ${error.message}`);
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  return (
    <>
      <div className="bg-white border-b border-gray-200 px-3 sm:px-4 py-3">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          {/* Left Section - Flow Name */}
          <div className="flex w-full xl:w-auto items-start sm:items-center gap-2 sm:gap-3 min-w-0">
            {showName && (
              <input
                type="text"
                value={flowName}
                onChange={(e) => setFlowName(e.target.value)}
                className="text-base sm:text-lg font-semibold bg-transparent border-none focus:outline-none focus:ring-2 focus:ring-purple-500 rounded px-2 py-1 min-w-[140px] max-w-[50vw] sm:max-w-none"
                placeholder="Flow Name"
              />
            )}
            <span className="text-xs sm:text-sm text-gray-500 whitespace-nowrap">
              {nodes.length} node{nodes.length !== 1 ? "s" : ""}, {edges.length}{" "}
              connection
              {edges.length !== 1 ? "s" : ""}
            </span>
          </div>

          {/* Right Section - Actions */}
          <div className="flex w-full xl:w-auto items-center gap-2 overflow-x-auto pb-1">
            {/* Undo */}
            <Button
              variant="ghost"
              size="sm"
              onClick={handleUndo}
              disabled={historyIndex <= 0}
              title="Undo (Ctrl+Z)"
            >
              <Undo className="w-4 h-4" />
            </Button>

            {/* Redo */}
            <Button
              variant="ghost"
              size="sm"
              onClick={handleRedo}
              disabled={historyIndex >= history.length - 1}
              title="Redo (Ctrl+Y)"
            >
              <Redo className="w-4 h-4" />
            </Button>

            <div className="w-px h-6 bg-gray-300 mx-1 hidden sm:block" />

            {/* Load */}
            <Button
              variant="outline"
              size="sm"
              onClick={handleLoad}
              className="gap-2 shrink-0"
              disabled={isLoading}
              title="Load saved flow"
            >
              <FolderOpen className="w-4 h-4" />
              {isLoading ? "Loading..." : "Load"}
            </Button>

            {/* Test */}
            <Button
              variant="outline"
              size="sm"
              onClick={handleTest}
              className="gap-2 shrink-0"
              disabled={nodes.length === 0 || isTesting}
              title="Test flow"
            >
              <Play className="w-4 h-4" />
              {isTesting ? "Testing..." : "Test"}
            </Button>

            {/* Settings */}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowSettings(!showSettings)}
              title="Flow settings"
              className={showSettings ? "bg-gray-100" : ""}
            >
              <Settings className="w-4 h-4" />
            </Button>

            <div className="w-px h-6 bg-gray-300 mx-1 hidden sm:block" />

            {/* Validate */}
            <Button
              variant="outline"
              size="sm"
              onClick={onValidate}
              className="gap-2 shrink-0"
            >
              <CheckCircle2 className="w-4 h-4" />
              Validate
            </Button>

            {/* Export */}
            <Button
              variant="outline"
              size="sm"
              onClick={handleExport}
              className="gap-2 shrink-0"
              disabled={nodes.length === 0}
              title="Export as JSON"
            >
              <Download className="w-4 h-4" />
            </Button>

            {/* Import */}
            <Button
              variant="outline"
              size="sm"
              onClick={handleImport}
              className="gap-2 shrink-0"
              title="Import from JSON"
            >
              <Upload className="w-4 h-4" />
            </Button>

            {/* Save */}
            {showSave && (
              <Button
                size="sm"
                onClick={handleSave}
                disabled={isSaving || nodes.length === 0}
                className="gap-2 shrink-0 bg-purple-600 hover:bg-purple-700"
              >
                <Save className="w-4 h-4" />
                {isSaving ? "Saving..." : "Save"}
              </Button>
            )}
          </div>
        </div>

        {/* Settings Panel */}
        {showSettings && (
          <div className="mt-3 p-4 bg-gray-50 rounded-lg border border-gray-200">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-sm">Flow Settings</h3>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowSettings(false)}
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-gray-700 mb-1 font-medium">
                  Flow Type
                </label>
                <select
                  className="w-full border border-gray-300 rounded px-3 py-1.5"
                  value={flowType}
                  onChange={(e) => setFlowType(e.target.value)}
                >
                  <option value="grievance">Grievance</option>
                  <option value="appointment">Appointment</option>
                  <option value="tracking">Tracking</option>
                  <option value="custom">Custom</option>
                </select>
              </div>
              <div>
                <label className="block text-gray-700 mb-1 font-medium">
                  Default Language
                </label>
                <select
                  className="w-full border border-gray-300 rounded px-3 py-1.5"
                  value={defaultLanguage}
                  onChange={(e) => setDefaultLanguage(e.target.value)}
                >
                  <option value="en">English</option>
                  <option value="hi">Hindi</option>
                  <option value="or">Odia</option>
                  <option value="mr">Marathi</option>
                </select>
              </div>
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    className="rounded"
                    checked={enableTypingIndicator}
                    onChange={(e) => setEnableTypingIndicator(e.target.checked)}
                  />
                  <span>Enable typing indicator</span>
                </label>
              </div>
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    className="rounded"
                    checked={enableReadReceipts}
                    onChange={(e) => setEnableReadReceipts(e.target.checked)}
                  />
                  <span>Enable read receipts</span>
                </label>
              </div>
              <div className="pt-2 border-t">
                <p className="text-xs text-gray-600">
                  <strong>Current settings:</strong> {flowType} flow in{" "}
                  {defaultLanguage === "en"
                    ? "English"
                    : defaultLanguage === "hi"
                      ? "Hindi"
                      : defaultLanguage === "or"
                        ? "Odia"
                        : "Marathi"}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Keyboard Shortcuts Hint */}
        <div className="mt-2 text-xs text-gray-500 hidden sm:block">
          <span className="font-medium">Shortcuts:</span> Ctrl+S to validate •
          Ctrl+Z undo • Ctrl+Y redo • Delete to remove node
        </div>
      </div>

      {/* WhatsApp Flow Simulator */}
      {showTestDialog && (
        <FlowSimulator
          nodes={nodes}
          edges={edges}
          flowName={flowName}
          onClose={() => setShowTestDialog(false)}
        />
      )}

      {/* Load Template / Saved Flow Dialog */}
      <Dialog open={showLoadDialog} onOpenChange={setShowLoadDialog}>
        <DialogContent className="w-[96vw] sm:w-full max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Load Flow Template or Saved Flow</DialogTitle>
            <DialogDescription>
              Pick a pre-built company template or load an existing flow saved in the portal.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5 text-sm">
            {/* Available Templates */}
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                <FileCode2 className="w-4 h-4 text-indigo-600" />
                <span>Available Flow Templates ({BUNDLED_FLOW_TEMPLATES.length})</span>
              </div>
              <div className="grid grid-cols-1 gap-2">
                {BUNDLED_FLOW_TEMPLATES.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 hover:border-indigo-300 hover:bg-indigo-50/40 transition-colors"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-semibold text-slate-900 truncate">{tpl.name}</p>
                      <p className="text-xs text-slate-500 line-clamp-2">{tpl.description}</p>
                      <div className="flex flex-wrap gap-1.5 pt-1 text-[11px] text-slate-600">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium">
                          {tpl.companyLabel}
                        </span>
                        <span className="rounded bg-indigo-50 text-indigo-700 px-1.5 py-0.5 font-medium">
                          {tpl.languages.map((l) => l.toUpperCase()).join(" / ")}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5">
                          {tpl.nodeCount} nodes • {tpl.edgeCount} links
                        </span>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      className="shrink-0"
                      onClick={() => handleLoadBundledTemplate(tpl)}
                    >
                      Use Template
                    </Button>
                  </div>
                ))}
              </div>
            </div>

            {/* Saved Flows from Backend */}
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                <Database className="w-4 h-4 text-emerald-600" />
                <span>Saved Flows ({savedFlows.length})</span>
              </div>
              {isLoading ? (
                <p className="text-xs text-slate-500 py-2">Loading saved flows...</p>
              ) : savedFlows.length === 0 ? (
                <p className="text-xs text-slate-500 rounded-lg border border-dashed border-slate-200 p-3">
                  No saved flows found in database yet. Select a template above or import a JSON file, then click Save.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2 max-h-56 overflow-y-auto">
                  {savedFlows.map((flowItem) => (
                    <div
                      key={flowItem._id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 hover:border-emerald-300 hover:bg-emerald-50/30 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-slate-900 truncate">{flowItem.flowName}</p>
                          {flowItem.isActive && (
                            <span className="rounded-full bg-emerald-100 text-emerald-700 px-2 py-0.5 text-[10px] font-bold">
                              ACTIVE
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500">
                          {flowItem.companyId?.name || "Company"} • {flowItem.flowType || "custom"}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={loadingSavedId === flowItem._id}
                        onClick={() => handleLoadSavedFlow(flowItem)}
                      >
                        {loadingSavedId === flowItem._id ? "Loading..." : "Load Flow"}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Local Browser Draft */}
            {localDraftFlow && (
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Local Browser Draft
                </p>
                <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {localDraftFlow.metadata?.name || "Unsaved Draft"}
                    </p>
                    <p className="text-xs text-slate-600">
                      {localDraftFlow.nodes?.length || 0} nodes saved in this browser
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={handleLoadLocalDraft}>
                    Restore Draft
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
