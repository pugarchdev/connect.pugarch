import mongoose, { Document, Schema } from 'mongoose';

export interface IPlatformVoiceConfig extends Document {
  key: string;
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  callbackSecret: string;
  callbackUrl: string;
  timeoutMs: number;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const PlatformVoiceConfigSchema = new Schema<IPlatformVoiceConfig>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'default',
    },
    enabled: {
      type: Boolean,
      default: false,
    },
    baseUrl: {
      type: String,
      default: '',
      trim: true,
    },
    apiKey: {
      type: String,
      default: '',
      trim: true,
    },
    callbackSecret: {
      type: String,
      default: '',
      trim: true,
    },
    callbackUrl: {
      type: String,
      default: '',
      trim: true,
    },
    timeoutMs: {
      type: Number,
      default: 5000,
      min: 500,
      max: 60000,
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

export interface ResolvedPlatformVoiceConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  callbackSecret: string;
  callbackUrl: string;
  timeoutMs: number;
  source: 'database' | 'env';
}

const PlatformVoiceConfig = mongoose.model<IPlatformVoiceConfig>(
  'PlatformVoiceConfig',
  PlatformVoiceConfigSchema
);

const PLATFORM_VOICE_CACHE_TTL_MS = 60_000;
let cachedPlatformVoiceConfig: ResolvedPlatformVoiceConfig | null = null;
let platformVoiceCacheExpiresAt = 0;
let inflightPlatformVoiceConfig: Promise<ResolvedPlatformVoiceConfig> | null = null;

export function invalidatePlatformVoiceConfigCache(): void {
  cachedPlatformVoiceConfig = null;
  platformVoiceCacheExpiresAt = 0;
}

/**
 * Resolves effective Voice Hub platform settings.
 * Database settings (configured in SuperAdmin UI) take precedence over .env values.
 */
export async function getEffectivePlatformVoiceConfig(): Promise<ResolvedPlatformVoiceConfig> {
  if (cachedPlatformVoiceConfig && Date.now() < platformVoiceCacheExpiresAt) {
    return cachedPlatformVoiceConfig;
  }
  if (inflightPlatformVoiceConfig) {
    return inflightPlatformVoiceConfig;
  }

  inflightPlatformVoiceConfig = (async () => {
    const doc = await PlatformVoiceConfig.findOne({ key: 'default' }).lean();

    const envEnabled = process.env.VOICE_HUB_ENABLED === 'true';
    const envBaseUrl = (process.env.VOICE_HUB_BASE_URL || '').trim().replace(/\/+$/, '');
    const envApiKey = (process.env.VOICE_HUB_API_KEY || '').trim();
    const envCallbackSecret = (process.env.VOICE_HUB_CALLBACK_SECRET || '').trim();
    const envCallbackUrl = (process.env.VOICE_HUB_CALLBACK_URL || '').trim();
    const envTimeoutMs = Number(process.env.VOICE_HUB_TIMEOUT_MS || 5000);

    let resolved: ResolvedPlatformVoiceConfig;
    if (!doc) {
      resolved = {
        enabled: envEnabled,
        baseUrl: envBaseUrl,
        apiKey: envApiKey,
        callbackSecret: envCallbackSecret,
        callbackUrl: envCallbackUrl,
        timeoutMs: Number.isFinite(envTimeoutMs) ? envTimeoutMs : 5000,
        source: 'env',
      };
    } else {
      const dbTimeout = Number(doc.timeoutMs);
      resolved = {
        enabled: Boolean(doc.enabled),
        baseUrl: (doc.baseUrl || envBaseUrl).trim().replace(/\/+$/, ''),
        apiKey: (doc.apiKey || envApiKey).trim(),
        callbackSecret: (doc.callbackSecret || envCallbackSecret).trim(),
        callbackUrl: (doc.callbackUrl || envCallbackUrl).trim(),
        timeoutMs: Number.isFinite(dbTimeout) && dbTimeout >= 500 ? dbTimeout : 5000,
        source: 'database',
      };
    }

    cachedPlatformVoiceConfig = resolved;
    platformVoiceCacheExpiresAt = Date.now() + PLATFORM_VOICE_CACHE_TTL_MS;
    return resolved;
  })().finally(() => {
    inflightPlatformVoiceConfig = null;
  });

  return inflightPlatformVoiceConfig;
}

export default PlatformVoiceConfig;
