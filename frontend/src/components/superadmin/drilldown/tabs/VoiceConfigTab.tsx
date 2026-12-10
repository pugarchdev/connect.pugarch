"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Hash,
  PhoneCall,
  Play,
  Plus,
  RotateCcw,
  Save,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "@/contexts/AuthContext";
import { apiClient } from "@/lib/api/client";
import VoiceHubSettingsTab from "@/components/superadmin/VoiceHubSettingsTab";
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

type TriggerKey = "citizen_grievance_created" | "officer_grievance_alert";

interface KeypadActionItem {
  digit: string;
  label: string;
  actionType: string;
  actionKey?: string;
  spokenReply: {
    en: string;
    hi?: string;
  };
  fireWebhook?: boolean;
}

interface TriggerConfig {
  enabled: boolean;
  scripts: {
    en: string;
    hi?: string;
  };
  keypadActions: KeypadActionItem[];
}

interface VoiceConfigState {
  enabled: boolean;
  voice: string;
  defaultLanguage: string;
  monthlyCallLimit: number;
  usedThisMonth: number;
  triggers: {
    citizen_grievance_created: TriggerConfig;
    officer_grievance_alert: TriggerConfig;
  };
}

interface VoiceOptionItem {
  value: string;
  label: string;
  languages: string[];
}

const DEFAULT_VOICES: VoiceOptionItem[] = [
  { value: "Polly.Aditi", label: "Polly.Aditi — Indian English & Hindi (Bilingual)", languages: ["en-IN", "hi-IN"] },
  { value: "Polly.Raveena", label: "Polly.Raveena — Indian English", languages: ["en-IN"] },
  { value: "WOMAN", label: "WOMAN — Plivo Built-in Female", languages: ["en-IN", "en-US", "en-GB"] },
  { value: "MAN", label: "MAN — Plivo Built-in Male (en-US / en-GB)", languages: ["en-US", "en-GB"] },
  { value: "Polly.Matthew", label: "Polly.Matthew — US English (Male)", languages: ["en-US"] },
  { value: "Polly.Joanna", label: "Polly.Joanna — US English (Female)", languages: ["en-US"] },
  { value: "Polly.Joey", label: "Polly.Joey — US English (Male)", languages: ["en-US"] },
  { value: "Polly.Brian", label: "Polly.Brian — British English (Male)", languages: ["en-GB"] },
  { value: "Polly.Amy", label: "Polly.Amy — British English (Female)", languages: ["en-GB"] },
  { value: "DEFAULT", label: "Voice Hub Portal Default", languages: ["en-IN", "hi-IN", "en-US", "en-GB"] },
];

const ACTION_TYPES = [
  { value: "WHATSAPP_DISPATCH", label: "WhatsApp Dispatch" },
  { value: "ESCALATE", label: "Escalate to Supervisor" },
  { value: "OPT_OUT", label: "Opt-Out / Ignore" },
  { value: "CALLBACK_WEBHOOK", label: "Custom Timeline Log" },
  { value: "REPEAT", label: "Repeat Prompt (No Webhook)" },
];

const VARIABLE_CHIPS: Record<TriggerKey, string[]> = {
  citizen_grievance_created: [
    "{{citizenName}}",
    "{{grievanceCode}}",
    "{{departmentName}}",
    "{{companyName}}",
  ],
  officer_grievance_alert: [
    "{{adminName}}",
    "{{departmentName}}",
    "{{citizenName}}",
    "{{grievanceCode}}",
    "{{companyName}}",
  ],
};

interface VoiceConfigTabProps {
  companyId: string;
}

export default function VoiceConfigTab({ companyId }: VoiceConfigTabProps) {
  const { user } = useAuth();
  const isSuperAdmin = Boolean(user?.isSuperAdmin);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [platformEnabled, setPlatformEnabled] = useState(true);
  const [showPlatformSettings, setShowPlatformSettings] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [hasVoiceModule, setHasVoiceModule] = useState(false);
  const [companyName, setCompanyName] = useState("");
  const [activeTrigger, setActiveTrigger] = useState<TriggerKey>("citizen_grievance_created");
  const [voices, setVoices] = useState<VoiceOptionItem[]>(DEFAULT_VOICES);
  const [defaultTriggers, setDefaultTriggers] = useState<VoiceConfigState["triggers"] | null>(null);
  const [config, setConfig] = useState<VoiceConfigState | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, defRes] = await Promise.all([
        apiClient.get(`/voice-config/company/${companyId}`),
        apiClient.get("/voice-config/defaults").catch(() => null),
      ]);

      if (defRes?.success && defRes.data) {
        if (Array.isArray(defRes.data.voices)) setVoices(defRes.data.voices);
        if (defRes.data.triggers) setDefaultTriggers(defRes.data.triggers);
      }

      if (cfgRes.success && cfgRes.data) {
        setPlatformEnabled(Boolean(cfgRes.data.platformEnabled));
        setHasVoiceModule(Boolean(cfgRes.data.hasVoiceModule));
        setCompanyName(cfgRes.data.companyName || "Organization");
        setConfig(cfgRes.data.config);
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to load Voice AI configuration");
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const handlePreviewVoice = () => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      toast.error("Your browser does not support speech preview");
      return;
    }

    const synth = window.speechSynthesis;
    if (previewing) {
      synth.cancel();
      setPreviewing(false);
      return;
    }

    if (!config) return;
    const activeCfg = config.triggers[activeTrigger];
    const useHindi =
      config.defaultLanguage === "hi-IN" && Boolean(activeCfg.scripts.hi?.trim());
    const rawText = useHindi
      ? activeCfg.scripts.hi || ""
      : activeCfg.scripts.en || "";

    const sampleText = rawText
      .replace(/\{\{citizenName\}\}/g, "Aarav Sharma")
      .replace(/\{\{adminName\}\}/g, "Rajesh Verma")
      .replace(/\{\{grievanceCode\}\}/g, "GRV 1042")
      .replace(/\{\{departmentName\}\}/g, "Water Supply")
      .replace(/\{\{companyName\}\}/g, companyName || "Portal")
      .trim();

    if (!sampleText) {
      toast.error("Enter a script below to preview the voice");
      return;
    }

    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(sampleText);

    const voiceLangMap: Record<string, string> = {
      "Polly.Aditi": useHindi ? "hi-IN" : "en-IN",
      "Polly.Raveena": "en-IN",
      "Polly.Matthew": "en-US",
      "Polly.Joanna": "en-US",
      "Polly.Joey": "en-US",
      "Polly.Brian": "en-GB",
      "Polly.Amy": "en-GB",
    };
    const targetLang = voiceLangMap[config.voice] || config.defaultLanguage || "en-IN";
    utterance.lang = targetLang;

    const isMale = ["MAN", "Polly.Matthew", "Polly.Joey", "Polly.Brian"].includes(
      config.voice
    );
    const available = synth.getVoices();
    const langPrefix = targetLang.split("-")[0].toLowerCase();
    const langMatches = available.filter(
      (v) =>
        v.lang.toLowerCase() === targetLang.toLowerCase() ||
        v.lang.toLowerCase().startsWith(`${langPrefix}-`)
    );
    const genderMatch = langMatches.find((v) =>
      isMale
        ? /male|david|mark|daniel|george|ravi|hemant|prabhat|guy|brian|matthew|joey/i.test(v.name)
        : /female|zira|hazel|susan|heera|kalpana|swara|neerja|aditi|raveena|joanna|amy|aria/i.test(v.name)
    );
    if (genderMatch || langMatches[0]) {
      utterance.voice = genderMatch || langMatches[0];
    }

    utterance.onend = () => setPreviewing(false);
    utterance.onerror = () => setPreviewing(false);
    setPreviewing(true);
    synth.speak(utterance);
  };

  const handleSave = async (overrides?: { enableModule?: boolean; enabled?: boolean }) => {
    if (!config) return;
    setSaving(true);
    try {
      const nextEnabled = overrides?.enabled ?? config.enabled;
      const res = await apiClient.put(`/voice-config/company/${companyId}`, {
        enabled: nextEnabled,
        voice: config.voice,
        defaultLanguage: config.defaultLanguage,
        monthlyCallLimit: Number(config.monthlyCallLimit) || 0,
        triggers: config.triggers,
        ...(overrides?.enableModule !== undefined ? { enableModule: overrides.enableModule } : {}),
      });
      if (res.success && res.data) {
        setHasVoiceModule(Boolean(res.data.hasVoiceModule));
        setConfig(res.data.config);
        toast.success(res.message || "Voice AI configuration saved");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to save Voice AI configuration");
    } finally {
      setSaving(false);
    }
  };

  const handleVoiceChange = (nextVoice: string) => {
    if (!config) return;
    const option = voices.find((v) => v.value === nextVoice);
    let nextLang = config.defaultLanguage;
    if (option && !option.languages.includes(nextLang)) {
      nextLang = option.languages[0] || nextLang;
    }
    setConfig({ ...config, voice: nextVoice, defaultLanguage: nextLang });
  };

  const updateTrigger = (key: TriggerKey, patch: Partial<TriggerConfig>) => {
    if (!config) return;
    setConfig({
      ...config,
      triggers: {
        ...config.triggers,
        [key]: {
          ...config.triggers[key],
          ...patch,
        },
      },
    });
  };

  const insertChip = (lang: "en" | "hi", chip: string) => {
    if (!config) return;
    const current = config.triggers[activeTrigger].scripts[lang] || "";
    const spacer = current && !current.endsWith(" ") ? " " : "";
    updateTrigger(activeTrigger, {
      scripts: {
        ...config.triggers[activeTrigger].scripts,
        [lang]: `${current}${spacer}${chip}`,
      },
    });
  };

  const addKeypadRule = () => {
    if (!config) return;
    const existing = config.triggers[activeTrigger].keypadActions;
    const used = new Set(existing.map((k) => k.digit));
    const nextDigit = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "*", "#"].find(
      (d) => !used.has(d)
    );
    if (!nextDigit) return;
    updateTrigger(activeTrigger, {
      keypadActions: [
        ...existing,
        {
          digit: nextDigit,
          label: `Key ${nextDigit} Action`,
          actionType: nextDigit === "9" ? "REPEAT" : "CALLBACK_WEBHOOK",
          actionKey: `key_${nextDigit}_action`,
          spokenReply: {
            en: nextDigit === "9" ? "Repeating the message." : "Thank you. Your selection is recorded.",
            hi: nextDigit === "9" ? "संदेश दोबारा सुनाया जा रहा है।" : "धन्यवाद। आपका चयन दर्ज कर लिया गया है।",
          },
          fireWebhook: nextDigit !== "9",
        },
      ],
    });
  };

  const updateKeypadRule = (idx: number, patch: Partial<KeypadActionItem>) => {
    if (!config) return;
    const updated = config.triggers[activeTrigger].keypadActions.map((item, i) =>
      i === idx ? { ...item, ...patch } : item
    );
    updateTrigger(activeTrigger, { keypadActions: updated });
  };

  const removeKeypadRule = (idx: number) => {
    if (!config) return;
    const updated = config.triggers[activeTrigger].keypadActions.filter((_, i) => i !== idx);
    updateTrigger(activeTrigger, { keypadActions: updated });
  };

  const handleResetTriggerDefaults = () => {
    if (!config || !defaultTriggers) return;
    updateTrigger(activeTrigger, defaultTriggers[activeTrigger]);
    toast.success("Reset trigger templates to defaults (save to apply)");
  };

  if (loading || !config) {
    return (
      <div className="py-16 flex justify-center">
        <LoadingSpinner text="Loading Voice AI settings..." />
      </div>
    );
  }

  const trigger = config.triggers[activeTrigger];
  const selectedVoiceMeta = voices.find((v) => v.value === config.voice);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <PhoneCall className="w-5 h-5 text-indigo-600" />
            AI Voice Calls &amp; IVR ({companyName})
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure tenant-specific voice, localized scripts, and keypad triggers routed through Voice Hub
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isSuperAdmin && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowPlatformSettings((prev) => !prev)}
              className="rounded-xl h-10 px-4 font-bold text-xs uppercase tracking-wider border-slate-300"
            >
              <Settings className="w-4 h-4 mr-2" />
              {showPlatformSettings ? "Hide Voice Hub Setup" : "Platform Voice Hub"}
            </Button>
          )}
          <Button
            onClick={() => void handleSave()}
            disabled={saving}
            className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl h-10 px-5 font-bold text-xs uppercase tracking-wider shadow-sm"
          >
            <Save className="w-4 h-4 mr-2" />
            {saving ? "Saving..." : "Save Voice Config"}
          </Button>
        </div>
      </div>

      {isSuperAdmin && showPlatformSettings && (
        <VoiceHubSettingsTab
          onSaved={() => {
            void loadConfig();
          }}
        />
      )}

      {!platformEnabled && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <strong>Server Notice:</strong> Voice Hub is not enabled on the platform yet. Settings saved here will take effect once Voice Hub is enabled by a SuperAdmin.
            </div>
          </div>
          {isSuperAdmin && !showPlatformSettings && (
            <Button
              type="button"
              size="sm"
              onClick={() => setShowPlatformSettings(true)}
              className="bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-bold shrink-0"
            >
              Configure Voice Hub
            </Button>
          )}
        </div>
      )}

      {!hasVoiceModule && (
        <div className="p-4 rounded-xl bg-slate-900 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-bold">VOICE_CALL Module Not Assigned to {companyName}</div>
              <div className="text-xs text-slate-300 mt-0.5">
                {isSuperAdmin
                  ? "Enable the VOICE_CALL module for this company to allow outbound AI calls."
                  : "Ask your Super Admin to assign the VOICE_CALL module to this organization."}
              </div>
            </div>
          </div>
          {isSuperAdmin && (
            <Button
              size="sm"
              disabled={saving}
              onClick={() => void handleSave({ enableModule: true, enabled: true })}
              className="bg-indigo-500 hover:bg-indigo-400 text-white font-bold text-xs shrink-0"
            >
              Enable Module &amp; Turn On
            </Button>
          )}
        </div>
      )}

      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-sm font-bold flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-indigo-600" />
                Tenant Voice Profile &amp; Quota
              </CardTitle>
              <CardDescription className="text-xs">
                Controls whether {companyName} places outbound calls and which voice Plivo uses
              </CardDescription>
            </div>
            <div className="flex items-center gap-3 bg-slate-50 px-3.5 py-2 rounded-xl border border-slate-200">
              <span className="text-xs font-semibold text-slate-700">
                {config.enabled ? "Voice AI Active" : "Voice AI Paused"}
              </span>
              <Switch
                checked={config.enabled}
                onCheckedChange={(checked) => setConfig({ ...config, enabled: checked })}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-5 grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">TTS Voice</Label>
            <div className="flex items-center gap-2">
              <select
                value={config.voice}
                onChange={(e) => handleVoiceChange(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white text-sm"
              >
                {voices.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                onClick={handlePreviewVoice}
                className="h-10 px-3 rounded-xl border-slate-200 shrink-0 text-xs font-bold"
                title="Preview active script in browser"
              >
                {previewing ? (
                  <>
                    <Square className="w-3.5 h-3.5 mr-1.5 text-rose-600" />
                    Stop
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 mr-1.5 text-indigo-600" />
                    Preview
                  </>
                )}
              </Button>
            </div>
            <p className="text-[11px] text-slate-400">
              Browser voice preview is approximate; live calls use Plivo / Amazon Polly.
            </p>
            {selectedVoiceMeta && !selectedVoiceMeta.languages.includes("en-IN") && (
              <p className="text-[11px] text-indigo-600">
                Auto-uses {config.defaultLanguage} for {config.voice}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">Default Call Language</Label>
            <select
              value={config.defaultLanguage}
              onChange={(e) => setConfig({ ...config, defaultLanguage: e.target.value })}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white text-sm"
            >
              {[
                { value: "en-IN", label: "en-IN (Indian English)" },
                { value: "hi-IN", label: "hi-IN (Hindi)" },
                { value: "en-US", label: "en-US (US English)" },
                { value: "en-GB", label: "en-GB (British English)" },
              ].map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  disabled={
                    Boolean(selectedVoiceMeta) && !selectedVoiceMeta!.languages.includes(opt.value)
                  }
                >
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold text-slate-700">Monthly Call Limit</Label>
              <span className="text-[11px] font-mono text-slate-500">
                Used: {config.usedThisMonth} / {config.monthlyCallLimit || "∞"}
              </span>
            </div>
            <Input
              type="number"
              min={0}
              value={config.monthlyCallLimit}
              onChange={(e) =>
                setConfig({ ...config, monthlyCallLimit: Math.max(0, Number(e.target.value) || 0) })
              }
              placeholder="0 = unlimited"
              className="h-10 rounded-xl"
            />
          </div>
        </CardContent>
      </Card>

      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200 gap-1">
              {(
                [
                  { key: "citizen_grievance_created", label: "Citizen Confirmation Call" },
                  { key: "officer_grievance_alert", label: "Officer Alert Call" },
                ] as const
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveTrigger(item.key)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                    activeTrigger === item.key
                      ? "bg-white text-indigo-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {item.label}
                  {config.triggers[item.key].enabled ? (
                    <CheckCircle2 className="w-3.5 h-3.5 inline ml-1.5 text-emerald-500" />
                  ) : null}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleResetTriggerDefaults}
                className="h-8 text-xs rounded-lg"
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                Reset Default Script
              </Button>
              <div className="flex items-center gap-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
                <span className="text-xs font-semibold text-slate-700">Trigger Enabled</span>
                <Switch
                  checked={trigger.enabled}
                  onCheckedChange={(checked) => updateTrigger(activeTrigger, { enabled: checked })}
                />
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="pt-5 space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-700">
                English Spoken Script
              </Label>
              <textarea
                rows={4}
                value={trigger.scripts.en}
                onChange={(e) =>
                  updateTrigger(activeTrigger, {
                    scripts: { ...trigger.scripts, en: e.target.value },
                  })
                }
                className="w-full p-3 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-indigo-500" />
                {VARIABLE_CHIPS[activeTrigger].map((chip) => (
                  <button
                    key={`en-${chip}`}
                    type="button"
                    onClick={() => insertChip("en", chip)}
                    className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-700">
                Hindi Spoken Script (when grievance language is Hindi)
              </Label>
              <textarea
                rows={4}
                value={trigger.scripts.hi || ""}
                onChange={(e) =>
                  updateTrigger(activeTrigger, {
                    scripts: { ...trigger.scripts, hi: e.target.value },
                  })
                }
                className="w-full p-3 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-indigo-500" />
                {VARIABLE_CHIPS[activeTrigger].map((chip) => (
                  <button
                    key={`hi-${chip}`}
                    type="button"
                    onClick={() => insertChip("hi", chip)}
                    className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <Hash className="w-3.5 h-3.5 text-indigo-600" />
                Keypad Triggers (DTMF Rules for {companyName})
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={addKeypadRule}
                className="h-8 text-xs rounded-lg"
              >
                <Plus className="w-3.5 h-3.5 mr-1" />
                Add Key
              </Button>
            </div>

            <div className="rounded-lg bg-sky-50/80 border border-sky-200/80 px-3 py-2 text-[11px] text-sky-900 leading-relaxed">
              <span className="font-semibold">Single Source of Truth:</span> These per-company keypad rules are sent to Voice Hub on every call and override Voice Hub&apos;s defaults. For <span className="font-semibold">Resolved</span> status calls, Sahaj automatically uses <span className="font-mono font-semibold">1</span> = Satisfied, <span className="font-mono font-semibold">2</span> = Reopen Grievance, <span className="font-mono font-semibold">3</span> = WhatsApp Details, and <span className="font-mono font-semibold">9</span> = Repeat.
            </div>

            <div className="space-y-3">
              {trigger.keypadActions.map((rule, idx) => (
                <div
                  key={`${rule.digit}-${idx}`}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                    <div className="sm:col-span-2">
                      <Label className="text-[11px] text-slate-600">Key</Label>
                      <select
                        value={rule.digit}
                        onChange={(e) => updateKeypadRule(idx, { digit: e.target.value })}
                        className="w-full h-9 px-2 rounded-lg border border-slate-200 bg-white text-xs font-mono font-bold"
                      >
                        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "*", "#"].map((d) => (
                          <option key={d} value={d}>
                            Key {d}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-4">
                      <Label className="text-[11px] text-slate-600">Action Type</Label>
                      <select
                        value={rule.actionType}
                        onChange={(e) =>
                          updateKeypadRule(idx, {
                            actionType: e.target.value,
                            fireWebhook: e.target.value === "REPEAT" ? false : rule.fireWebhook ?? true,
                          })
                        }
                        className="w-full h-9 px-2 rounded-lg border border-slate-200 bg-white text-xs"
                      >
                        {ACTION_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-5">
                      <Label className="text-[11px] text-slate-600">Action Label</Label>
                      <Input
                        value={rule.label}
                        onChange={(e) => updateKeypadRule(idx, { label: e.target.value })}
                        className="h-9 text-xs bg-white"
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => removeKeypadRule(idx)}
                        className="h-9 w-9 p-0 text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <Label className="text-[11px] text-slate-600">Spoken Reply (English)</Label>
                      <Input
                        value={rule.spokenReply.en}
                        onChange={(e) =>
                          updateKeypadRule(idx, {
                            spokenReply: { ...rule.spokenReply, en: e.target.value },
                          })
                        }
                        className="h-9 text-xs bg-white"
                      />
                    </div>
                    <div>
                      <Label className="text-[11px] text-slate-600">Spoken Reply (Hindi)</Label>
                      <Input
                        value={rule.spokenReply.hi || ""}
                        onChange={(e) =>
                          updateKeypadRule(idx, {
                            spokenReply: { ...rule.spokenReply, hi: e.target.value },
                          })
                        }
                        className="h-9 text-xs bg-white"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
