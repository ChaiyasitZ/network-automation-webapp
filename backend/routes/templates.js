import express from 'express';
import Joi from 'joi';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AuditLog from '../models/AuditLog.js';
import llmService from '../services/llmService.js';
import { authenticateToken, requireRole } from '../middleware/auth.js';
import { invalidateCache, CacheKeys } from '../lib/cache.js';
import { isValidUuid } from '../lib/supabase.js';
import { evaluateConfigSafety } from '../utils/configSafetyPolicy.js';
import { getClientIp } from '../utils/logger.js';
import {
  listTemplates,
  getTemplate,
  renderTemplate,
  buildTemplateExtractionPrompt,
} from '../templates/ciscoTemplates.js';

const router = express.Router();

router.use(authenticateToken);

const renderRequestSchema = Joi.object({
  template_id: Joi.string().required(),
  device_id: Joi.string().optional().allow('', null),
  params: Joi.object().required(),
});

const aiGuidedRequestSchema = Joi.object({
  template_id: Joi.string().required(),
  device_id: Joi.string().required(),
  prompt: Joi.string().min(5).max(2000).required(),
});

function extractJsonObject(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('AI response did not contain a valid JSON parameter object');
  }
}

// GET /api/templates - List all available Cisco Golden Templates (viewer+)
router.get('/', (req, res) => {
  res.json({
    success: true,
    templates: listTemplates(),
  });
});

// POST /api/templates/render - Render a deterministic Golden Config Template (operator+)
router.post('/render', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = renderRequestSchema.validate(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    const { template_id, device_id, params } = value;
    let device = null;

    if (device_id) {
      if (!isValidUuid(device_id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid device ID format',
        });
      }
      device = await Device.findOneByWorkspace(device_id, req.workspaceId);
      if (!device) {
        return res.status(404).json({
          success: false,
          message: 'Device not found',
        });
      }
    }

    const startTime = Date.now();
    const rendered = renderTemplate(template_id, params, device?.type || 'router');
    const safety = evaluateConfigSafety(rendered.config, device || {});

    if (!safety.allowed) {
      return res.status(400).json({
        success: false,
        message: 'Rendered template configuration blocked by safety policy',
        error: safety.violations.map((v) => v.reason).join('; '),
        violations: safety.violations,
        safety,
      });
    }

    const executionTime = Date.now() - startTime;
    let configuration = null;

    if (device) {
      configuration = await ConfigurationHistory.create({
        device_id: device.id,
        userId: req.userId,
        workspaceId: req.workspaceId,
        prompt: `[Golden Template: ${rendered.templateName}] ${JSON.stringify(rendered.validatedParams)}`,
        generated_config: rendered.config,
        deployment_config: rendered.config,
        ai_model: `golden-template:${rendered.templateId}`,
        execution_time: executionTime,
        status: 'generated',
        approval_status: 'not_required',
        created_at: Date.now(),
      });

      invalidateCache(CacheKeys.configurations(req.workspaceId));
      invalidateCache(`configHistory:${req.workspaceId}`);

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'config.template_render',
        resourceType: 'configuration',
        resourceId: configuration.id,
        status: 'success',
        summary: `Rendered Golden Template "${rendered.templateName}" for ${device.name}`,
        details: {
          template_id: rendered.templateId,
          device_name: device.name,
          device_ip: device.ip_address,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });
    }

    res.json({
      success: true,
      template_id: rendered.templateId,
      template_name: rendered.templateName,
      validated_params: rendered.validatedParams,
      rendered_config: rendered.config,
      safety,
      configuration: configuration
        ? {
            ...configuration,
            id: configuration.id,
            device_name: device.name,
            device_type: device.type,
            validation: { isValid: true, errors: [], warnings: [] },
            safety,
            explanation: `Deterministic Golden Template "${rendered.templateName}" validated against Joi schema.`,
          }
        : null,
    });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      success: false,
      message: err.message || 'Failed to render template',
      code: err.code || undefined,
      details: err.details || undefined,
    });
  }
});

// POST /api/templates/generate-ai - Template-Guided AI (Gemini extracts JSON params -> Golden Template renders CLI)
router.post('/generate-ai', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = aiGuidedRequestSchema.validate(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    const { template_id, device_id, prompt } = value;
    if (!isValidUuid(device_id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const template = getTemplate(template_id);
    if (!template) {
      return res.status(404).json({
        success: false,
        message: `Unknown template "${template_id}"`,
      });
    }

    const device = await Device.findOneByWorkspace(device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    const startTime = Date.now();
    const extractionPrompt = buildTemplateExtractionPrompt(template, prompt, device);

    let rawAiOutput;
    try {
      rawAiOutput = await llmService.generateRawCompletion(extractionPrompt);
    } catch (aiErr) {
      return res.status(503).json({
        success: false,
        message: 'AI service is currently unavailable',
        error: aiErr.message,
      });
    }

    let extractedParams;
    try {
      extractedParams = extractJsonObject(rawAiOutput);
    } catch (parseErr) {
      return res.status(422).json({
        success: false,
        message: 'AI could not extract valid template parameters from the prompt',
        error: parseErr.message,
      });
    }

    const rendered = renderTemplate(template.id, extractedParams, device.type);
    const safety = evaluateConfigSafety(rendered.config, device);

    if (!safety.allowed) {
      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'config.generate_blocked',
        resourceType: 'configuration',
        status: 'blocked',
        summary: `Blocked unsafe template-guided config (${template.id}) for ${device.name}`,
        details: { template_id: template.id, violations: safety.violations },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });
      return res.status(400).json({
        success: false,
        message: 'Template-guided configuration blocked by safety policy',
        error: safety.violations.map((v) => v.reason).join('; '),
        violations: safety.violations,
        safety,
      });
    }

    const executionTime = Date.now() - startTime;
    const configuration = await ConfigurationHistory.create({
      device_id: device.id,
      userId: req.userId,
      workspaceId: req.workspaceId,
      prompt: `[Template-Guided: ${template.name}] ${prompt}`,
      generated_config: rendered.config,
      deployment_config: rendered.config,
      ai_model: `template-guided:${template.id}`,
      execution_time: executionTime,
      status: 'generated',
      approval_status: 'not_required',
      created_at: Date.now(),
    });

    invalidateCache(CacheKeys.configurations(req.workspaceId));
    invalidateCache(`configHistory:${req.workspaceId}`);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device.id,
      action: 'config.template_ai_generate',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: 'success',
      summary: `Template-Guided AI (${template.name}) generated config for ${device.name}`,
      details: {
        template_id: template.id,
        device_name: device.name,
        device_ip: device.ip_address,
        extracted_params: rendered.validatedParams,
        execution_time_ms: executionTime,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      template_id: rendered.templateId,
      template_name: rendered.templateName,
      extracted_params: rendered.validatedParams,
      safety,
      configuration: {
        ...configuration,
        id: configuration.id,
        device_name: device.name,
        device_type: device.type,
        validation: { isValid: true, errors: [], warnings: [] },
        safety,
        explanation: `Parameters extracted by Gemini AI and rendered deterministically through Golden Template "${template.name}".`,
        deployment_config: rendered.config,
      },
    });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      success: false,
      message: err.message || 'Failed to generate template-guided configuration',
      code: err.code || undefined,
      details: err.details || undefined,
    });
  }
});

export default router;
