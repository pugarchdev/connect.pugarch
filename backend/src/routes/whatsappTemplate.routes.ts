import express, { Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { requireDatabaseConnection } from '../middleware/dbConnection';
import { hasCompanyAccess, resolveAuthorizedCompanyId } from '../utils/accessControl';
import WhatsAppTemplate from '../models/WhatsAppTemplate';
import WhatsAppTemplateSyncLog from '../models/WhatsAppTemplateSyncLog';
import CompanyTemplateMapping from '../models/CompanyTemplateMapping';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import { syncTemplatesForCompany } from '../services/whatsappTemplateSyncService';
import { provisionDefaultTemplatesForCompany } from '../services/whatsappTemplateProvisionService';
import { UserRole } from '../config/constants';

const router = express.Router();

router.use(requireDatabaseConnection);
router.use(authenticate);
router.use((req: Request, res: Response, next) => {
  if (req.user?.isSuperAdmin || req.user?.role === UserRole.COMPANY_ADMIN) {
    return next();
  }
  return res.status(403).json({ success: false, message: 'Admin access required.' });
});

router.get('/', async (req: Request, res: Response) => {
  try {
    const { page = 1, limit = 20, status, language, category, companyId, search, approvedOnly } = req.query as any;

    const authScope = await resolveAuthorizedCompanyId(req.user, companyId);
    if (authScope.forbidden) {
      return res.status(403).json({ success: false, message: 'Access denied to this company templates' });
    }
    if (authScope.notFound) {
      return res.status(404).json({ success: false, message: 'Company not found' });
    }

    const scopedCompanyId = authScope.companyObjectId;
    const query: any = { isActive: true };
    if (scopedCompanyId) {
      query.companyId = scopedCompanyId;
      // Filter by current WABA if companyId is provided
      const config = await CompanyWhatsAppConfig.findOne({ companyId: scopedCompanyId, isActive: true }).lean();
      if (config?.businessAccountId) {
        query.businessAccountId = config.businessAccountId;
      }
    }
    if (status) query.status = status;
    if (approvedOnly === 'true') query.status = 'APPROVED';
    if (language) query.language = language;
    if (category) query.category = category;
    if (search) query.name = { $regex: search, $options: 'i' };

    const templates = await WhatsAppTemplate.find(query)
      .sort({ updatedAt: -1 })
      .skip((Number(page) - 1) * Number(limit))
      .limit(Number(limit));

    const total = await WhatsAppTemplate.countDocuments(query);

    const templateNames = templates.map((template) => template.name);
    const mappings = scopedCompanyId
      ? await CompanyTemplateMapping.find({
        companyId: scopedCompanyId,
        templateName: { $in: templateNames }
      })
      : [];

    const mappingByTemplate = mappings.reduce<Record<string, Record<string, string>>>((acc, entry) => {
      const mapSource = entry.mappings instanceof Map ? Object.fromEntries(entry.mappings.entries()) : Object(entry.mappings || {});
      acc[entry.templateName] = mapSource as Record<string, string>;
      return acc;
    }, {});

    const serializedTemplates = templates.map((template) => ({
      ...template.toObject(),
      mapping: mappingByTemplate[template.name] || {}
    }));

    res.json({
      success: true,
      data: serializedTemplates,
      pagination: {
        page: Number(page),
        limit: Number(limit),
        total,
        pages: Math.ceil(total / Number(limit))
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/mapping', async (req: Request, res: Response) => {
  try {
    const { companyId, templateName, mappings } = req.body as {
      companyId?: string;
      templateName?: string;
      mappings?: Record<string, string>;
    };

    if (!companyId || !templateName || !mappings || typeof mappings !== 'object') {
      return res.status(400).json({
        success: false,
        message: 'companyId, templateName and mappings are required'
      });
    }

    const authScope = await resolveAuthorizedCompanyId(req.user, companyId);
    if (authScope.forbidden) {
      return res.status(403).json({ success: false, message: 'Access denied to this company template mapping' });
    }
    if (authScope.notFound || !authScope.companyObjectId) {
      return res.status(404).json({ success: false, message: 'Company not found' });
    }

    const updated = await CompanyTemplateMapping.findOneAndUpdate(
      { companyId: authScope.companyObjectId, templateName },
      { $set: { mappings } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    return res.json({
      success: true,
      data: {
        companyId: authScope.companyObjectId,
        templateName,
        mappings: updated?.mappings instanceof Map
          ? Object.fromEntries(updated.mappings.entries())
          : Object(updated?.mappings || {})
      }
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/logs', async (req: Request, res: Response) => {
  try {
    const { companyId, page = 1, limit = 20 } = req.query as any;
    const authScope = await resolveAuthorizedCompanyId(req.user, companyId);
    if (authScope.forbidden) {
      return res.status(403).json({ success: false, message: 'Access denied to this company logs' });
    }
    if (authScope.notFound) {
      return res.status(404).json({ success: false, message: 'Company not found' });
    }

    const query: any = {};
    if (authScope.companyObjectId) query.companyId = authScope.companyObjectId;

    const logs = await WhatsAppTemplateSyncLog.find(query)
      .sort({ createdAt: -1 })
      .skip((Number(page) - 1) * Number(limit))
      .limit(Number(limit));

    const total = await WhatsAppTemplateSyncLog.countDocuments(query);

    res.json({
      success: true,
      data: logs,
      pagination: {
        page: Number(page),
        limit: Number(limit),
        total,
        pages: Math.ceil(total / Number(limit))
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/:id', async (req: Request, res: Response) => {
  const template = await WhatsAppTemplate.findById(req.params.id);
  if (!template) {
    return res.status(404).json({ success: false, message: 'Template not found' });
  }

  if (!hasCompanyAccess(req.user, template.companyId)) {
    return res.status(403).json({ success: false, message: 'Access denied to this template' });
  }

  return res.json({ success: true, data: template });
});

async function handleSyncTemplates(req: Request, res: Response) {
  try {
    const { companyId } = req.body;
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'companyId is required' });
    }

    const authScope = await resolveAuthorizedCompanyId(req.user, companyId);
    if (authScope.forbidden) {
      return res.status(403).json({ success: false, message: 'Access denied to sync templates for this company' });
    }
    if (authScope.notFound || !authScope.companyObjectId) {
      return res.status(404).json({ success: false, message: 'Company not found' });
    }

    const result = await syncTemplatesForCompany(authScope.companyObjectId);
    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
}

router.post('/sync', handleSyncTemplates);

router.post('/sync-templates', handleSyncTemplates);

router.post('/provision', async (req: Request, res: Response) => {
  try {
    if (!req.user?.isSuperAdmin) {
      return res.status(403).json({ success: false, message: 'SuperAdmin access required to provision Meta templates.' });
    }

    const { companyId, language, includeOtp, includeMedia, dryRun, dashboardUrl } = req.body as {
      companyId?: string;
      language?: string;
      includeOtp?: boolean;
      includeMedia?: boolean;
      dryRun?: boolean;
      dashboardUrl?: string;
    };

    if (!companyId) {
      return res.status(400).json({ success: false, message: 'companyId is required' });
    }

    const result = await provisionDefaultTemplatesForCompany(companyId, {
      language,
      includeOtp,
      includeMedia,
      dryRun,
      dashboardUrl
    });

    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.patch('/:id/activate', async (req: Request, res: Response) => {
  const { isActive } = req.body;
  if (typeof isActive !== 'boolean') {
    return res.status(400).json({ success: false, message: 'isActive must be boolean' });
  }

  const existing = await WhatsAppTemplate.findById(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: 'Template not found' });
  }

  if (!hasCompanyAccess(req.user, existing.companyId)) {
    return res.status(403).json({ success: false, message: 'Access denied to modify this template' });
  }

  existing.isActive = isActive;
  await existing.save();

  return res.json({ success: true, data: existing });
});

export default router;
