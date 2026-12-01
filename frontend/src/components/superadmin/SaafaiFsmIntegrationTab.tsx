"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Save,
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

  const applyResponse = (data: IntegrationConfigResponse) => {
    setEnabled(Boolean(data.enabled));
    setBaseUrl(data.baseUrl || "");
    setAuthHeader(data.authHeader || "x-api-key");
    setTimeoutMs(Number(data.timeoutMs || 5000));
    setHasApiKey(Boolean(data.hasApiKey));
    setApiKeyMasked(data.apiKeyMasked || "");
    setSource(data.source || "env");
    setApiKey("");
  };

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

  if (loading) {
    return (
      <Card className="border border-slate-200 shadow-sm bg-white h-full">
        <CardContent className="py-16 flex justify-center">
          <LoadingSpinner />
        </CardContent>
      </Card>
    );
  }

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
                {source === "database" ? "Saved in DB" : "Not Saved Yet"}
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

            <Button type="submit" disabled={saving} className="text-xs gap-1.5 w-full sm:w-auto">
              <Save className="w-3.5 h-3.5" />
              {saving ? "Saving..." : `Save ${integrationKey === "saafai" ? "Saafai" : "FSM"} Settings`}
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
    </div>
  );
}
