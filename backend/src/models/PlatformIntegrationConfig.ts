import mongoose, { Document, Schema } from 'mongoose';

export interface IPlatformIntegrationConfig extends Document {
  key: string;
  name: string;
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  authHeader: 'x-api-key' | 'authorization-bearer';
  timeoutMs: number;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const PlatformIntegrationConfigSchema = new Schema<IPlatformIntegrationConfig>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      default: 'External Integration',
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
    authHeader: {
      type: String,
      enum: ['x-api-key', 'authorization-bearer'],
      default: 'x-api-key',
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

export interface ResolvedIntegrationConfig {
  key: string;
  name: string;
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  authHeader: 'x-api-key' | 'authorization-bearer';
  timeoutMs: number;
  source: 'database' | 'env';
}

const PlatformIntegrationConfig = mongoose.model<IPlatformIntegrationConfig>(
  'PlatformIntegrationConfig',
  PlatformIntegrationConfigSchema
);

const INTEGRATION_CONFIG_CACHE_TTL_MS = 60 * 1000;
const integrationConfigCache = new Map<
  string,
  { config: ResolvedIntegrationConfig; expiresAt: number }
>();

export function invalidateIntegrationConfigCache(key?: string): void {
  if (key) {
    integrationConfigCache.delete(key.trim().toLowerCase());
    return;
  }
  integrationConfigCache.clear();
}

/**
 * Resolves effective external integration settings by key (e.g., 'saafai').
 * Database settings (configured in SuperAdmin UI) take precedence over .env values.
 */
export async function getEffectiveIntegrationConfig(
  key: string
): Promise<ResolvedIntegrationConfig> {
  const normalizedKey = key.trim().toLowerCase();
  const cached = integrationConfigCache.get(normalizedKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.config;
  }

  const doc = await PlatformIntegrationConfig.findOne({ key: normalizedKey }).lean();

  const envBaseUrl =
    normalizedKey === 'saafai'
      ? (process.env.SAAFAI_API_BASE_URL || '').trim().replace(/\/+$/, '')
      : normalizedKey === 'fsm'
      ? (process.env.FSM_API_BASE_URL || '').trim().replace(/\/+$/, '')
      : '';
  const envApiKey =
    normalizedKey === 'saafai'
      ? (process.env.SAHAJ_INTEGRATION_API_KEY || '').trim()
      : normalizedKey === 'fsm'
      ? (process.env.FSM_INTEGRATION_API_KEY || '').trim()
      : '';
  const defaultName =
    normalizedKey === 'saafai' ? 'Saafai' : normalizedKey === 'fsm' ? 'FSM' : normalizedKey;

  const resolved: ResolvedIntegrationConfig = !doc
    ? {
        key: normalizedKey,
        name: defaultName,
        enabled: Boolean(envBaseUrl && envApiKey),
        baseUrl: envBaseUrl,
        apiKey: envApiKey,
        authHeader: 'x-api-key',
        timeoutMs: 5000,
        source: 'env',
      }
    : {
        key: doc.key,
        name: doc.name || defaultName,
        enabled: Boolean(doc.enabled),
        baseUrl: (doc.baseUrl || envBaseUrl).trim().replace(/\/+$/, ''),
        apiKey: (doc.apiKey || envApiKey).trim(),
        authHeader: doc.authHeader === 'authorization-bearer' ? 'authorization-bearer' : 'x-api-key',
        timeoutMs: Number.isFinite(doc.timeoutMs) ? doc.timeoutMs : 5000,
        source: 'database',
      };

  integrationConfigCache.set(normalizedKey, {
    config: resolved,
    expiresAt: Date.now() + INTEGRATION_CONFIG_CACHE_TTL_MS,
  });

  return resolved;
}

/**
 * Builds auth headers for outbound requests to an external integration.
 */
export function buildIntegrationAuthHeaders(
  config: ResolvedIntegrationConfig
): Record<string, string> {
  if (!config.apiKey) return {};
  if (config.authHeader === 'authorization-bearer') {
    return { Authorization: `Bearer ${config.apiKey}` };
  }
  return { 'x-api-key': config.apiKey };
}

export default PlatformIntegrationConfig;
