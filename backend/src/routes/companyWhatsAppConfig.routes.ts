import express, { Request, Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import axios from 'axios';
import CompanyWhatsAppConfig from '../models/CompanyWhatsAppConfig';
import { getRedisClient, isRedisConnected } from '../config/redis';
import CompanyWhatsAppTemplate from '../models/CompanyWhatsAppTemplate';
import { FlowCacheService } from '../services/flowCacheService';
import { authenticate } from '../middleware/auth';
import { requireSuperAdmin } from '../middleware/rbac';
import { resolveAuthorizedCompanyId } from '../utils/accessControl';
import { provisionDefaultTemplatesForCompany, ProvisionTemplateOptions } from '../services/whatsappTemplateProvisionService';
import {
  META_GRIEVANCE_CMD_STOP,
  META_GRIEVANCE_CMD_RESTART,
  META_GRIEVANCE_CMD_MENU,
  META_GRIEVANCE_CMD_BACK,
  ADMIN_TEMPLATE_NAMES,
  CITIZEN_TEMPLATE_NAMES
} from '../constants/metaGrievanceTemplates';

// ─────────────────────────────────────────────────────────────────────────────
// WhatsApp Template Utilities (In-lined to keep route self-contained)
// ─────────────────────────────────────────────────────────────────────────────

const SUPPORTED_TEMPLATE_LANGS = ['en', 'hi', 'or'] as const;
type TemplateLanguage = typeof SUPPORTED_TEMPLATE_LANGS[number];

/**
 * Splits a template key into its base key and language suffix
 */
const splitTemplateKey = (templateKey: string): { baseKey: string; lang: TemplateLanguage } => {
  const match = String(templateKey || '').match(/^(.*)_(en|hi|or)$/i);
  if (!match) return { baseKey: templateKey, lang: 'en' };
  return {
    baseKey: match[1],
    lang: match[2].toLowerCase() as TemplateLanguage,
  };
};

const TEMPLATE_FOOTER_BY_LANG = {
  grievance: {
    en: 'Digital Grievance Redressal System',
    hi: 'डिजिटल शिकायत निवारण प्रणाली',
    or: 'ଡିଜିଟାଲ ଅଭିଯୋଗ ନିବାରଣ ପ୍ରଣାଳୀ',
  },
  appointment: {
    en: 'Digital Appointment System',
    hi: 'डिजिटल नियुक्ति प्रबंधन प्रणाली',
    or: 'ଡିଜିଟାଲ ନିଯୁକ୍ତି ପରିଚାଳନା ପ୍ରଣାଳୀ',
  },
  generic: {
    en: 'Digital Notification System',
    hi: 'डिजिटल सूचना प्रणाली',
    or: 'ଡିଜିଟାଲ ସୂଚନା ପ୍ରଣାଳୀ',
  },
} as const;

const STATUS_UPDATE_NOTICE_BY_LANG = {
  en: 'You will receive further updates via WhatsApp.',
  hi: 'आपको आगे की जानकारी व्हाट्सएप के माध्यम से प्राप्त होगी।',
  or: 'ଆପଣ ହ୍ୱାଟସଅ୍ୟାପ୍ ମାଧ୍ୟମରେ ପରବର୍ତ୍ତୀ ଅଦ୍ୟତନ ପାଇବେ।',
} as const;

const getFooterType = (baseKey: string) => {
  if (baseKey.startsWith('appointment')) return 'appointment';
  if (baseKey.startsWith('grievance')) return 'grievance';
  return 'generic';
};

/**
 * Normalizes a template message by adding standard footers if missing
 */
const normalizeTemplateMessage = (baseKey: string, lang: TemplateLanguage, message: string): string => {
  if (baseKey.startsWith('cmd_')) return String(message || '').trim();
  const normalized = String(message || '').trim();
  if (!normalized) return normalized;

  const footerType = getFooterType(baseKey);
  const systemLine = TEMPLATE_FOOTER_BY_LANG[footerType][lang];
  const statusNotice = baseKey === 'grievance_status_update' ? STATUS_UPDATE_NOTICE_BY_LANG[lang] : '';

  const hasNotice = !statusNotice || normalized.includes(statusNotice);
  const hasSystem = normalized.includes(systemLine);

  if (hasNotice && hasSystem) return normalized;

  const divider = '━━━━━━━━━━━━━━━━━━━━━━━━━━━━';
  const appendedParts = [
    !hasNotice ? statusNotice : '',
    divider,
    '*{localizedCompanyBrand}*',
    !hasSystem ? systemLine : '',
  ].filter(Boolean);

  return `${normalized}\n\n${appendedParts.join('\n')}`.trim();
};

const router = express.Router();

const CONFIG_INTERNAL_FIELDS = [
  '_id', 'createdAt', 'updatedAt', '__v', 'createdBy',
  'stats', 'isVerified', 'verifiedAt', 'autoProvisionTemplates', 'provisionOptions'
];

function sanitizeConfigPayload(body: Record<string, any>, excludeCompanyId: boolean): Record<string, any> {
  const sanitized = { ...body };
  CONFIG_INTERNAL_FIELDS.forEach((field) => delete sanitized[field]);
  if (excludeCompanyId) {
    delete sanitized.companyId;
  }
  if (Array.isArray(sanitized.activeFlows)) {
    sanitized.activeFlows = sanitized.activeFlows.map((flow: any) => {
      if (flow.flowId && typeof flow.flowId === 'object' && flow.flowId._id) {
        return { ...flow, flowId: flow.flowId._id };
      }
      return flow;
    });
  }
  return sanitized;
}

async function maybeAutoProvisionTemplates(
  config: any,
  body: { autoProvisionTemplates?: boolean; provisionOptions?: ProvisionTemplateOptions }
): Promise<Record<string, any> | undefined> {
  if (!body?.autoProvisionTemplates) return undefined;
  if (!config?.isActive || !config?.businessAccountId || !config?.accessToken) {
    return {
      attempted: false,
      success: false,
      error: 'Active config with WABA ID and Access Token is required for auto-provisioning.'
    };
  }
  try {
    const result = await provisionDefaultTemplatesForCompany(config.companyId, body.provisionOptions || {});
    return { attempted: true, success: true, data: result };
  } catch (err: any) {
    return {
      attempted: true,
      success: false,
      error: err?.message || 'Meta template provisioning failed'
    };
  }
}

/**
 * @route   GET /api/whatsapp-config
 * @desc    Get all WhatsApp configurations (superadmin only)
 * @access  Private/SuperAdmin
 */
router.get('/', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const configs = await CompanyWhatsAppConfig.find()
      .populate('companyId', 'name companyId')
      .populate('activeFlows.flowId', 'flowName flowType')
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: configs
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch WhatsApp configurations',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/whatsapp-config/company/:companyId
 * @desc    Get WhatsApp config for a specific company
 * @access  Private
 */
router.get('/company/:companyId', authenticate, async (req: Request, res: Response) => {
  try {
    const authScope = await resolveAuthorizedCompanyId(req.user, req.params.companyId);
    if (authScope.forbidden) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this company WhatsApp configuration'
      });
    }
    if (authScope.notFound || !authScope.companyObjectId) {
      return res.status(404).json({
        success: false,
        message: 'Company not found'
      });
    }

    let configQuery = CompanyWhatsAppConfig.findOne({ companyId: authScope.companyObjectId })
      .populate('activeFlows.flowId', 'flowName flowType isActive')
      .select('-reportFlowConfig.privateKey');
    if (!req.user?.isSuperAdmin) {
      configQuery = configQuery.select('-accessToken -verifyToken -webhookSecret -appSecret -reportFlowConfig.privateKey');
    }
    const config = await configQuery;

    if (!config) {
      return res.status(404).json({
        success: false,
        message: 'WhatsApp configuration not found'
      });
    }

    res.json({
      success: true,
      data: config
    });
  } catch (error: any) {
    console.error('❌ Error fetching WhatsApp config:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch WhatsApp configuration',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/whatsapp-config/phone/:phoneNumberId
 * @desc    Get WhatsApp config by phone number ID (SuperAdmin only)
 * @access  Private/SuperAdmin
 */
router.get('/phone/:phoneNumberId', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const config = await CompanyWhatsAppConfig.findOne({ 
      phoneNumberId: req.params.phoneNumberId,
      isActive: true
    }).populate('companyId');

    if (!config) {
      return res.status(404).json({
        success: false,
        message: 'WhatsApp configuration not found'
      });
    }

    res.json({
      success: true,
      data: config
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch WhatsApp configuration',
      error: error.message
    });
  }
});

/**
 * @route   POST /api/whatsapp-config
 * @desc    Create or update WhatsApp configuration (superadmin only)
 * @access  Private/SuperAdmin
 * @note    If config exists for company, it will update instead of create
 */
router.post('/', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { companyId, phoneNumberId, phoneNumber } = req.body;
    
    // Validate companyId
    if (!companyId) {
      return res.status(400).json({
        success: false,
        message: 'Company ID is required'
      });
    }

    // Check if config already exists for this company
    let existing = await CompanyWhatsAppConfig.findOne({ companyId });
    
    // If not found by companyId, check if another record HAS this phoneNumberId
    if (!existing && phoneNumberId) {
      existing = await CompanyWhatsAppConfig.findOne({ phoneNumberId });
      if (existing) {
        console.log(`ℹ️ Found existing config by phoneNumberId: ${phoneNumberId}. Reassigning to company: ${companyId}`);
        existing.companyId = companyId; // Reassign if it was orphaned or under wrong company
      }
    }
    
    if (existing) {
      // Check if phoneNumber conflicts with another company's config (excluding the one we found)
      if (phoneNumber && phoneNumber !== existing.phoneNumber) {
        const conflictByPhone = await CompanyWhatsAppConfig.findOne({ 
          phoneNumber, 
          _id: { $ne: existing._id } 
        });
        if (conflictByPhone) {
          return res.status(400).json({
            success: false,
            message: `Phone Number ${phoneNumber} is already used by another company (${conflictByPhone.companyId})`
          });
        }
      }

      
      // Sanitized update
      const updateData = sanitizeConfigPayload(req.body, true);
      if (updateData.reportFlowConfig && typeof updateData.reportFlowConfig === 'object') {
        const existingFlow = existing.reportFlowConfig
          ? (existing.reportFlowConfig as any).toObject?.() ?? existing.reportFlowConfig
          : {};
        updateData.reportFlowConfig = {
          ...existingFlow,
          enabled: Boolean(updateData.reportFlowConfig.enabled),
          flowId: String(updateData.reportFlowConfig.flowId || '').trim(),
          flowMode: updateData.reportFlowConfig.flowMode === 'published' ? 'published' : 'draft',
          ...(typeof updateData.reportFlowConfig.singleScreen === 'boolean'
            ? { singleScreen: updateData.reportFlowConfig.singleScreen }
            : {}),
        };
      }
      
      Object.assign(existing, updateData);
      existing.updatedBy = user._id;
      await existing.save();
      const redis = getRedisClient();
      if (redis && isRedisConnected() && existing.phoneNumberId) {
        void redis.del(`wa_tenant:${existing.phoneNumberId}`).catch(() => {});
      }

      const templateProvisioning = await maybeAutoProvisionTemplates(existing, req.body);

      return res.json({
        success: true,
        message: 'WhatsApp configuration updated successfully',
        data: existing,
        ...(templateProvisioning ? { templateProvisioning } : {})
      });
    }

    // Check for conflicts before creating new config
    if (phoneNumberId) {
      const conflictByPhoneId = await CompanyWhatsAppConfig.findOne({ phoneNumberId });
      if (conflictByPhoneId) {
        return res.status(400).json({
          success: false,
          message: `Phone Number ID ${phoneNumberId} is already used by another company`
        });
      }
    }
    
    if (phoneNumber) {
      const conflictByPhone = await CompanyWhatsAppConfig.findOne({ phoneNumber });
      if (conflictByPhone) {
        return res.status(400).json({
          success: false,
          message: `Phone Number ${phoneNumber} is already used by another company`
        });
      }
    }

    // Sanitized create data
    const createData = sanitizeConfigPayload(req.body, false);

    // Create new config
    const config = await CompanyWhatsAppConfig.create({
      ...createData,
      createdBy: user._id
    });

    const templateProvisioning = await maybeAutoProvisionTemplates(config, req.body);

    res.status(201).json({
      success: true,
      message: 'WhatsApp configuration created successfully',
      data: config,
      ...(templateProvisioning ? { templateProvisioning } : {})
    });
  } catch (error: any) {
    console.error('❌ Error saving WhatsApp config:', error);
    
    // Pass to global error handler for proper status codes (400 for validation/duplicate)
    throw error;
  }
});

/**
 * @route   PUT /api/whatsapp-config/:id
 * @desc    Update WhatsApp configuration (superadmin only)
 * @access  Private/SuperAdmin
 */
router.put('/:id', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { phoneNumberId, phoneNumber } = req.body;
    
    const config = await CompanyWhatsAppConfig.findById(req.params.id);
    if (!config) {
      return res.status(404).json({
        success: false,
        message: 'WhatsApp configuration not found'
      });
    }

    // Check for conflicts with other configs
    if (phoneNumberId && phoneNumberId !== config.phoneNumberId) {
      const conflict = await CompanyWhatsAppConfig.findOne({ 
        phoneNumberId, 
        _id: { $ne: config._id } 
      });
      if (conflict) {
        return res.status(400).json({
          success: false,
          message: `Phone Number ID ${phoneNumberId} is already used by another company`
        });
      }
    }
    
    if (phoneNumber && phoneNumber !== config.phoneNumber) {
      const conflict = await CompanyWhatsAppConfig.findOne({ 
        phoneNumber, 
        _id: { $ne: config._id } 
      });
      if (conflict) {
        return res.status(400).json({
          success: false,
          message: `Phone Number ${phoneNumber} is already used by another company`
        });
      }
    }

    // Sanitized update
    const updateData = sanitizeConfigPayload(req.body, true);
    if (updateData.reportFlowConfig && typeof updateData.reportFlowConfig === 'object') {
      const existingFlow = config.reportFlowConfig
        ? (config.reportFlowConfig as any).toObject?.() ?? config.reportFlowConfig
        : {};
      updateData.reportFlowConfig = {
        ...existingFlow,
        enabled: Boolean(updateData.reportFlowConfig.enabled),
        flowId: String(updateData.reportFlowConfig.flowId || '').trim(),
        flowMode: updateData.reportFlowConfig.flowMode === 'published' ? 'published' : 'draft',
        ...(typeof updateData.reportFlowConfig.singleScreen === 'boolean'
          ? { singleScreen: updateData.reportFlowConfig.singleScreen }
          : {}),
      };
    }

    Object.assign(config, updateData);
    config.updatedBy = user._id;
    
    await config.save();
    await FlowCacheService.invalidateCompanyCache(config.companyId.toString());
    const redis = getRedisClient();
    if (redis && isRedisConnected() && config.phoneNumberId) {
      void redis.del(`wa_tenant:${config.phoneNumberId}`).catch(() => {});
    }

    const templateProvisioning = await maybeAutoProvisionTemplates(config, req.body);

    res.json({
      success: true,
      message: 'WhatsApp configuration updated successfully',
      data: config,
      ...(templateProvisioning ? { templateProvisioning } : {})
    });
  } catch (error: any) {
    console.error('❌ Error updating WhatsApp config:', error);
    // Throwing here will be caught by express-async-errors and passed to our global errorHandler
    throw error;
  }
});

/**
 * @route   POST /api/whatsapp-config/:id/assign-flow
 * @desc    Assign a flow to WhatsApp configuration
 * @access  Private/SuperAdmin
 */
router.post('/:id/assign-flow', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const { flowId, flowType, priority } = req.body;
    const { id } = req.params;
    
    console.log('🔗 Assigning flow to WhatsApp config:', {
      configId: id,
      flowId,
      flowIdType: typeof flowId,
      flowIdValue: flowId,
      flowType,
      priority,
      requestBody: req.body
    });
    
    // Validate required fields
    if (!flowId) {
      console.error('❌ Flow ID is missing from request body');
      return res.status(400).json({
        success: false,
        message: 'Flow ID is required'
      });
    }
    
    // Validate ObjectId format for config ID
    if (!mongoose.Types.ObjectId.isValid(id)) {
      console.error(`❌ Invalid WhatsApp config ID format: ${id}`);
      return res.status(400).json({
        success: false,
        message: `Invalid WhatsApp configuration ID format: ${id}. Expected MongoDB ObjectId.`
      });
    }
    
    // Validate ObjectId format for flow ID
    const flowIdStr = String(flowId).trim();
    if (!mongoose.Types.ObjectId.isValid(flowIdStr)) {
      console.error(`❌ Invalid flow ID format:`, {
        flowId: flowIdStr,
        type: typeof flowId,
        length: flowIdStr.length,
        isValid: mongoose.Types.ObjectId.isValid(flowIdStr)
      });
      return res.status(400).json({
        success: false,
        message: `Invalid flow ID format: ${flowIdStr}. Expected MongoDB ObjectId (_id), not flowId string. Please use the flow's _id field. The ID should be 24 hexadecimal characters.`
      });
    }
    
    // Convert to ObjectId
    const flowObjectId = new mongoose.Types.ObjectId(flowId);
    
    const config = await CompanyWhatsAppConfig.findById(id);
    if (!config) {
      console.error(`❌ WhatsApp config not found: ${id}`);
      return res.status(404).json({
        success: false,
        message: 'WhatsApp configuration not found'
      });
    }

    // ✅ Defensive: clean up any corrupted entries (e.g., { flowId: null })
    if (Array.isArray(config.activeFlows) && config.activeFlows.length > 0) {
      const before = config.activeFlows.length;
      config.activeFlows = config.activeFlows.filter((f: any) => f?.flowId);
      const after = config.activeFlows.length;
      if (after !== before) {
        console.warn(`🧹 Cleaned corrupted activeFlows entries: ${before - after} removed`);
        await config.save();
      }
    }

    // Check if flow already assigned
    const existing = config.activeFlows.find((f: any) => f?.flowId && f.flowId.toString() === flowIdStr);
    if (existing) {
      console.warn(`⚠️ Flow already assigned: ${flowId}`);
      return res.status(400).json({
        success: false,
        message: 'Flow already assigned to this configuration'
      });
    }

    // Add flow to activeFlows
    config.activeFlows.push({
      flowId: flowObjectId,
      flowType: flowType || 'custom',
      isActive: true,
      priority: priority || 0
    } as any);

    await config.save();

    // CRITICAL: Activate the flow in ChatbotFlow model
    // This ensures the flow is active and will be used by the chatbot engine
    try {
      const ChatbotFlow = (await import('../models/ChatbotFlow')).default;
      const flow = await ChatbotFlow.findById(flowObjectId);
      if (flow) {
        // Deactivate other flows for this company
        await ChatbotFlow.updateMany(
          { 
            companyId: config.companyId, 
            _id: { $ne: flow._id }
          },
          { isActive: false }
        );
        // Activate this flow
        flow.isActive = true;
        await flow.save();
        console.log(`✅ Flow activated: ${flow.flowId || flowId}`);
      } else {
        console.warn(`⚠️ Flow not found: ${flowId}`);
      }
    } catch (flowError: any) {
      // Log but don't fail - assignment to config is more important
      console.error('❌ Could not activate flow in ChatbotFlow model:', flowError.message);
    }

    console.log(`✅ Flow assigned successfully: ${flowId} to config ${id}`);
    await FlowCacheService.invalidateCompanyCache(config.companyId.toString());

    res.json({
      success: true,
      message: 'Flow assigned successfully',
      data: config
    });
  } catch (error: any) {
    console.error('❌ Error assigning flow:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack
    });
    res.status(500).json({
      success: false,
      message: error?.message ? `Failed to assign flow: ${error.message}` : 'Failed to assign flow',
      error: error.message
    });
  }
});

/**
 * @route   DELETE /api/whatsapp-config/:id/flow/:flowId
 * @desc    Remove a flow from WhatsApp configuration
 * @access  Private/SuperAdmin
 */
router.delete('/:id/flow/:flowId', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const config = await CompanyWhatsAppConfig.findById(req.params.id);
    if (!config) {
      return res.status(404).json({
        success: false,
        message: 'WhatsApp configuration not found'
      });
    }

    // ✅ Defensive cleanup of corrupted entries
    if (Array.isArray(config.activeFlows) && config.activeFlows.length > 0) {
      config.activeFlows = config.activeFlows.filter((f: any) => f?.flowId);
    }

    const flowIdStr = String(req.params.flowId).trim();
    if (!mongoose.Types.ObjectId.isValid(flowIdStr)) {
      return res.status(400).json({
        success: false,
        message: `Invalid flow ID format: ${flowIdStr}. Expected MongoDB ObjectId.`
      });
    }

    config.activeFlows = config.activeFlows.filter(
      (f: any) => f?.flowId && f.flowId.toString() !== flowIdStr
    );

    await config.save();
    await FlowCacheService.invalidateCompanyCache(config.companyId.toString());

    res.json({
      success: true,
      message: 'Flow removed successfully',
      data: config
    });
  } catch (error: any) {
    console.error('❌ Error removing flow from WhatsApp config:', error);
    res.status(500).json({
      success: false,
      message: error?.message ? `Failed to remove flow: ${error.message}` : 'Failed to remove flow',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/whatsapp-config/company/:companyId/templates
 * @desc    Get WhatsApp message templates for a company
 * @access  Private
 */
router.get('/company/:companyId/templates', authenticate, async (req: Request, res: Response) => {
  try {
    const authScope = await resolveAuthorizedCompanyId(req.user, req.params.companyId);
    if (authScope.forbidden) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to this company WhatsApp templates'
      });
    }
    if (authScope.notFound || !authScope.companyObjectId) {
      return res.status(404).json({ success: false, message: 'Company not found' });
    }
    const cid = authScope.companyObjectId;

    // Fetch all saved templates for this company
    const saved = await CompanyWhatsAppTemplate.find({ companyId: cid });
    const byKey: Record<
      string,
      {
        message: string;
        messageTranslations: Record<string, string>;
        label?: string;
        isActive: boolean;
        keywords: string[];
      }
    > = {};

    saved.forEach((t) => {
      const { baseKey, lang } = splitTemplateKey(t.templateKey);
      const existing = byKey[baseKey] || {
        message: '',
        messageTranslations: { en: '', hi: '', or: '' },
        label: undefined,
        isActive: true,
        keywords: [],
      };

      if (lang) {
        existing.messageTranslations[lang] = normalizeTemplateMessage(
          baseKey,
          lang as 'en' | 'hi' | 'or',
          t.message || '',
        );
      } else {
        existing.message = normalizeTemplateMessage(baseKey, 'en', t.message || '');
        existing.messageTranslations.en = normalizeTemplateMessage(baseKey, 'en', t.message || '');
        existing.label = t.label || existing.label;
        existing.isActive = t.isActive;
        existing.keywords = t.keywords || [];
      }

      if (!lang && t.label) existing.label = t.label;
      if (!lang && Array.isArray(t.keywords)) existing.keywords = t.keywords;
      if (lang && t.isActive === false) existing.isActive = false;

      byKey[baseKey] = existing;
    });

    Object.values(byKey).forEach((entry) => {
      if (!entry.message && entry.messageTranslations.en) {
        entry.message = entry.messageTranslations.en;
      }
    });

    // Convert the merged template data to the final response format
    const allTemplates = Object.entries(byKey).map(([key, data]) => ({
      templateKey: key,
      label: data.label || key,
      message: data.message,
      messageTranslations: data.messageTranslations,
      keywords: data.keywords,
      isActive: data.isActive
    }));

    res.json({ success: true, data: allTemplates });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch WhatsApp templates',
      error: error.message
    });
  }
});

/**
 * @route   PUT /api/whatsapp-config/company/:companyId/templates
 * @desc    Upsert WhatsApp message templates for a company (superadmin only)
 *          Accepts built-in keys AND custom keys — no restriction.
 * @access  Private/SuperAdmin
 */
router.put('/company/:companyId/templates', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const { companyId } = req.params;
    const { templates } = req.body as { 
      templates: Array<{ 
        templateKey: string; 
        label?: string; 
        message: string;
        messageTranslations?: Record<string, string>;
        keywords?: string[];
        isActive?: boolean;
      }> 
    };
    let cid: mongoose.Types.ObjectId;
    if (mongoose.Types.ObjectId.isValid(companyId)) {
      cid = new mongoose.Types.ObjectId(companyId);
    } else {
      const Company = (await import('../models/Company')).default;
      const company = await Company.findOne({ companyId });
      if (!company) return res.status(404).json({ success: false, message: 'Company not found' });
      cid = company._id;
    }
    if (!Array.isArray(templates)) {
      return res.status(400).json({ success: false, message: 'templates array required' });
    }
    for (const t of templates) {
      if (!t.templateKey || typeof t.templateKey !== 'string' || !t.templateKey.trim()) continue;
      const key = t.templateKey.trim().toLowerCase().replace(/\s+/g, '_');
      const translations: Record<string, string> = {
        en: normalizeTemplateMessage(key, 'en', t.messageTranslations?.en ?? t.message ?? ''),
        hi: normalizeTemplateMessage(key, 'hi', t.messageTranslations?.hi ?? ''),
        or: normalizeTemplateMessage(key, 'or', t.messageTranslations?.or ?? ''),
      };

      await CompanyWhatsAppTemplate.findOneAndUpdate(
        { companyId: cid, templateKey: key },
        { 
          message: translations.en, 
          label: t.label ?? key, 
          keywords: Array.isArray(t.keywords) ? t.keywords : [],
          isActive: t.isActive !== false // Default to true if not provided
        },
        { upsert: true, new: true }
      );

      for (const lang of (SUPPORTED_TEMPLATE_LANGS as unknown as string[]).filter((code) => code !== 'en')) {
        await CompanyWhatsAppTemplate.findOneAndUpdate(
          { companyId: cid, templateKey: `${key}_${lang}` },
          {
            message: translations[lang] ?? '',
            label: `${t.label ?? key} (${lang.toUpperCase()})`,
            keywords: [],
            isActive: t.isActive !== false,
          },
          { upsert: true, new: true }
        );
      }
    }
    const updated = await CompanyWhatsAppTemplate.find({ companyId: cid });
    res.json({ success: true, data: updated });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to save WhatsApp templates',
      error: error.message
    });
  }
});

/**
 * @route   DELETE /api/whatsapp-config/company/:companyId/templates/:templateKey
 * @desc    Delete a custom WhatsApp template (built-in keys cannot be deleted, only cleared)
 * @access  Private/SuperAdmin
 */
router.delete('/company/:companyId/templates/:templateKey', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const { companyId, templateKey } = req.params;
    
    // All templates are treated as custom/removable now
    let cid: mongoose.Types.ObjectId;
    if (mongoose.Types.ObjectId.isValid(companyId)) {
      cid = new mongoose.Types.ObjectId(companyId);
    } else {
      const Company = (await import('../models/Company')).default;
      const company = await Company.findOne({ companyId });
      if (!company) return res.status(404).json({ success: false, message: 'Company not found' });
      cid = company._id;
    }

    // Also delete any language variations (e.g. key_hi, key_or)
    const baseKey = templateKey.replace(/_(en|hi|or)$/i, '');
    await CompanyWhatsAppTemplate.deleteMany({ 
      companyId: cid, 
      $or: [
        { templateKey: baseKey },
        { templateKey: `${baseKey}_en` },
        { templateKey: `${baseKey}_hi` },
        { templateKey: `${baseKey}_or` }
      ]
    });

    res.json({ success: true, message: 'Template and its variations deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Failed to delete template', error: error.message });
  }
});

/**
 * @route   POST /api/whatsapp-config/:id/register-flow-key
 * @desc    Generate RSA-2048 key pair (if needed) and register public key with Meta for WhatsApp Flows
 * @access  Private/SuperAdmin
 */
router.post('/:id/register-flow-key', authenticate, requireSuperAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { regenerate = false } = req.body || {};

    const config = await CompanyWhatsAppConfig.findById(req.params.id);
    if (!config) {
      return res.status(404).json({ success: false, message: 'WhatsApp configuration not found' });
    }
    if (!config.phoneNumberId || !config.accessToken) {
      return res.status(400).json({
        success: false,
        message: 'Phone Number ID and Permanent Access Token are required before registering Flow encryption keys'
      });
    }

    let privateKey = config.reportFlowConfig?.privateKey || '';
    let publicKey = config.reportFlowConfig?.publicKey || '';

    if (regenerate || !privateKey || !publicKey) {
      const pair = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      privateKey = pair.privateKey;
      publicKey = pair.publicKey;
    }

    await axios.post(
      `https://graph.facebook.com/v18.0/${config.phoneNumberId}/whatsapp_business_encryption`,
      { business_public_key: publicKey },
      {
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      }
    );

    const keyRegisteredAt = new Date();
    config.reportFlowConfig = {
      enabled: Boolean(config.reportFlowConfig?.enabled),
      flowId: config.reportFlowConfig?.flowId || '',
      flowMode: config.reportFlowConfig?.flowMode === 'published' ? 'published' : 'draft',
      singleScreen: Boolean(config.reportFlowConfig?.singleScreen),
      privateKey,
      publicKey,
      keyRegisteredAt,
    };
    config.updatedBy = user._id;
    await config.save();

    const redis = getRedisClient();
    if (redis && isRedisConnected() && config.phoneNumberId) {
      void redis.del(`wa_tenant:${config.phoneNumberId}`).catch(() => {});
    }

    return res.json({
      success: true,
      message: 'WhatsApp Flow encryption key generated and registered with Meta',
      data: {
        publicKey,
        keyRegisteredAt,
      },
    });
  } catch (error: any) {
    const metaErr = error?.response?.data?.error?.message || error?.message || 'Failed to register Flow encryption key';
    console.error('❌ Error registering WhatsApp Flow key:', error?.response?.data || error);
    return res.status(500).json({
      success: false,
      message: metaErr,
    });
  }
});

export default router;
