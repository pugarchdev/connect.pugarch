"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  PhoneCall,
  Save,
  Server,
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

interface PlatformVoiceConfigResponse {
  enabled: boolean;
  baseUrl: string;
  callbackUrl: string;
  timeoutMs: number;
  hasApiKey: boolean;
  hasCallbackSecret: boolean;
  apiKeyMasked: string;
  callbackSecretMasked: string;
  source: "database" | "env";
}

interface VoiceHubSettingsTabProps {
  onSaved?: () => void;
}

export default function VoiceHubSettingsTab({ onSaved }: VoiceHubSettingsTabProps = {}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [callbackSecret, setCallbackSecret] = useState("");
  const [callbackUrl, setCallbackUrl] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(5000);

  const [hasApiKey, setHasApiKey] = useState(false);
  const [hasCallbackSecret, setHasCallbackSecret] = useState(false);
  const [apiKeyMasked, setApiKeyMasked] = useState("");
  const [callbackSecretMasked, setCallbackSecretMasked] = useState("");
  const [source, setSource] = useState<"database" | "env">("env");

  const [showApiKey, setShowApiKey] = useState(false);
  const [showCallbackSecret, setShowCallbackSecret] = useState(false);

  const applyResponse = (data: PlatformVoiceConfigResponse) => {
    setEnabled(Boolean(data.enabled));
    setBaseUrl(data.baseUrl || "");
    setCallbackUrl(data.callbackUrl || "");
    setTimeoutMs(Number(data.timeoutMs || 5000));
    setHasApiKey(Boolean(data.hasApiKey));
    setHasCallbackSecret(Boolean(data.hasCallbackSecret));
    setApiKeyMasked(data.apiKeyMasked || "");
    setCallbackSecretMasked(data.callbackSecretMasked || "");
    setSource(data.source || "env");
    setApiKey("");
    setCallbackSecret("");
  };

  const fetchPlatformConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{
        success: boolean;
        data: PlatformVoiceConfigResponse;
      }>("/voice-config/platform");
      if (res.success && res.data) {
        applyResponse(res.data);
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to load Voice Hub settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchPlatformConfig();
  }, [fetchPlatformConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (enabled && !baseUrl.trim()) {
      toast.error("Voice Hub Base URL is required when Voice Hub is enabled");
      return;
    }
    if (enabled && !apiKey.trim() && !hasApiKey) {
      toast.error("Voice Hub API Key is required when Voice Hub is enabled");
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        enabled,
        baseUrl: baseUrl.trim(),
        callbackUrl: callbackUrl.trim(),
        timeoutMs: Number(timeoutMs) || 5000,
      };
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      if (callbackSecret.trim()) payload.callbackSecret = callbackSecret.trim();

      const res = await apiClient.put<{
        success: boolean;
        data: PlatformVoiceConfigResponse;
      }>("/voice-config/platform", payload);
      if (res.success && res.data) {
        applyResponse(res.data);
        toast.success("Platform Voice Hub settings saved");
        onSaved?.();
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to save Voice Hub settings");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="py-16 flex justify-center">
        <LoadingSpinner text="Loading platform Voice Hub settings..." />
      </div>
    );
  }

  return (
    <form onSubmit={handleSave} className="space-y-5">
      <Card className="rounded-xl border border-slate-200 shadow-sm bg-white overflow-hidden">
        <CardHeader className="bg-slate-900 border-0 px-5 py-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-white/10 rounded-lg flex shrink-0 items-center justify-center border border-white/20">
                <PhoneCall className="w-4 h-4 text-white" />
              </div>
              <div>
                <CardTitle className="text-sm font-bold text-white">
                  Platform Voice Hub Credentials
                </CardTitle>
                <CardDescription className="text-slate-400 text-xs mt-0.5">
                  Configure Voice Hub globally in the database—no server .env edits required for new companies.
                </CardDescription>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-white/10 text-slate-200 border border-white/15">
                Source: {source === "database" ? "Database" : ".env fallback"}
              </span>
              <Button
                type="submit"
                disabled={saving}
                className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg h-9 px-4 text-xs font-bold uppercase tracking-wider"
              >
                <Save className="w-3.5 h-3.5 mr-1.5" />
                {saving ? "Saving..." : "Save Settings"}
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-5 space-y-5">
          <div className="flex items-center justify-between p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="space-y-0.5">
              <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Server className="w-4 h-4 text-indigo-600" />
                Enable Voice Hub Platform-Wide
              </div>
              <p className="text-xs text-slate-500">
                Replaces <code className="font-mono">VOICE_HUB_ENABLED=true</code>. Once enabled, all companies with Voice AI active can place outbound calls.
              </p>
            </div>
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="vh-base-url" className="text-xs font-bold text-slate-700">
                Voice Hub Base URL (<code className="font-mono">VOICE_HUB_BASE_URL</code>)
              </Label>
              <Input
                id="vh-base-url"
                type="url"
                placeholder="https://your-voice-hub-service.example.com"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="vh-callback-url" className="text-xs font-bold text-slate-700">
                Webhook Callback URL (<code className="font-mono">VOICE_HUB_CALLBACK_URL</code>)
              </Label>
              <Input
                id="vh-callback-url"
                type="url"
                placeholder="https://connect.pugarch.in/api/webhook/voice-hub"
                value={callbackUrl}
                onChange={(e) => setCallbackUrl(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="vh-api-key" className="text-xs font-bold text-slate-700">
                  Voice Hub API Key (<code className="font-mono">VOICE_HUB_API_KEY</code>)
                </Label>
                {hasApiKey && (
                  <span className="text-[11px] text-emerald-700 font-medium flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" /> Configured ({apiKeyMasked})
                  </span>
                )}
              </div>
              <div className="relative">
                <Input
                  id="vh-api-key"
                  type={showApiKey ? "text" : "password"}
                  placeholder={
                    hasApiKey
                      ? "Leave blank to keep existing API key"
                      : "vh_portal_..."
                  }
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label="Toggle API key visibility"
                >
                  {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="vh-callback-secret" className="text-xs font-bold text-slate-700">
                  Callback Secret (<code className="font-mono">VOICE_HUB_CALLBACK_SECRET</code>)
                </Label>
                {hasCallbackSecret && (
                  <span className="text-[11px] text-emerald-700 font-medium flex items-center gap-1">
                    <KeyRound className="w-3 h-3" /> Configured ({callbackSecretMasked})
                  </span>
                )}
              </div>
              <div className="relative">
                <Input
                  id="vh-callback-secret"
                  type={showCallbackSecret ? "text" : "password"}
                  placeholder={
                    hasCallbackSecret
                      ? "Leave blank to keep existing callback secret"
                      : "Enter shared HMAC callback secret"
                  }
                  value={callbackSecret}
                  onChange={(e) => setCallbackSecret(e.target.value)}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowCallbackSecret((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label="Toggle callback secret visibility"
                >
                  {showCallbackSecret ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="vh-timeout" className="text-xs font-bold text-slate-700">
                Request Timeout (ms) (<code className="font-mono">VOICE_HUB_TIMEOUT_MS</code>)
              </Label>
              <Input
                id="vh-timeout"
                type="number"
                min={500}
                max={60000}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
              />
            </div>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}
