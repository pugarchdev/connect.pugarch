import express, { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Module } from '../config/constants';
import { authenticate } from '../middleware/auth';
import { requireSuperAdmin } from '../middleware/rbac';
import Company from '../models/Company';
import CompanyVoiceConfig, {
  buildDefaultVoiceTriggers,
  getCurrentMonthKey,
} from '../models/CompanyVoiceConfig';
import PlatformVoiceConfig, {
  getEffectivePlatformVoiceConfig,
} from '../models/PlatformVoiceConfig';

const router = express.Router();

router.use(authenticate);

const SUPPORTED_VOICES = [
  { value: 'Polly.Aditi', label: 'Polly.Aditi — Indian English & Hindi (Bilingual)', languages: ['en-IN', 'hi-IN'] },
  { value: 'Polly.Raveena', label: 'Polly.Raveena — Indian English', languages: ['en-IN'] },
  { value: 'WOMAN', label: 'WOMAN — Plivo Built-in Female', languages: ['en-IN', 'en-US', 'en-GB'] },
  { value: 'MAN', label: 'MAN — Plivo Built-in Male (en-US / en-GB)', languages: ['en-US', 'en-GB'] },
  { value: 'Polly.Matthew', label: 'Polly.Matthew — US English (Male)', languages: ['en-US'] },
  { value: 'Polly.Joanna', label: 'Polly.Joanna — US English (Female)', languages: ['en-US'] },
  { value: 'Polly.Joey', label: 'Polly.Joey — US English (Male)', languages: ['en-US'] },
  { value: 'Polly.Brian', label: 'Polly.Brian — British English (Male)', languages: ['en-GB'] },
  { value: 'Polly.Amy', label: 'Polly.Amy — British English (Female)', languages: ['en-GB'] },
  { value: 'DEFAULT', label: 'Voice Hub Portal Default', languages: ['en-IN', 'hi-IN', 'en-US', 'en-GB'] },
];

async function resolveCompany(companyIdParam: string) {
  if (mongoose.Types.ObjectId.isValid(companyIdParam)) {
    return Company.findById(companyIdParam);
  }
  return Company.findOne({ companyId: companyIdParam });
}

function canAccessCompany(req: Request, targetCompanyObjectId: string): boolean {
  if (req.user?.isSuperAdmin) return true;
  const userCompanyId = req.user?.companyId?.toString();
  return Boolean(userCompanyId && userCompanyId === targetCompanyObjectId && (req.user?.level ?? 99) <= 1);
}

function maskSecret(val: string): string {
  if (!val) return '';
  if (val.length <= 8) return '••••••••';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

/**
 * @route   GET /api/voice-config/platform
 * @desc    Get platform-level Voice Hub configuration (SuperAdmin only)
 */
router.get('/platform', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const effective = await getEffectivePlatformVoiceConfig();
    res.json({
      success: true,
      data: {
        enabled: effective.enabled,
        baseUrl: effective.baseUrl,
        callbackUrl: effective.callbackUrl,
        timeoutMs: effective.timeoutMs,
        hasApiKey: Boolean(effective.apiKey),
        hasCallbackSecret: Boolean(effective.callbackSecret),
        apiKeyMasked: maskSecret(effective.apiKey),
        callbackSecretMasked: maskSecret(effective.callbackSecret),
        source: effective.source,
      },
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to load platform Voice Hub settings',
      error: error.message,
    });
  }
});

/**
 * @route   PUT /api/voice-config/platform
 * @desc    Save platform-level Voice Hub configuration in database (SuperAdmin only)
 */
router.put('/platform', requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const { enabled, baseUrl, apiKey, callbackSecret, callbackUrl, timeoutMs } = req.body ?? {};
    const updatePayload: Record<string, unknown> = {
      updatedBy: req.user?._id,
    };

    if (typeof enabled === 'boolean') updatePayload.enabled = enabled;
    if (typeof baseUrl === 'string') updatePayload.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    if (typeof callbackUrl === 'string') updatePayload.callbackUrl = callbackUrl.trim();
    if (typeof apiKey === 'string' && apiKey.trim()) updatePayload.apiKey = apiKey.trim();
    if (typeof callbackSecret === 'string' && callbackSecret.trim()) {
      updatePayload.callbackSecret = callbackSecret.trim();
    }
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)) {
      updatePayload.timeoutMs = Math.min(60000, Math.max(500, Math.floor(timeoutMs)));
    }

    await PlatformVoiceConfig.findOneAndUpdate(
      { key: 'default' },
      {
        $set: updatePayload,
        $setOnInsert: { key: 'default' },
      },
      { upsert: true, new: true, runValidators: true }
    );

    const effective = await getEffectivePlatformVoiceConfig();
    res.json({
      success: true,
      message: 'Platform Voice Hub settings saved',
      data: {
        enabled: effective.enabled,
        baseUrl: effective.baseUrl,
        callbackUrl: effective.callbackUrl,
        timeoutMs: effective.timeoutMs,
        hasApiKey: Boolean(effective.apiKey),
        hasCallbackSecret: Boolean(effective.callbackSecret),
        apiKeyMasked: maskSecret(effective.apiKey),
        callbackSecretMasked: maskSecret(effective.callbackSecret),
        source: effective.source,
      },
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to save platform Voice Hub settings',
      error: error.message,
    });
  }
});

/**
 * @route   GET /api/voice-config/defaults
 * @desc    Return available voices, trigger schemas, and default script templates
 */
router.get('/defaults', async (_req: Request, res: Response) => {
  const platformConfig = await getEffectivePlatformVoiceConfig();
  res.json({
    success: true,
    data: {
      voices: SUPPORTED_VOICES,
      triggers: buildDefaultVoiceTriggers(),
      platformEnabled: platformConfig.enabled,
    },
  });
});

/**
 * @route   GET /api/voice-config
 * @desc    List voice configurations across all companies (SuperAdmin only)
 */
router.get('/', requireSuperAdmin, async (_req: Request, res: Response) => {
  try {
    const [companies, configs, platformConfig] = await Promise.all([
      Company.find({ isDeleted: { $ne: true } })
        .select('name companyId companyType enabledModules isActive')
        .sort({ name: 1 })
        .lean(),
      CompanyVoiceConfig.find().lean(),
      getEffectivePlatformVoiceConfig(),
    ]);

    const configMap = new Map(configs.map((c) => [String(c.companyId), c]));
    const monthKey = getCurrentMonthKey();

    const items = companies.map((company) => {
      const cfg = configMap.get(String(company._id));
      const hasModule = Array.isArray(company.enabledModules)
        ? company.enabledModules.includes(Module.VOICE_CALL)
        : false;
      const usedThisMonth =
        cfg?.monthlyUsage?.monthKey === monthKey ? cfg.monthlyUsage.count || 0 : 0;

      return {
        companyId: company._id,
        companyCode: company.companyId,
        companyName: company.name,
        companyType: company.companyType,
        isActive: company.isActive,
        hasVoiceModule: hasModule,
        enabled: Boolean(cfg?.enabled),
        voice: cfg?.voice || 'Polly.Aditi',
        defaultLanguage: cfg?.defaultLanguage || 'en-IN',
        monthlyCallLimit: cfg?.monthlyCallLimit ?? 1000,
        usedThisMonth,
      };
    });

    res.json({
      success: true,
      data: {
        platformEnabled: platformConfig.enabled,
        items,
      },
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to list company voice configurations',
      error: error.message,
    });
  }
});

/**
 * @route   GET /api/voice-config/company/:companyId
 * @desc    Get effective voice AI configuration for a company
 */
router.get('/company/:companyId', async (req: Request, res: Response) => {
  try {
    const company = await resolveCompany(req.params.companyId);
    if (!company) {
      return res.status(404).json({ success: false, message: 'Company not found' });
    }

    if (!canAccessCompany(req, String(company._id))) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const [existing, platformConfig] = await Promise.all([
      CompanyVoiceConfig.findOne({ companyId: company._id }).lean(),
      getEffectivePlatformVoiceConfig(),
    ]);
    const defaults = buildDefaultVoiceTriggers();
    const monthKey = getCurrentMonthKey();
    const usedThisMonth =
      existing?.monthlyUsage?.monthKey === monthKey ? existing.monthlyUsage.count || 0 : 0;

    res.json({
      success: true,
      data: {
        platformEnabled: platformConfig.enabled,
        companyId: company._id,
        companyCode: company.companyId,
        companyName: company.name,
        hasVoiceModule: Array.isArray(company.enabledModules)
          ? company.enabledModules.includes(Module.VOICE_CALL)
          : false,
        config: {
          enabled: existing?.enabled ?? false,
          voice: existing?.voice || 'Polly.Aditi',
          defaultLanguage: existing?.defaultLanguage || 'en-IN',
          monthlyCallLimit: existing?.monthlyCallLimit ?? 1000,
          usedThisMonth,
          triggers: {
            citizen_grievance_created:
              existing?.triggers?.citizen_grievance_created || defaults.citizen_grievance_created,
            officer_grievance_alert:
              existing?.triggers?.officer_grievance_alert || defaults.officer_grievance_alert,
          },
        },
      },
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to load company voice configuration',
      error: error.message,
    });
  }
});

/**
 * @route   PUT /api/voice-config/company/:companyId
 * @desc    Create or update voice AI configuration for a company
 */
router.put('/company/:companyId', async (req: Request, res: Response) => {
  try {
    const company = await resolveCompany(req.params.companyId);
    if (!company) {
      return res.status(404).json({ success: false, message: 'Company not found' });
    }

    if (!canAccessCompany(req, String(company._id))) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const { enabled, voice, defaultLanguage, monthlyCallLimit, triggers, enableModule } =
      req.body ?? {};

    // SuperAdmin can enable/disable the VOICE_CALL module right from this screen
    if (typeof enableModule === 'boolean' && req.user?.isSuperAdmin) {
      const modules = new Set(company.enabledModules || []);
      if (enableModule) {
        modules.add(Module.VOICE_CALL);
      } else {
        modules.delete(Module.VOICE_CALL);
      }
      company.enabledModules = Array.from(modules);
      await company.save();
    }

    const defaults = buildDefaultVoiceTriggers();
    const updatePayload: Record<string, unknown> = {
      updatedBy: req.user?._id,
    };

    if (typeof enabled === 'boolean') updatePayload.enabled = enabled;
    if (typeof voice === 'string' && voice.trim()) updatePayload.voice = voice.trim();
    if (typeof defaultLanguage === 'string' && defaultLanguage.trim()) {
      updatePayload.defaultLanguage = defaultLanguage.trim();
    }
    if (typeof monthlyCallLimit === 'number' && monthlyCallLimit >= 0) {
      updatePayload.monthlyCallLimit = Math.floor(monthlyCallLimit);
    }
    if (triggers && typeof triggers === 'object') {
      updatePayload.triggers = {
        citizen_grievance_created:
          triggers.citizen_grievance_created || defaults.citizen_grievance_created,
        officer_grievance_alert:
          triggers.officer_grievance_alert || defaults.officer_grievance_alert,
      };
    }

    const updated = await CompanyVoiceConfig.findOneAndUpdate(
      { companyId: company._id },
      {
        $set: updatePayload,
        $setOnInsert: {
          companyId: company._id,
          ...(!('triggers' in updatePayload) ? { triggers: defaults } : {}),
        },
      },
      { upsert: true, new: true, runValidators: true }
    ).lean();

    const [monthKey, platformConfig] = [getCurrentMonthKey(), await getEffectivePlatformVoiceConfig()];
    const usedThisMonth =
      updated?.monthlyUsage?.monthKey === monthKey ? updated.monthlyUsage.count || 0 : 0;

    res.json({
      success: true,
      message: `Voice AI configuration saved for ${company.name}`,
      data: {
        platformEnabled: platformConfig.enabled,
        companyId: company._id,
        companyName: company.name,
        hasVoiceModule: Array.isArray(company.enabledModules)
          ? company.enabledModules.includes(Module.VOICE_CALL)
          : false,
        config: {
          ...updated,
          usedThisMonth,
        },
      },
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to save company voice configuration',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/voice-config/bulk-toggle
 * @desc    Enable or disable Voice AI module + runtime toggle for one, selected, or all companies
 * @access  SuperAdmin only
 */
router.post('/bulk-toggle', requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const { companyIds, allCompanies, enabled } = req.body ?? {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: 'enabled (boolean) is required' });
    }

    const query: Record<string, unknown> = { isDeleted: { $ne: true } };
    if (!allCompanies) {
      if (!Array.isArray(companyIds) || companyIds.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Provide companyIds or set allCompanies: true',
        });
      }
      query._id = { $in: companyIds };
    }

    const companies = await Company.find(query);
    const defaults = buildDefaultVoiceTriggers();

    await Promise.all(
      companies.map(async (company) => {
        const modules = new Set(company.enabledModules || []);
        if (enabled) {
          modules.add(Module.VOICE_CALL);
        } else {
          modules.delete(Module.VOICE_CALL);
        }
        company.enabledModules = Array.from(modules);
        await company.save();

        await CompanyVoiceConfig.findOneAndUpdate(
          { companyId: company._id },
          {
            $set: { enabled, updatedBy: req.user?._id },
            $setOnInsert: {
              companyId: company._id,
              voice: 'Polly.Aditi',
              defaultLanguage: 'en-IN',
              monthlyCallLimit: 1000,
              triggers: defaults,
            },
          },
          { upsert: true, new: true }
        );
      })
    );

    res.json({
      success: true,
      message: `Voice AI ${enabled ? 'enabled' : 'disabled'} for ${companies.length} company(ies)`,
      data: {
        updatedCount: companies.length,
        enabled,
      },
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to bulk update Voice AI status',
      error: error.message,
    });
  }
});

export default router;
