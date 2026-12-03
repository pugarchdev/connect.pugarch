"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Link2,
  Save,
  Search,
  Server,
  Wrench,
} from "lucide-react";
import toast from "react-hot-toast";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import LoadingSpinner from "@/components/ui/LoadingSpinner";

interface IntegrationConfigResponse {
  key: string;
  name: string;
  enabled: boolean;
  baseUrl: string;
  authHeader: "x-api-key" | "authorization-bearer";
  timeoutMs: number;
  hasApiKey: boolean;
  apiKey?: string;
  apiKeyMasked: string;
  source: "database" | "env";
}

interface SingleIntegrationCardProps {
  integrationKey: "saafai" | "fsm";
  title: string;
  description: string;
  baseUrlPlaceholder: string;
  apiKeyLabel: string;
  apiKeyPlaceholder: string;
  icon: React.ReactNode;
}

function SingleIntegrationCard({
  integrationKey,
  title,
  description,
  baseUrlPlaceholder,
  apiKeyLabel,
  apiKeyPlaceholder,
  icon,
}: SingleIntegrationCardProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [authHeader, setAuthHeader] = useState<"x-api-key" | "authorization-bearer">("x-api-key");
  const [timeoutMs, setTimeoutMs] = useState(5000);

  const [hasApiKey, setHasApiKey] = useState(false);
  const [apiKeyMasked, setApiKeyMasked] = useState("");
  const [source, setSource] = useState<"database" | "env">("env");
  const [showApiKey, setShowApiKey] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<{
    enabled: boolean;
    baseUrl: string;
    apiKey: string;
    authHeader: "x-api-key" | "authorization-bearer";
    timeoutMs: number;
  } | null>(null);

  const applyResponse = (data: IntegrationConfigResponse) => {
    const nextEnabled = Boolean(data.enabled);
    const nextBaseUrl = data.baseUrl || "";
    const nextAuthHeader = data.authHeader || "x-api-key";
    const nextTimeoutMs = Number(data.timeoutMs || 5000);
    const nextApiKey = data.apiKey || "";
    const nextSource = data.source || "env";

    setEnabled(nextEnabled);
    setBaseUrl(nextBaseUrl);
    setAuthHeader(nextAuthHeader);
    setTimeoutMs(nextTimeoutMs);
    setHasApiKey(Boolean(data.hasApiKey));
    setApiKeyMasked(data.apiKeyMasked || "");
    setSource(nextSource);
    setApiKey(nextApiKey);
    setSavedSnapshot(
      nextSource === "database"
        ? {
            enabled: nextEnabled,
            baseUrl: nextBaseUrl,
            apiKey: nextApiKey,
            authHeader: nextAuthHeader,
            timeoutMs: nextTimeoutMs,
          }
        : null
    );
  };

  const isSavedInDb = source === "database" && savedSnapshot !== null;
  const hasChanges =
    !isSavedInDb ||
    enabled !== savedSnapshot.enabled ||
    baseUrl.trim() !== savedSnapshot.baseUrl.trim() ||
    apiKey.trim() !== savedSnapshot.apiKey.trim() ||
    authHeader !== savedSnapshot.authHeader ||
    (Number(timeoutMs) || 5000) !== savedSnapshot.timeoutMs;

  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{
        success: boolean;
        data: IntegrationConfigResponse;
      }>(`/integrations/${integrationKey}`);
      if (res.success && res.data) {
        applyResponse(res.data);
      }
    } catch (err: any) {
      toast.error(err?.message || `Failed to load ${title} settings`);
    } finally {
      setLoading(false);
    }
  }, [integrationKey, title]);

  useEffect(() => {
    void fetchConfig();
  }, [fetchConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (enabled && !baseUrl.trim()) {
      toast.error(`${title} API Base URL is required when enabled`);
      return;
    }
    if (enabled && !apiKey.trim() && !hasApiKey) {
      toast.error(`${apiKeyLabel} is required when enabled`);
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: integrationKey === "saafai" ? "Saafai" : "FSM",
        enabled,
        baseUrl: baseUrl.trim(),
        authHeader,
        timeoutMs: Number(timeoutMs) || 5000,
      };
      if (apiKey.trim()) payload.apiKey = apiKey.trim();

      const res = await apiClient.put<{
        success: boolean;
        data: IntegrationConfigResponse;
        message?: string;
      }>(`/integrations/${integrationKey}`, payload);

      if (res.success && res.data) {
        applyResponse(res.data);
        toast.success(res.message || `${title} settings saved to database`);
      }
    } catch (err: any) {
      toast.error(err?.message || `Failed to save ${title} settings`);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await apiClient.post<{
        success: boolean;
        message?: string;
      }>(`/integrations/${integrationKey}/test`);
      if (res.success) {
        toast.success(res.message || `${title} endpoint reachable`);
      } else {
        toast.error(res.message || `${title} endpoint returned an error`);
      }
    } catch (err: any) {
      toast.error(err?.message || "Connection test failed");
    } finally {
      setTesting(false);
    }
  };

  return (
    <form onSubmit={handleSave} autoComplete="off" className="h-full">
      <Card className="border border-slate-200 shadow-sm bg-white h-full flex flex-col">
        <CardHeader className="border-b border-slate-100 bg-slate-50/60 p-4 sm:p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
              <div className="shrink-0">{icon}</div>
              <div className="min-w-0">
                <CardTitle className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  {title}
                </CardTitle>
                <CardDescription className="text-xs text-slate-500 mt-0.5 line-clamp-2">
                  {description}
                </CardDescription>
              </div>
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-1 sm:pt-0">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap ${
                  source === "database"
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-amber-50 text-amber-700 border-amber-200"
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                {loading ? "Loading..." : source === "database" ? "Saved in DB" : "Not Saved Yet"}
              </span>

              <div className="flex items-center gap-2 pl-2.5 border-l border-slate-200">
                <Label
                  htmlFor={`${integrationKey}-enabled`}
                  className="text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Enabled
                </Label>
                <Switch
                  id={`${integrationKey}-enabled`}
                  checked={enabled}
                  onCheckedChange={setEnabled}
                />
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-4 sm:p-6 space-y-5 flex-1 flex flex-col justify-between">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
            <div className="space-y-1.5 sm:col-span-2">
              <Label
                htmlFor={`${integrationKey}-base-url`}
                className="text-xs font-semibold text-slate-700 flex items-center gap-1.5"
              >
                <Server className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                API Base URL
              </Label>
              <Input
                id={`${integrationKey}-base-url`}
                name={`${integrationKey}-base-url`}
                type="url"
                autoComplete="off"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={baseUrlPlaceholder}
                className="font-mono text-xs bg-white"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label
                htmlFor={`${integrationKey}-api-key`}
                className="text-xs font-semibold text-slate-700 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  {apiKeyLabel}
                </span>
                {hasApiKey && (
                  <span className="text-[11px] font-mono text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                    Current: {apiKeyMasked}
                  </span>
                )}
              </Label>
              <div className="relative">
                <Input
                  id={`${integrationKey}-api-key`}
                  name={`${integrationKey}-api-key`}
                  type={showApiKey ? "text" : "password"}
                  autoComplete="new-password"
                  data-lpignore="true"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    hasApiKey
                      ? "Leave blank to keep existing key, or paste new key to rotate"
                      : apiKeyPlaceholder
                  }
                  className="font-mono text-xs pr-10 bg-white"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                  aria-label={showApiKey ? "Hide API key" : "Show API key"}
                >
                  {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor={`${integrationKey}-auth-header`}
                className="text-xs font-semibold text-slate-700"
              >
                Auth Header Format
              </Label>
              <select
                id={`${integrationKey}-auth-header`}
                value={authHeader}
                onChange={(e) =>
                  setAuthHeader(
                    e.target.value === "authorization-bearer" ? "authorization-bearer" : "x-api-key"
                  )
                }
                className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              >
                <option value="x-api-key">x-api-key: &lt;key&gt;</option>
                <option value="authorization-bearer">Authorization: Bearer &lt;key&gt;</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor={`${integrationKey}-timeout`}
                className="text-xs font-semibold text-slate-700"
              >
                Request Timeout (ms)
              </Label>
              <Input
                id={`${integrationKey}-timeout`}
                type="number"
                min={500}
                max={60000}
                step={500}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="text-xs font-mono bg-white"
              />
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 pt-4 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              onClick={handleTest}
              disabled={testing || !baseUrl.trim()}
              className="text-xs gap-1.5 w-full sm:w-auto"
            >
              <Activity className="w-3.5 h-3.5" />
              {testing ? "Testing..." : "Test Connection"}
            </Button>

            <Button
              type="submit"
              disabled={saving || (isSavedInDb && !hasChanges)}
              className="text-xs gap-1.5 w-full sm:w-auto"
            >
              {isSavedInDb && !hasChanges ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Saved
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  {saving
                    ? isSavedInDb
                      ? "Updating..."
                      : "Saving..."
                    : `${isSavedInDb ? "Update" : "Save"} ${integrationKey === "saafai" ? "Saafai" : "FSM"} Settings`}
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}

interface SaafaiFsmIntegrationTabProps {
  companyId?: string | null;
}

interface ReportDefinition {
  reportKey: string;
  title: string;
  description?: string;
  formats: string[];
  defaultFormat?: string;
  requiresDateRange?: boolean;
}

interface UserContextData {
  portalKey: "saafai" | "fsm";
  portalLabel: string;
  found: boolean;
  user?: { id: string; name: string; phone: string };
  companies: Array<{
    companyId: string;
    companyName: string;
    role: string;
    reports: ReportDefinition[];
  }>;
}

function ReportTesterCard() {
  const [portalKey, setPortalKey] = useState<"saafai" | "fsm">("saafai");
  const [phone, setPhone] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [contextData, setContextData] = useState<UserContextData | null>(null);
  const [selectedReportKey, setSelectedReportKey] = useState("");
  const [format, setFormat] = useState("pdf");
  const [fromDate, setFromDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lastDownload, setLastDownload] = useState<{
    fileName: string;
    downloadUrl: string;
  } | null>(null);

  const activeCompany = contextData?.companies?.[0];
  const reports = activeCompany?.reports || [];
  const selectedReport = reports.find((r) => r.reportKey === selectedReportKey) || reports[0];

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phone.trim()) {
      toast.error("Enter a mobile number to check");
      return;
    }
    setLookingUp(true);
    setContextData(null);
    setLastDownload(null);
    try {
      const res = await apiClient.post<{ success: boolean; data: UserContextData }>(
        `/integrations/${portalKey}/user-context`,
        { phone: phone.trim() }
      );
      if (res.success && res.data) {
        setContextData(res.data);
        const firstReport = res.data.companies?.[0]?.reports?.[0];
        if (firstReport) {
          setSelectedReportKey(firstReport.reportKey);
          setFormat(firstReport.defaultFormat || "pdf");
        } else {
          setSelectedReportKey("");
        }
        if (!res.data.found) {
          toast.error("User not found or does not have report permissions");
        } else {
          toast.success(`Found ${res.data.user?.name || "user"} (${res.data.companies?.[0]?.role})`);
        }
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to look up user context");
    } finally {
      setLookingUp(false);
    }
  };

  const handleGenerate = async () => {
    if (!activeCompany || !selectedReport) return;
    setGenerating(true);
    try {
      const res = await apiClient.post<{
        success: boolean;
        data: { fileName: string; mimeType: string; downloadUrl: string };
      }>(`/integrations/${portalKey}/reports/generate`, {
        phone: phone.trim(),
        companyId: activeCompany.companyId,
        reportKey: selectedReport.reportKey,
        format,
        ...(selectedReport.requiresDateRange ? { fromDate, toDate } : {}),
      });

      if (res.success && res.data?.downloadUrl) {
        setLastDownload({
          fileName: res.data.fileName,
          downloadUrl: res.data.downloadUrl,
        });
        toast.success(`Generated ${res.data.fileName}`);
        window.open(res.data.downloadUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate report");
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Card className="border border-slate-200 shadow-sm bg-white">
      <CardHeader className="border-b border-slate-100 bg-slate-50/60 p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-blue-50 text-blue-600 border border-blue-200">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <CardTitle className="text-sm sm:text-base font-bold text-slate-900">
              Test Report Lookup &amp; Download
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 mt-0.5">
              Test user recognition by phone number, inspect permitted reports, and download PDF/XLSX/CSV files.
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-4 sm:p-6 space-y-5">
        <form onSubmit={handleLookup} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-3 space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">Portal</Label>
            <select
              value={portalKey}
              onChange={(e) => setPortalKey(e.target.value === "fsm" ? "fsm" : "saafai")}
              className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs text-slate-800"
            >
              <option value="saafai">Saafai Portal</option>
              <option value="fsm">FSM Portal</option>
            </select>
          </div>

          <div className="sm:col-span-6 space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">User Mobile Number</Label>
            <Input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="e.g. 9503670561 or 919503670561"
              className="font-mono text-xs bg-white"
            />
          </div>

          <div className="sm:col-span-3">
            <Button type="submit" disabled={lookingUp} className="w-full text-xs gap-1.5">
              <Search className="w-3.5 h-3.5" />
              {lookingUp ? "Checking..." : "Check User"}
            </Button>
          </div>
        </form>

        {contextData?.found && activeCompany && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-bold text-slate-900">{contextData.user?.name}</span>
                <span className="text-slate-500"> · {activeCompany.companyName}</span>
              </div>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                Role: {activeCompany.role} · {reports.length} Reports
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-5 space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Report</Label>
                <select
                  value={selectedReport?.reportKey || ""}
                  onChange={(e) => setSelectedReportKey(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs text-slate-800"
                >
                  {reports.map((r) => (
                    <option key={r.reportKey} value={r.reportKey}>
                      {r.title} {r.requiresDateRange ? "(Date Range)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Format</Label>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs text-slate-800 uppercase"
                >
                  {(selectedReport?.formats || ["pdf", "xlsx", "csv"]).map((f) => (
                    <option key={f} value={f}>
                      {f.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>

              {selectedReport?.requiresDateRange && (
                <>
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">From</Label>
                    <Input
                      type="date"
                      value={fromDate}
                      onChange={(e) => setFromDate(e.target.value)}
                      className="text-xs bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label className="text-xs font-semibold text-slate-700">To</Label>
                    <Input
                      type="date"
                      value={toDate}
                      onChange={(e) => setToDate(e.target.value)}
                      className="text-xs bg-white"
                    />
                  </div>
                </>
              )}

              <div className={selectedReport?.requiresDateRange ? "sm:col-span-12 flex justify-end" : "sm:col-span-5"}>
                <Button
                  type="button"
                  onClick={handleGenerate}
                  disabled={generating || !selectedReport}
                  className="w-full sm:w-auto text-xs gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  {generating ? "Generating..." : "Generate & Download"}
                </Button>
              </div>
            </div>

            {lastDownload && (
              <div className="text-xs flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <span className="text-slate-600 truncate">Ready: {lastDownload.fileName}</span>
                <a
                  href={lastDownload.downloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-blue-600 hover:underline shrink-0"
                >
                  Open Download Link
                </a>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function SaafaiFsmIntegrationTab({ companyId }: SaafaiFsmIntegrationTabProps) {
  void companyId;
  return (
    <div className="space-y-5 w-full">
      <div className="rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            Saafai &amp; FSM Integrations
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            PugArch-only external portal integrations. Credentials are stored securely in MongoDB and can be rotated anytime.
          </p>
        </div>
        <span className="self-start sm:self-center text-[11px] font-semibold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 whitespace-nowrap">
          PugArch Exclusive
        </span>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
        <SingleIntegrationCard
          integrationKey="saafai"
          title="Saafai Portal Integration"
          description="Connect Sahaj with Saafai backend APIs."
          baseUrlPlaceholder="https://daily-dash-backend-development.vercel.app/api"
          apiKeyLabel="SAHAJ_INTEGRATION_API_KEY"
          apiKeyPlaceholder="Paste SAHAJ_INTEGRATION_API_KEY from Saafai developer"
          icon={
            <div className="p-2.5 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-200">
              <Link2 className="w-5 h-5" />
            </div>
          }
        />

        <SingleIntegrationCard
          integrationKey="fsm"
          title="FSM Integration"
          description="Connect Sahaj with Field Service Management (FSM) APIs."
          baseUrlPlaceholder="https://fsm-backend.example.com/api"
          apiKeyLabel="FSM Integration API Key"
          apiKeyPlaceholder="Paste FSM Integration API Key"
          icon={
            <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-200">
              <Wrench className="w-5 h-5" />
            </div>
          }
        />
      </div>

      <ReportTesterCard />
    </div>
  );
}
