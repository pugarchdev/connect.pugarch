import express, { Request, Response } from 'express';
import axios from 'axios';
import { authenticate } from '../middleware/auth';
import { requireSuperAdmin } from '../middleware/rbac';
import PlatformIntegrationConfig, {
  buildIntegrationAuthHeaders,
  getEffectiveIntegrationConfig,
  invalidateIntegrationConfigCache,
} from '../models/PlatformIntegrationConfig';
import {
  ExternalPortalKey,
  generateExternalReport,
  lookupExternalFilterOptions,
  lookupExternalUserContext,
} from '../services/externalReportService';

const router = express.Router();

router.use(authenticate);
router.use(requireSuperAdmin);

function maskSecret(val: string): string {
  if (!val) return '';
  if (val.length <= 8) return '••••••••';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

function serializeIntegrationConfig(effective: Awaited<ReturnType<typeof getEffectiveIntegrationConfig>>) {
  return {
    key: effective.key,
    name: effective.name,
    enabled: effective.enabled,
    baseUrl: effective.baseUrl,
    authHeader: effective.authHeader,
    timeoutMs: effective.timeoutMs,
    hasApiKey: Boolean(effective.apiKey),
    apiKey: effective.apiKey,
    apiKeyMasked: maskSecret(effective.apiKey),
    source: effective.source,
  };
}

/**
 * @route   GET /api/integrations/:key
 * @desc    Get platform-level external integration configuration (SuperAdmin only)
 */
router.get('/:key', async (req: Request, res: Response) => {
  try {
    const key = String(req.params.key || '').trim().toLowerCase();
    if (!key) {
      return res.status(400).json({ success: false, message: 'Integration key is required' });
    }

    invalidateIntegrationConfigCache(key);
    const effective = await getEffectiveIntegrationConfig(key);
    return res.json({
      success: true,
      data: serializeIntegrationConfig(effective),
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: 'Failed to load integration settings',
      error: error.message,
    });
  }
});

/**
 * @route   PUT /api/integrations/:key
 * @desc    Save platform-level external integration configuration in database (SuperAdmin only)
 */
router.put('/:key', async (req: Request, res: Response) => {
  try {
    const key = String(req.params.key || '').trim().toLowerCase();
    if (!key) {
      return res.status(400).json({ success: false, message: 'Integration key is required' });
    }

    const { name, enabled, baseUrl, apiKey, authHeader, timeoutMs } = req.body ?? {};
    const updatePayload: Record<string, unknown> = {
      updatedBy: req.user?._id,
    };

    if (typeof name === 'string' && name.trim()) updatePayload.name = name.trim();
    if (typeof enabled === 'boolean') updatePayload.enabled = enabled;
    if (typeof baseUrl === 'string') updatePayload.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    if (typeof apiKey === 'string' && apiKey.trim()) updatePayload.apiKey = apiKey.trim();
    if (authHeader === 'x-api-key' || authHeader === 'authorization-bearer') {
      updatePayload.authHeader = authHeader;
    }
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)) {
      updatePayload.timeoutMs = Math.min(60000, Math.max(500, Math.floor(timeoutMs)));
    }

    await PlatformIntegrationConfig.findOneAndUpdate(
      { key },
      {
        $set: updatePayload,
        $setOnInsert: {
          key,
          ...(typeof name === 'string' && name.trim()
            ? {}
            : { name: key === 'saafai' ? 'Saafai' : key === 'fsm' ? 'FSM' : key }),
        },
      },
      { upsert: true, new: true }
    );

    invalidateIntegrationConfigCache(key);
    const effective = await getEffectiveIntegrationConfig(key);
    return res.json({
      success: true,
      message: `${effective.name} integration settings saved`,
      data: serializeIntegrationConfig(effective),
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: 'Failed to save integration settings',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/integrations/:key/test
 * @desc    Test connectivity to the external integration baseUrl using saved credentials
 */
router.post('/:key/test', async (req: Request, res: Response) => {
  try {
    const key = String(req.params.key || '').trim().toLowerCase();
    invalidateIntegrationConfigCache(key);
    const effective = await getEffectiveIntegrationConfig(key);

    if (!effective.baseUrl) {
      return res.status(400).json({
        success: false,
        message: 'API Base URL is not configured yet',
      });
    }

    const start = Date.now();
    const originRoot = `${new URL(effective.baseUrl).origin}/`;
    const candidates = Array.from(
      new Set([`${effective.baseUrl}/`, effective.baseUrl, originRoot, `${effective.baseUrl}/health`])
    );

    let targetUrl = candidates[0];
    let response = await axios.get(targetUrl, {
      headers: buildIntegrationAuthHeaders(effective),
      timeout: effective.timeoutMs,
      validateStatus: () => true,
    });

    for (const candidate of candidates.slice(1)) {
      if (response.status >= 200 && response.status < 400) break;
      if (response.status !== 404) break;
      targetUrl = candidate;
      response = await axios.get(targetUrl, {
        headers: buildIntegrationAuthHeaders(effective),
        timeout: effective.timeoutMs,
        validateStatus: () => true,
      });
    }
    const latencyMs = Date.now() - start;

    return res.json({
      success: response.status >= 200 && response.status < 400,
      data: {
        targetUrl,
        status: response.status,
        latencyMs,
      },
      message:
        response.status >= 200 && response.status < 400
          ? `Connected to ${effective.name} (${response.status}) in ${latencyMs}ms`
          : `${effective.name} responded with HTTP ${response.status} in ${latencyMs}ms`,
    });
  } catch (error: any) {
    return res.status(502).json({
      success: false,
      message: `Connection failed: ${error.message}`,
    });
  }
});

/**
 * @route   POST /api/integrations/:key/user-context
 * @desc    Proxy user-context lookup to Saafai or FSM (SuperAdmin only)
 */
router.post('/:key/user-context', async (req: Request, res: Response) => {
  try {
    const key = String(req.params.key || '').trim().toLowerCase();
    if (key !== 'saafai' && key !== 'fsm') {
      return res.status(400).json({ success: false, message: 'Unsupported integration key' });
    }

    const phone = String(req.body?.phone || '').trim();
    if (!phone) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }

    const result = await lookupExternalUserContext(key as ExternalPortalKey, phone);
    return res.json({ success: true, data: result });
  } catch (error: any) {
    const status = error?.response?.status || 502;
    const message = error?.response?.data?.message || error.message || 'User context lookup failed';
    return res.status(status).json({ success: false, message });
  }
});

/**
 * @route   POST /api/integrations/:key/filter-options
 * @desc    Proxy cascading filter-options lookup to Saafai or FSM (SuperAdmin only)
 */
router.post('/:key/filter-options', async (req: Request, res: Response) => {
  try {
    const key = String(req.params.key || '').trim().toLowerCase();
    if (key !== 'saafai' && key !== 'fsm') {
      return res.status(400).json({ success: false, message: 'Unsupported integration key' });
    }

    const { phone, companyId, filterKey, filters } = req.body ?? {};
    const trimmedPhone = String(phone || '').trim();
    const trimmedCompanyId = String(companyId || '').trim();
    const trimmedFilterKey = String(filterKey || '').trim();

    if (!trimmedPhone || !trimmedCompanyId || !trimmedFilterKey) {
      return res.status(400).json({
        success: false,
        message: 'phone, companyId, and filterKey are required',
      });
    }

    const options = await lookupExternalFilterOptions(
      key as ExternalPortalKey,
      trimmedPhone,
      trimmedCompanyId,
      trimmedFilterKey,
      filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {},
      { throwOnError: true }
    );

    return res.json({ success: true, data: options });
  } catch (error: any) {
    const status = error?.response?.status || 502;
    const message = error?.response?.data?.message || error.message || 'Filter options lookup failed';
    return res.status(status).json({ success: false, message });
  }
});

/**
 * @route   POST /api/integrations/:key/reports/generate
 * @desc    Proxy report generation to Saafai or FSM and return signed downloadUrl
 */
router.post('/:key/reports/generate', async (req: Request, res: Response) => {
  try {
    const key = String(req.params.key || '').trim().toLowerCase();
    if (key !== 'saafai' && key !== 'fsm') {
      return res.status(400).json({ success: false, message: 'Unsupported integration key' });
    }

    const { phone, companyId, reportKey, format, fromDate, toDate, filters } = req.body ?? {};
    if (!phone || !companyId || !reportKey) {
      return res.status(400).json({
        success: false,
        message: 'phone, companyId, and reportKey are required',
      });
    }

    const result = await generateExternalReport(key as ExternalPortalKey, {
      phone: String(phone).trim(),
      companyId: String(companyId).trim(),
      reportKey: String(reportKey).trim(),
      format: format ? String(format).trim() : 'pdf',
      fromDate: fromDate ? String(fromDate).trim() : undefined,
      toDate: toDate ? String(toDate).trim() : undefined,
      filters: filters && typeof filters === 'object' ? filters : {},
    });

    return res.json({ success: true, data: result });
  } catch (error: any) {
    const status = error?.response?.status || 502;
    const message = error?.response?.data?.message || error.message || 'Report generation failed';
    return res.status(status).json({ success: false, message });
  }
});

export default router;
