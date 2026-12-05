import express from 'express';
import crypto from 'crypto';
import Joi from 'joi';
import { config as appConfig } from '../config/config.js';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import AuditLog from '../models/AuditLog.js';
import llmService from '../services/llmService.js';
import sshService from '../services/sshService.js';
import { authenticateToken, requireRole } from '../middleware/auth.js';
import { getOrSetCache, invalidateCache, CacheKeys } from '../lib/cache.js';
import { isValidUuid } from '../lib/supabase.js';
import { evaluateConfigSafety } from '../utils/configSafetyPolicy.js';
import {
  computeCiscoConfigDiff,
  detectArchiveAndRollbackSupport,
} from '../utils/configDiff.js';
import { getClientIp } from '../utils/logger.js';
import {
  extractInterfaceReferences,
  parseInterfaceBriefOutput,
  compareInterfaces,
} from '../utils/interfaceNaming.js';

const router = express.Router();

// Apply authentication middleware to all routes
router.use(authenticateToken);

function invalidateConfigCaches(workspaceId) {
  invalidateCache(CacheKeys.configurations(workspaceId));
  invalidateCache(`configHistory:${workspaceId}`);
}

// Helper function for user-friendly error messages
function getErrorMessage(errorType) {
  switch (errorType) {
    case 'connection_timeout':
      return 'Device is unreachable - check network connectivity and device status';
    case 'authentication_failed':
      return 'Authentication failed - check device credentials';
    case 'deployment_error':
      return 'Configuration deployment failed - check device configuration and syntax';
    default:
      return 'Unknown deployment error occurred';
  }
}

// Validation schemas
const generateConfigSchema = Joi.object({
  device_id: Joi.string().required(),
  prompt: Joi.string().min(10).max(2000).required(),
});

const applyConfigSchema = Joi.object({
  configuration_id: Joi.string().required(),
  skip_backup: Joi.boolean().default(false),
  override_config: Joi.string().allow('', null).max(200000).optional(),
});

async function createPreChangeAutoBackup(device, userId, workspaceId, configuration, req) {
  const backupResult = await sshService.createFullBackup(device, {
    config_type: 'running-config',
  });

  if (!backupResult.success || !backupResult.runningConfig) {
    throw new Error(
      `Pre-change auto-backup failed: ${backupResult.runningError || backupResult.generalError || 'Unable to retrieve running-config'}`
    );
  }

  const configHash = crypto
    .createHash('sha256')
    .update(backupResult.runningConfig)
    .digest('hex');

  const existingDuplicate = await ConfigurationBackup.findDuplicateHash(device.id, configHash);
  if (existingDuplicate) {
    await AuditLog.record({
      userId,
      workspaceId,
      deviceId: device.id,
      action: 'backup.pre_change_auto',
      resourceType: 'backup',
      resourceId: existingDuplicate.id,
      status: 'success',
      summary: `Reused matching pre-change backup "${existingDuplicate.backup_name}" for ${device.name}`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        configuration_id: configuration.id,
        reused: true,
      },
      ipAddress: getClientIp(req),
      requestId: req?.requestId,
    });
    return { backup: existingDuplicate, reused: true };
  }

  const timestampLabel = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = await ConfigurationBackup.create({
    device_id: device.id,
    userId,
    workspaceId,
    backup_name: `Pre-Change: ${device.name} - ${timestampLabel}`,
    description: `Automatic pre-change snapshot before deploying: ${String(configuration.prompt || '').substring(0, 120)}`,
    running_config: backupResult.runningConfig,
    backup_type: 'pre_change',
    config_type: 'running-config',
    file_size: backupResult.runningConfigSize || Buffer.byteLength(backupResult.runningConfig, 'utf8'),
    config_hash: configHash,
    created_by: 'auto-pre-change',
    is_restore_point: true,
    tags: ['pre-change', 'auto'],
  });

  invalidateCache(CacheKeys.backups(workspaceId));

  await AuditLog.record({
    userId,
    workspaceId,
    deviceId: device.id,
    action: 'backup.pre_change_auto',
    resourceType: 'backup',
    resourceId: backup.id,
    status: 'success',
    summary: `Created automatic pre-change backup for ${device.name}`,
    details: {
      device_name: device.name,
      device_ip: device.ip_address,
      backup_name: backup.backup_name,
      configuration_id: configuration.id,
      reused: false,
    },
    ipAddress: getClientIp(req),
    requestId: req?.requestId,
  });

  return { backup, reused: false };
}

const generateMultiConfigSchema = Joi.object({
  device_ids: Joi.array().items(Joi.string()).min(1).max(20).required(),
  prompt: Joi.string().min(10).max(2000).required(),
});

const rateConfigSchema = Joi.object({
  configuration_id: Joi.string().required(),
  user_rating: Joi.number().min(1).max(5).required(),
  feedback_text: Joi.string().max(1000).optional(),
});

const translateSchema = Joi.object({
  text: Joi.string().min(1).max(2000).required(),
  from: Joi.string().valid('en', 'th').required(),
  to: Joi.string().valid('en', 'th').required(),
});

// GET /api/configurations/ai-status - Get AI service status
router.get('/ai-status', async (req, res) => {
  try {
    const status = await llmService.getServiceStatus();
    res.json({
      success: true,
      llmService: status,
    });
  } catch (error) {
    console.error('Error getting AI status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get AI status',
      llmService: {
        status: 'error',
        error: error.message,
      },
    });
  }
});

// GET /api/configurations/analytics - Get configuration analytics
router.get('/analytics', async (req, res) => {
  try {
    const { days = 7 } = req.query;
    const dateThreshold = Date.now() - parseInt(days) * 24 * 60 * 60 * 1000;

    const [rows, workspaceDevices] = await Promise.all([
      ConfigurationHistory.findAnalyticsSinceByWorkspace(req.workspaceId, dateThreshold),
      Device.findAllSimpleByWorkspace(req.workspaceId),
    ]);

    const deviceTypeById = new Map(workspaceDevices.map((d) => [d.id, d.type]));

    let execSum = 0;
    let execCount = 0;
    let minExec = Infinity;
    let maxExec = -Infinity;
    let successfulDeployments = 0;

    const byType = new Map();

    for (const row of rows) {
      const execTime = typeof row.execution_time === 'number' ? row.execution_time : null;
      if (execTime !== null) {
        execSum += execTime;
        execCount += 1;
        if (execTime < minExec) minExec = execTime;
        if (execTime > maxExec) maxExec = execTime;
      }

      if (row.status === 'deployed') {
        successfulDeployments += 1;
      }

      const deviceType = deviceTypeById.get(row.device_id);
      if (deviceType) {
        const entry = byType.get(deviceType) || {
          device_type: deviceType,
          generation_count: 0,
          exec_sum: 0,
          exec_count: 0,
          deployed_count: 0,
        };
        entry.generation_count += 1;
        if (execTime !== null) {
          entry.exec_sum += execTime;
          entry.exec_count += 1;
        }
        if (row.status === 'deployed') {
          entry.deployed_count += 1;
        }
        byType.set(deviceType, entry);
      }
    }

    const performance = rows.length
      ? {
          avg_execution_time: execCount > 0 ? execSum / execCount : 0,
          min_execution_time: execCount > 0 ? minExec : 0,
          max_execution_time: execCount > 0 ? maxExec : 0,
          total_generations: rows.length,
          successful_deployments: successfulDeployments,
        }
      : {
          avg_execution_time: 0,
          min_execution_time: 0,
          max_execution_time: 0,
          total_generations: 0,
          successful_applications: 0,
        };

    const deviceTypes = Array.from(byType.values())
      .map((item) => ({
        device_type: item.device_type,
        generation_count: item.generation_count,
        avg_execution_time: item.exec_count > 0 ? item.exec_sum / item.exec_count : 0,
        deployed_count: item.deployed_count,
      }))
      .sort((a, b) => b.generation_count - a.generation_count);

    res.json({
      success: true,
      analytics: {
        period: `${days} days`,
        performance,
        deviceTypes,
      },
    });
  } catch (error) {
    console.error('Error fetching analytics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch analytics',
    });
  }
});

// POST /api/configurations/translate - Translate prompt between English and Thai (operator+)
router.post('/translate', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = translateSchema.validate(req.body);

    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    const { text, from, to } = value;

    if (from === to) {
      return res.json({
        success: true,
        translatedText: text,
        from,
        to,
      });
    }

    const langNames = { en: 'English', th: 'Thai' };
    const translationPrompt = `Translate the following network configuration prompt from ${langNames[from]} to ${langNames[to]}. 
Keep all technical terms (like IP addresses, interface names, VLAN numbers, protocol names) unchanged.
Only translate the descriptive text.
Return ONLY the translated text, nothing else.

Text to translate:
${text}`;

    const translatedText = await llmService.generateRawCompletion(translationPrompt);

    res.json({
      success: true,
      translatedText: translatedText.trim(),
      from,
      to,
    });
  } catch (err) {
    console.error('Translation error:', err);
    res.status(500).json({
      success: false,
      message: 'Translation failed',
      error: err.message,
    });
  }
});

// POST /api/configurations/generate - Generate configuration using Enhanced AI (operator+)
router.post('/generate', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = generateConfigSchema.validate(req.body);

    if (error) {
      console.error('❌ Validation error:', error.details);
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
        receivedData: req.body,
      });
    }

    const { device_id, prompt } = value;

    if (!isValidUuid(device_id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
        device_id,
        error: 'Device ID must be a valid UUID',
      });
    }

    const device = await Device.findOneByWorkspace(device_id, req.workspaceId);
    if (!device) {
      console.error('❌ Device not found:', device_id);
      return res.status(404).json({
        success: false,
        message: 'Device not found',
        device_id,
      });
    }

    const startTime = Date.now();
    console.log('🤖 Starting AI generation...');

    let aiResult;
    try {
      aiResult = await llmService.generateConfiguration(
        prompt,
        device.type,
        {
          name: device.name,
          model: device.model,
          location: device.location,
        },
        'cisco_cli',
        true
      );
    } catch (aiError) {
      console.error('❌ AI Service Error:', aiError.message);
      return res.status(503).json({
        success: false,
        message: 'AI service is currently unavailable',
        error: aiError.message,
        suggestions: [
          'Check your GEMINI_API_KEY in backend/.env',
          'Verify your Gemini Free Tier key at https://aistudio.google.com/apikey',
          'Try again in a moment if you hit Free Tier rate limits',
        ],
      });
    }
    const executionTime = Date.now() - startTime;

    if (!aiResult.success) {
      console.error('❌ AI generation failed:', aiResult.error);
      return res.status(400).json({
        success: false,
        message: 'AI generation failed',
        error: aiResult.error,
        executionTime,
      });
    }

    const safety = evaluateConfigSafety(
      aiResult.deploymentConfig || aiResult.configuration,
      device
    );
    if (!safety.allowed) {
      console.warn('🛑 Safety policy blocked generated config:', safety.violations);
      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'config.generate_blocked',
        resourceType: 'configuration',
        status: 'blocked',
        summary: `Blocked unsafe generated config for ${device.name}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          violations: safety.violations,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });
      return res.status(400).json({
        success: false,
        message: 'Generated configuration blocked by safety policy',
        error: safety.violations.map((v) => v.reason).join('; '),
        violations: safety.violations,
        safety,
        executionTime,
      });
    }

    // Generate explanation (bounded at 15s locally)
    let explanationText = 'Explanation unavailable';
    try {
      const explanationPromise = llmService.generateExplanation(
        aiResult.displayConfig || aiResult.configuration,
        device.type,
        prompt
      );
      const timeout = new Promise((resolve) =>
        setTimeout(() => resolve({ success: false, timedOut: true }), 15000)
      );
      const explanationResult = await Promise.race([explanationPromise, timeout]);

      if (explanationResult.success && !explanationResult.timedOut) {
        explanationText = explanationResult.explanation;
      }
    } catch (explErr) {
      console.warn('⚠️ Explanation generation failed:', explErr.message);
    }

    const currentTimestamp = Date.now();
    const configuration = await ConfigurationHistory.create({
      device_id,
      userId: req.userId,
      workspaceId: req.workspaceId,
      prompt,
      generated_config: aiResult.configuration,
      deployment_config: aiResult.deploymentConfig,
      ai_model: aiResult.model || llmService.getActiveModel(),
      execution_time: executionTime,
      status: 'generated',
      approval_status: 'not_required',
      created_at: currentTimestamp,
    });

    invalidateConfigCaches(req.workspaceId);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device.id,
      action: 'config.generate',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: 'success',
      summary: `Generated configuration for ${device.name} (${configuration.ai_model})`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        ai_model: configuration.ai_model,
        execution_time_ms: executionTime,
        safety_warnings: safety.warnings?.length || 0,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    const responseConfig = {
      ...configuration,
      id: configuration.id,
      device_name: device.name,
      device_type: device.type,
      validation: aiResult.validation,
      confidenceScore: aiResult.confidenceScore,
      recommendations: aiResult.recommendations,
      safety,
      explanation: explanationText,
      deployment_config: aiResult.deploymentConfig,
    };

    res.json({
      success: true,
      configuration: responseConfig,
    });
  } catch (error) {
    console.error('❌ Unexpected error in configuration generation:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to generate configuration',
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined,
    });
  }
});

// POST /api/configurations/generate-multi - Generate configuration for multiple devices (operator+)
router.post('/generate-multi', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = generateMultiConfigSchema.validate(req.body);

    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    const { device_ids, prompt } = value;
    const devices = await Device.findByIdsForWorkspace(device_ids, req.workspaceId);

    if (devices.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'No valid devices found',
      });
    }

    const results = [];
    const startTime = Date.now();
    const multiResult = await llmService.generateMultiDeviceConfiguration(prompt, devices);

    if (multiResult.success && multiResult.configs) {
      const processDevice = async (device) => {
        const deviceConfig = multiResult.configs[device.name];
        const executionTime = Date.now() - startTime;

        if (!deviceConfig || !deviceConfig.success) {
          return {
            device_id: device.id,
            device_name: device.name,
            device_type: device.type,
            success: false,
            error: deviceConfig?.error || 'No configuration generated for this device',
            execution_time: executionTime,
          };
        }

        try {
          const safety = evaluateConfigSafety(
            deviceConfig.deploymentConfig || deviceConfig.configuration,
            device
          );
          if (!safety.allowed) {
            return {
              device_id: device.id,
              device_name: device.name,
              device_type: device.type,
              success: false,
              blockedBySafetyPolicy: true,
              error: `Configuration blocked by safety policy: ${safety.violations
                .map((v) => v.reason)
                .join('; ')}`,
              violations: safety.violations,
              execution_time: executionTime,
            };
          }

          let explanationText = 'Explanation unavailable';
          try {
            const explanationPromise = llmService.generateExplanation(
              deviceConfig.displayConfig || deviceConfig.configuration,
              device.type,
              prompt
            );
            const timeout = new Promise((resolve) =>
              setTimeout(() => resolve({ success: false, timedOut: true }), 15000)
            );
            const explanationResult = await Promise.race([explanationPromise, timeout]);
            if (explanationResult.success && !explanationResult.timedOut) {
              explanationText = explanationResult.explanation;
            }
          } catch (explErr) {
            console.warn('⚠️ Explanation skipped:', explErr.message);
          }

          const currentTimestamp = Date.now();
          const configuration = await ConfigurationHistory.create({
            device_id: device.id,
            userId: req.userId,
            workspaceId: req.workspaceId,
            prompt,
            generated_config: deviceConfig.configuration,
            deployment_config: deviceConfig.deploymentConfig,
            ai_model: deviceConfig.model || llmService.getActiveModel(),
            execution_time: executionTime,
            status: 'generated',
            approval_status: 'not_required',
            created_at: currentTimestamp,
          });

          return {
            device_id: device.id,
            device_name: device.name,
            device_type: device.type,
            success: true,
            configuration: {
              ...configuration,
              id: configuration.id,
              device_name: device.name,
              device_type: device.type,
              validation: deviceConfig.validation,
              confidenceScore: deviceConfig.confidenceScore,
              recommendations: deviceConfig.recommendations,
              safety,
              explanation: explanationText,
              deployment_config: deviceConfig.deploymentConfig,
            },
          };
        } catch (deviceError) {
          return {
            device_id: device.id,
            device_name: device.name,
            device_type: device.type,
            success: false,
            error: deviceError.message,
            execution_time: Date.now() - startTime,
          };
        }
      };

      const deviceResults = await Promise.all(devices.map(processDevice));
      results.push(...deviceResults);
    } else {
      for (const device of devices) {
        results.push({
          device_id: device.id,
          device_name: device.name,
          device_type: device.type,
          success: false,
          error: multiResult.error || 'Multi-device generation failed',
        });
      }
    }

    invalidateConfigCaches(req.workspaceId);

    const successCount = results.filter((r) => r.success).length;

    res.json({
      success: true,
      message: `Generated configurations for ${successCount}/${devices.length} devices`,
      total: devices.length,
      succeeded: successCount,
      failed: devices.length - successCount,
      results,
    });
  } catch (error) {
    console.error('❌ Multi-device generation error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to generate configurations',
      error: error.message,
    });
  }
});

// POST /api/configurations/rate - Rate a configuration (operator+)
router.post('/rate', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = rateConfigSchema.validate(req.body);

    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    const { configuration_id, user_rating, feedback_text } = value;
    if (!isValidUuid(configuration_id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const configuration = await ConfigurationHistory.updateByIdAndWorkspace(
      configuration_id,
      req.workspaceId,
      { user_rating, feedback_text }
    );

    if (!configuration) {
      return res.status(404).json({
        success: false,
        message: 'Configuration not found',
      });
    }

    invalidateConfigCaches(req.workspaceId);

    res.json({
      success: true,
      message: 'Configuration rated successfully',
    });
  } catch (error) {
    console.error('Error rating configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to rate configuration',
    });
  }
});

// PUT /api/configurations/:id - Persist user edits to a generated (not-yet-deployed) configuration (operator+)
router.put('/:id', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const rawConfig = req.body?.generated_config;
    const trimmedConfig = typeof rawConfig === 'string' ? rawConfig.trim() : '';
    if (!trimmedConfig || trimmedConfig.length > 200000) {
      return res.status(400).json({
        success: false,
        message: 'Configuration content must be between 1 and 200,000 characters',
      });
    }

    const configuration = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId, {
      status: 'generated',
    });

    if (!configuration) {
      return res.status(404).json({
        success: false,
        message: 'Generated configuration not found or already deployed',
      });
    }

    const device = await Device.findOneByWorkspace(configuration.device_id, req.workspaceId);
    const safety = evaluateConfigSafety(trimmedConfig, device || {});

    const updatePayload = {
      generated_config: trimmedConfig,
      deployment_config: trimmedConfig,
    };

    // Editing an already-approved config invalidates prior approval so it must be re-reviewed
    if (configuration.approval_status === 'approved') {
      updatePayload.approval_status = 'not_required';
      updatePayload.approved_by = null;
      updatePayload.approved_at = null;
      updatePayload.approval_note = null;
    }

    const updated = await ConfigurationHistory.updateById(configuration.id, updatePayload);

    invalidateConfigCaches(req.workspaceId);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device?.id || configuration.device_id,
      action: 'config.edit',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: safety.allowed ? 'success' : 'warning',
      summary: `Edited generated configuration for ${device?.name || 'device'}`,
      details: {
        device_name: device?.name || null,
        device_ip: device?.ip_address || null,
        line_count: trimmedConfig.split('\n').length,
        safety_allowed: safety.allowed,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: 'Configuration updated successfully',
      configuration: updated,
      safety,
    });
  } catch (error) {
    console.error('❌ Error updating configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update configuration',
      error: error.message,
    });
  }
});

// POST /api/configurations/:id/request-approval - Submit generated configuration for 4-eyes approval (operator+)
router.post(
  '/:id/request-approval',
  requireRole('operator', 'approver', 'admin'),
  async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid configuration ID format',
        });
      }

      const configuration = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId, {
        status: 'generated',
      });
      if (!configuration) {
        return res.status(404).json({
          success: false,
          message: 'Generated configuration not found or already deployed',
        });
      }

      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : null;
      const updated = await ConfigurationHistory.updateById(configuration.id, {
        approval_status: 'pending',
        approved_by: null,
        approved_at: null,
        approval_note: note,
      });

      invalidateConfigCaches(req.workspaceId);

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: configuration.device_id,
        action: 'config.approval_requested',
        resourceType: 'configuration',
        resourceId: configuration.id,
        status: 'success',
        summary: `Requested change approval for configuration ${configuration.id}`,
        details: { note },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      res.json({
        success: true,
        message: 'Change approval requested',
        configuration: updated,
      });
    } catch (error) {
      console.error('Error requesting approval:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to request approval',
      });
    }
  }
);

// POST /api/configurations/:id/approve - Approve a generated configuration (approver / admin)
router.post('/:id/approve', requireRole('approver', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const configuration = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId, {
      status: 'generated',
    });
    if (!configuration) {
      return res.status(404).json({
        success: false,
        message: 'Generated configuration not found or already deployed',
      });
    }

    if (
      appConfig.auth.requireChangeApproval &&
      req.userRole === 'approver' &&
      configuration.userId === req.userId
    ) {
      return res.status(403).json({
        success: false,
        message:
          'Approvers cannot approve their own configuration changes. Another approver or admin must review.',
        code: 'SELF_APPROVAL_NOT_ALLOWED',
      });
    }

    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : null;
    const updated = await ConfigurationHistory.updateById(configuration.id, {
      approval_status: 'approved',
      approved_by: req.userId,
      approved_at: new Date().toISOString(),
      approval_note: note,
    });

    invalidateConfigCaches(req.workspaceId);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: configuration.device_id,
      action: 'config.approved',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: 'success',
      summary: `Approved configuration ${configuration.id} for deployment`,
      details: { note },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: 'Configuration approved for deployment',
      configuration: updated,
    });
  } catch (error) {
    console.error('Error approving configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to approve configuration',
    });
  }
});

// POST /api/configurations/:id/reject - Reject a generated configuration (approver / admin)
router.post('/:id/reject', requireRole('approver', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const configuration = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId, {
      status: 'generated',
    });
    if (!configuration) {
      return res.status(404).json({
        success: false,
        message: 'Generated configuration not found or already deployed',
      });
    }

    const note =
      typeof req.body?.note === 'string' && req.body.note.trim()
        ? req.body.note.trim().slice(0, 500)
        : 'Rejected by reviewer';

    const updated = await ConfigurationHistory.updateById(configuration.id, {
      approval_status: 'rejected',
      approved_by: req.userId,
      approved_at: new Date().toISOString(),
      approval_note: note,
    });

    invalidateConfigCaches(req.workspaceId);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: configuration.device_id,
      action: 'config.rejected',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: 'warning',
      summary: `Rejected configuration ${configuration.id}`,
      details: { note },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: 'Configuration rejected',
      configuration: updated,
    });
  } catch (error) {
    console.error('Error rejecting configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to reject configuration',
    });
  }
});

// POST /api/configurations/:id/verify-interfaces - Verify interface names against live device (operator+)
router.post(
  '/:id/verify-interfaces',
  requireRole('operator', 'approver', 'admin'),
  async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid configuration ID format',
        });
      }

      const configuration = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId);
      if (!configuration) {
        return res.status(404).json({ success: false, message: 'Configuration not found' });
      }

      const device = await Device.findOneByWorkspace(configuration.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({ success: false, message: 'Device not found' });
    }

    const configText =
      (typeof req.body?.override_config === 'string' && req.body.override_config.trim()) ||
      configuration.deployment_config ||
      configuration.generated_config ||
      '';
    const configInterfaces = extractInterfaceReferences(configText);

    if (configInterfaces.length === 0) {
      return res.json({
        success: true,
        checked: false,
        reachable: null,
        message: 'No interface references found in this configuration',
        matched: [],
        mismatches: [],
      });
    }

    let liveInterfaces = [];
    let source = 'none';

    try {
      const result = await sshService.executeCommand(device, 'show ip interface brief');
      liveInterfaces = parseInterfaceBriefOutput(result.output || '');
      source = 'direct-ssh';
    } catch (liveErr) {
      console.warn('⚠️ Interface verification: could not reach device -', liveErr.message);
      return res.json({
        success: true,
        checked: false,
        reachable: false,
        message: `Could not verify interfaces against the device: ${liveErr.message}`,
        matched: [],
        mismatches: [],
      });
    }

    if (liveInterfaces.length === 0) {
      return res.json({
        success: true,
        checked: false,
        reachable: true,
        message: 'Device returned no interfaces to compare against',
        matched: [],
        mismatches: [],
      });
    }

    const { matched, mismatched } = compareInterfaces(configInterfaces, liveInterfaces);

    res.json({
      success: true,
      checked: true,
      reachable: true,
      source,
      deviceInterfaces: liveInterfaces,
      matched,
      mismatches: mismatched,
      blocked: mismatched.length > 0,
    });
  } catch (error) {
    console.error('❌ Interface verification error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to verify interfaces',
      error: error.message,
    });
  }
});

// POST /api/configurations/:id/dry-run - Preview diff, safety policy, interface check & rollback readiness (operator+)
router.post('/:id/dry-run', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const configuration = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId);
    if (!configuration) {
      return res.status(404).json({ success: false, message: 'Configuration not found' });
    }

    const device = await Device.findOneByWorkspace(configuration.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({ success: false, message: 'Device not found' });
    }

    const configText =
      req.body?.override_config ||
      configuration.deployment_config ||
      configuration.generated_config ||
      '';
    const safety = evaluateConfigSafety(configText, device);
    const configInterfaces = extractInterfaceReferences(configText);

    let baselineConfig = '';
    let baselineSource = 'none';
    let deviceInterfaces = [];
    let matched = [];
    let mismatches = [];

    try {
      const backupRes = await sshService.createFullBackup(device, {
        config_type: 'running-config',
      });
      if (backupRes.success && backupRes.runningConfig) {
        baselineConfig = backupRes.runningConfig;
        baselineSource = 'live-ssh';
      }
    } catch {
      // Fall back to latest saved backup in Supabase
    }

    if (!baselineConfig) {
      const recentBackups = await ConfigurationBackup.findByDevice(device.id, {
        limit: 1,
        offset: 0,
        includeConfig: true,
      });
      if (recentBackups.length > 0 && recentBackups[0].running_config) {
        baselineConfig = recentBackups[0].running_config;
        baselineSource = 'latest-backup';
      }
    }

    if (configInterfaces.length > 0) {
      try {
        const intfRes = await sshService.executeCommand(device, 'show ip interface brief');
        deviceInterfaces = parseInterfaceBriefOutput(intfRes.output || '');
        if (deviceInterfaces.length > 0) {
          const cmp = compareInterfaces(configInterfaces, deviceInterfaces);
          matched = cmp.matched;
          mismatches = cmp.mismatched;
        }
      } catch {
        // Non-fatal during dry-run if device is unreachable
      }
    }

    const diff = computeCiscoConfigDiff(baselineConfig, configText);
    const rollbackReadiness = detectArchiveAndRollbackSupport(baselineConfig, device.type);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device.id,
      action: 'config.dry_run',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: safety.allowed ? 'success' : 'blocked',
      summary: `Dry-run diff preview for ${device.name} (${baselineSource})`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        baseline_source: baselineSource,
        additions: diff.summary.additions,
        removals: diff.summary.removals,
        safety_allowed: safety.allowed,
        interface_mismatches: mismatches.length,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      device: {
        id: device.id,
        name: device.name,
        type: device.type,
        ip_address: device.ip_address,
      },
      baselineSource,
      safety,
      interfaces: {
        checked: deviceInterfaces.length > 0,
        deviceInterfaces,
        matched,
        mismatches,
        blocked: mismatches.length > 0,
      },
      diff,
      rollbackReadiness,
    });
  } catch (error) {
    console.error('Error running dry-run preview:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to run dry-run preview',
      error: error.message,
    });
  }
});

// POST /api/configurations/apply - Apply configuration to device (operator with approval if enabled; approver/admin)
router.post('/apply', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = applyConfigSchema.validate(req.body);

    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    const { configuration_id, skip_backup = false, override_config } = value;
    if (!isValidUuid(configuration_id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const configuration = await ConfigurationHistory.findOneByWorkspace(
      configuration_id,
      req.workspaceId,
      { status: 'generated' }
    );

    if (!configuration) {
      return res.status(404).json({
        success: false,
        message: 'Configuration not found or already deployed',
      });
    }

    const device = await Device.findOneByWorkspace(configuration.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    const trimmedOverride =
      typeof override_config === 'string' && override_config.trim() ? override_config.trim() : '';

    // 4-Eyes Change Approval Gate for operators when REQUIRE_CHANGE_APPROVAL=true
    if (appConfig.auth.requireChangeApproval && req.userRole === 'operator') {
      if (configuration.approval_status !== 'approved') {
        await AuditLog.record({
          userId: req.userId,
          workspaceId: req.workspaceId,
          deviceId: device.id,
          action: 'config.deploy_blocked',
          resourceType: 'configuration',
          resourceId: configuration.id,
          status: 'blocked',
          summary: `Blocked unapproved deployment by operator on ${device.name}`,
          details: {
            device_name: device.name,
            device_ip: device.ip_address,
            approval_status: configuration.approval_status,
          },
          ipAddress: getClientIp(req),
          requestId: req.requestId,
        });
        return res.status(403).json({
          success: false,
          message:
            'Change approval from an approver or admin is required before deploying this configuration.',
          code: 'APPROVAL_REQUIRED',
          approval_status: configuration.approval_status,
        });
      }

      const approvedBody = (
        configuration.deployment_config ||
        configuration.generated_config ||
        ''
      ).trim();
      if (trimmedOverride && trimmedOverride !== approvedBody) {
        return res.status(403).json({
          success: false,
          message:
            'Cannot modify an approved configuration at deploy time. Save edits and request re-approval.',
          code: 'APPROVAL_INVALIDATED',
        });
      }
    }

    const configToApply =
      trimmedOverride || configuration.deployment_config || configuration.generated_config;

    if (trimmedOverride) {
      await ConfigurationHistory.updateById(configuration.id, {
        generated_config: trimmedOverride,
        deployment_config: trimmedOverride,
      });
    }
    const safety = evaluateConfigSafety(configToApply, device);
    if (!safety.allowed) {
      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'config.deploy_blocked',
        resourceType: 'configuration',
        resourceId: configuration.id,
        status: 'blocked',
        summary: `Deployment blocked by safety policy for ${device.name}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          violations: safety.violations,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });
      return res.status(400).json({
        success: false,
        message: 'Deployment blocked by safety policy',
        error: safety.violations.map((v) => v.reason).join('; '),
        violations: safety.violations,
        safety,
      });
    }

    let preChangeBackup = null;
    let preChangeReused = false;
    if (!skip_backup) {
      try {
        const autoBackup = await createPreChangeAutoBackup(
          device,
          req.userId,
          req.workspaceId,
          configuration,
          req
        );
        preChangeBackup = autoBackup.backup;
        preChangeReused = autoBackup.reused;
      } catch (backupErr) {
        await ConfigurationHistory.updateById(configuration.id, {
          status: 'failed',
          error_message: backupErr.message,
        });
        invalidateConfigCaches(req.workspaceId);

        await AuditLog.record({
          userId: req.userId,
          workspaceId: req.workspaceId,
          deviceId: device.id,
          action: 'config.deploy_failed',
          resourceType: 'configuration',
          resourceId: configuration.id,
          status: 'failed',
          summary: `Deployment aborted before SSH push: ${backupErr.message}`,
          details: {
            device_name: device.name,
            device_ip: device.ip_address,
            stage: 'pre_change_backup',
            error: backupErr.message,
          },
          ipAddress: getClientIp(req),
          requestId: req.requestId,
        });

        return res.status(502).json({
          success: false,
          message: 'Pre-change auto-backup failed; deployment aborted for safety',
          error: backupErr.message,
        });
      }
    }

    const deploymentStart = Date.now();
    try {
      console.log(
        `📡 Deploying configuration to ${device.ip_address} (${configToApply.split('\n').length} lines)`
      );

      const sshResult = await sshService.sendConfigCommands(device, configToApply);
      const deploymentTime = Date.now() - deploymentStart;
      console.log(`✅ Configuration deployed successfully in ${deploymentTime}ms`);

      await ConfigurationHistory.updateById(configuration.id, {
        status: 'deployed',
        deployed_config: configToApply,
        deployed_at: Date.now(),
        deployment_time: deploymentTime,
        pre_change_backup_id: preChangeBackup?.id || null,
        validated_before_deploy: true,
      });
      invalidateConfigCaches(req.workspaceId);

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'config.deploy',
        resourceType: 'configuration',
        resourceId: configuration.id,
        status: 'success',
        summary: `Deployed configuration to ${device.name} (${deploymentTime}ms)`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          deployment_time_ms: deploymentTime,
          pre_change_backup_id: preChangeBackup?.id || null,
          pre_change_backup_reused: preChangeReused,
          session_reused: sshResult.sessionReused || false,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      res.json({
        success: true,
        message: 'Configuration deployed successfully',
        deployment_time: deploymentTime,
        deployment_time_ms: deploymentTime,
        deployment_time_seconds: (deploymentTime / 1000).toFixed(2),
        output: sshResult.output,
        session_reused: sshResult.sessionReused || false,
        pre_change_backup: preChangeBackup
          ? {
              id: preChangeBackup.id,
              backup_name: preChangeBackup.backup_name,
              reused: preChangeReused,
            }
          : null,
      });
    } catch (sshError) {
      const deploymentTime = Date.now() - deploymentStart;
      console.error(`❌ Deployment failed after ${deploymentTime}ms: ${sshError.message}`);

      await ConfigurationHistory.updateById(configuration.id, {
        status: 'failed',
        error_message: sshError.message,
        deployment_time: deploymentTime,
        pre_change_backup_id: preChangeBackup?.id || null,
      });
      invalidateConfigCaches(req.workspaceId);

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'config.deploy_failed',
        resourceType: 'configuration',
        resourceId: configuration.id,
        status: 'failed',
        summary: `Deployment failed on ${device.name}: ${sshError.message}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          deployment_time_ms: deploymentTime,
          pre_change_backup_id: preChangeBackup?.id || null,
          error: sshError.message,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      let errorType = 'deployment_error';
      if (sshError.message.includes('timeout') || sshError.message.includes('unreachable')) {
        errorType = 'connection_timeout';
      } else if (sshError.message.includes('authentication') || sshError.message.includes('login')) {
        errorType = 'authentication_failed';
      }

      res.status(500).json({
        success: false,
        message: getErrorMessage(errorType),
        error: sshError.message,
        errorType,
        deploymentTime,
      });
    }
  } catch (error) {
    console.error('❌ Error applying configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to apply configuration',
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined,
    });
  }
});

// GET /api/configurations/history/:device_id - Get configuration history for device (viewer+)
router.get('/history/:device_id', async (req, res) => {
  try {
    const { device_id } = req.params;
    const { limit = 20, offset = 0 } = req.query;

    if (!isValidUuid(device_id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const device = await Device.findOneByWorkspace(device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    const configurations = await ConfigurationHistory.findByDeviceInWorkspace(
      device_id,
      req.workspaceId,
      { limit, offset }
    );

    const enhancedConfigurations = configurations.map((config) => ({
      ...config,
      id: config.id,
      device_name: device.name,
      device_type: device.type,
    }));

    res.json({
      success: true,
      configurations: enhancedConfigurations,
    });
  } catch (error) {
    console.error('Error fetching configuration history:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch configuration history',
    });
  }
});

// GET /api/configurations/history - Get all workspace configuration history (viewer+)
router.get('/history', async (req, res) => {
  try {
    const { limit = 50, offset = 0, status, approval_status, noCache } = req.query;
    const cacheKey = `configHistory:${req.workspaceId}:${status || 'all'}:${approval_status || 'all'}:${limit}:${offset}`;

    if (noCache !== 'true') {
      const cachedData = await getOrSetCache(
        cacheKey,
        async () =>
          await fetchConfigHistoryData(
            req.workspaceId,
            status,
            approval_status,
            limit,
            offset
          ),
        30
      );

      if (cachedData) {
        return res.json(cachedData);
      }
    }

    const result = await fetchConfigHistoryData(
      req.workspaceId,
      status,
      approval_status,
      limit,
      offset
    );
    res.json(result);
  } catch (error) {
    console.error('Error fetching configuration history:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch configuration history',
    });
  }
});

async function fetchConfigHistoryData(workspaceId, status, approvalStatus, limit, offset) {
  const [{ configurations, total }, workspaceDevices] = await Promise.all([
    ConfigurationHistory.findAllByWorkspace(workspaceId, {
      status,
      approvalStatus,
      limit,
      offset,
    }),
    Device.findAllSimpleByWorkspace(workspaceId),
  ]);

  const deviceMap = new Map(workspaceDevices.map((d) => [d.id, d]));

  const enhancedConfigurations = configurations.map((config) => {
    const device = deviceMap.get(config.device_id);
    return {
      ...config,
      id: config.id,
      device_name: device?.name,
      device_type: device?.type,
      ip_address: device?.ip_address,
    };
  });

  return {
    success: true,
    configurations: enhancedConfigurations,
    total,
    limit: parseInt(limit),
    offset: parseInt(offset),
  };
}

// POST /api/configurations/apply-multi - Apply multiple configurations (operator with approval if enabled; approver/admin)
router.post('/apply-multi', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { configuration_ids } = req.body;

    if (!configuration_ids || !Array.isArray(configuration_ids) || configuration_ids.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'configuration_ids array is required',
      });
    }

    console.log(`📡 Applying configurations to ${configuration_ids.length} devices`);

    const results = [];

    for (const configId of configuration_ids) {
      if (!isValidUuid(configId)) {
        results.push({
          configuration_id: configId,
          success: false,
          error: 'Invalid configuration ID format',
        });
        continue;
      }

      try {
        const configuration = await ConfigurationHistory.findOneByWorkspace(
          configId,
          req.workspaceId,
          { status: 'generated' }
        );

        if (!configuration) {
          results.push({
            configuration_id: configId,
            success: false,
            error: 'Configuration not found or already deployed',
          });
          continue;
        }

        const device = await Device.findOneByWorkspace(configuration.device_id, req.workspaceId);
        if (!device) {
          results.push({
            configuration_id: configId,
            device_name: 'Unknown',
            success: false,
            error: 'Device not found',
          });
          continue;
        }

        if (
          appConfig.auth.requireChangeApproval &&
          req.userRole === 'operator' &&
          configuration.approval_status !== 'approved'
        ) {
          results.push({
            configuration_id: configId,
            device_name: device.name,
            success: false,
            approvalRequired: true,
            error: 'Change approval from an approver or admin is required before deploying.',
          });
          continue;
        }

        const configToApply = configuration.deployment_config || configuration.generated_config;
        const safety = evaluateConfigSafety(configToApply, device);
        if (!safety.allowed) {
          await AuditLog.record({
            userId: req.userId,
            workspaceId: req.workspaceId,
            deviceId: device.id,
            action: 'config.deploy_blocked',
            resourceType: 'configuration',
            resourceId: configuration.id,
            status: 'blocked',
            summary: `Multi-device deployment blocked by safety policy for ${device.name}`,
            details: {
              device_name: device.name,
              device_ip: device.ip_address,
              violations: safety.violations,
            },
            ipAddress: getClientIp(req),
            requestId: req.requestId,
          });
          results.push({
            configuration_id: configId,
            device_name: device.name,
            success: false,
            blockedBySafetyPolicy: true,
            error: `Deployment blocked by safety policy: ${safety.violations
              .map((v) => v.reason)
              .join('; ')}`,
            violations: safety.violations,
          });
          continue;
        }

        const autoBackup = await createPreChangeAutoBackup(
          device,
          req.userId,
          req.workspaceId,
          configuration,
          req
        );
        const sshResult = await sshService.sendConfigCommands(device, configToApply);

        await ConfigurationHistory.updateById(configuration.id, {
          status: 'deployed',
          deployed_config: configToApply,
          deployed_at: Date.now(),
          pre_change_backup_id: autoBackup.backup?.id || null,
          validated_before_deploy: true,
        });

        await AuditLog.record({
          userId: req.userId,
          workspaceId: req.workspaceId,
          deviceId: device.id,
          action: 'config.deploy',
          resourceType: 'configuration',
          resourceId: configuration.id,
          status: 'success',
          summary: `Multi-device deploy succeeded on ${device.name}`,
          details: {
            device_name: device.name,
            device_ip: device.ip_address,
            pre_change_backup_id: autoBackup.backup?.id || null,
            pre_change_backup_reused: autoBackup.reused,
          },
          ipAddress: getClientIp(req),
          requestId: req.requestId,
        });

        results.push({
          configuration_id: configId,
          device_name: device.name,
          success: true,
          output: sshResult.output,
          pre_change_backup: autoBackup.backup
            ? {
                id: autoBackup.backup.id,
                backup_name: autoBackup.backup.backup_name,
                reused: autoBackup.reused,
              }
            : null,
        });
      } catch (error) {
        console.error(`Failed to apply configuration ${configId}:`, error);

        try {
          await ConfigurationHistory.updateByIdAndWorkspace(configId, req.workspaceId, {
            status: 'failed',
            error_message: error.message,
          });
        } catch (updateError) {
          console.error('Failed to update configuration status:', updateError);
        }

        results.push({
          configuration_id: configId,
          success: false,
          error: error.message,
        });
      }
    }

    invalidateConfigCaches(req.workspaceId);

    const successCount = results.filter((r) => r.success).length;
    console.log(
      `✅ Multi-device apply completed: ${successCount}/${configuration_ids.length} successful`
    );

    res.json({
      success: successCount > 0,
      message: `Deployed configurations to ${successCount}/${configuration_ids.length} devices`,
      results,
      summary: {
        total: configuration_ids.length,
        successful: successCount,
        failed: configuration_ids.length - successCount,
      },
    });
  } catch (error) {
    console.error('Multi-device apply error:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error during multi-device application',
      error: error.message,
    });
  }
});

// ========================
// ROLLBACK ROUTES
// ========================

// POST /api/configurations/:id/rollback - Rollback to a previous configuration (operator when approval disabled; approver/admin)
router.post('/:id/rollback', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    if (appConfig.auth.requireChangeApproval && req.userRole === 'operator') {
      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        action: 'config.rollback_blocked',
        resourceType: 'configuration',
        resourceId: id,
        status: 'blocked',
        summary: 'Blocked rollback attempt by operator while change approval is required',
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });
      return res.status(403).json({
        success: false,
        message: 'Approver or admin role is required to perform rollbacks when change approval is enabled.',
        code: 'APPROVAL_REQUIRED',
      });
    }

    console.log(`🔄 Rolling back to configuration ${id}`);

    const targetConfig = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId, {
      status: 'deployed',
    });

    if (!targetConfig) {
      return res.status(404).json({
        success: false,
        message: 'Configuration not found or not in deployed status',
      });
    }

    const device = await Device.findOneByWorkspace(targetConfig.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    const currentConfig = await ConfigurationHistory.findLatestDeployedByDevice(device.id, {
      workspaceId: req.workspaceId,
      excludeId: targetConfig.id,
    });

    if (!currentConfig) {
      return res.status(400).json({
        success: false,
        message: 'No current deployed configuration found to rollback from',
      });
    }

    if (currentConfig.id === targetConfig.id) {
      return res.status(400).json({
        success: false,
        message: 'Cannot rollback to the same configuration',
      });
    }

    const configToApply =
      targetConfig.deployed_config ||
      targetConfig.deployment_config ||
      targetConfig.generated_config;

    if (!configToApply) {
      return res.status(400).json({
        success: false,
        message: 'No configuration content found to rollback',
      });
    }

    console.log(
      `📡 Rolling back ${device.name} from config ${currentConfig.id} to ${targetConfig.id}`
    );

    let sshResult;
    let rollbackMode = 'snippet_reapply';
    let rollbackWarning = null;

    if (currentConfig.rollback_checkpoint) {
      rollbackMode = 'configure_replace';
      sshResult = await sshService.rollbackViaConfigureReplace(
        device,
        currentConfig.rollback_checkpoint
      );
    } else if (currentConfig.pre_change_backup_id) {
      const preBackup = await ConfigurationBackup.findById(currentConfig.pre_change_backup_id, {
        includeConfig: true,
      });
      if (preBackup?.running_config) {
        rollbackMode = 'pre_change_snapshot';
        sshResult = await sshService.restoreBackupSafely(device, preBackup.running_config, {
          tolerateErrors: true,
        });
      }
    }

    if (!sshResult) {
      rollbackMode = 'snippet_reapply';
      rollbackWarning =
        'No pre-change full snapshot was linked; re-applied target snippet only (extra commands from newer change may still remain).';
      sshResult = await sshService.sendConfigCommands(device, configToApply);
    }

    await Promise.all([
      ConfigurationHistory.updateById(currentConfig.id, {
        status: 'rolled_back',
        rolled_back_at: Date.now(),
        rolled_back_by: targetConfig.id,
        rollback_reason: reason || 'User initiated rollback',
      }),
      ConfigurationHistory.updateById(targetConfig.id, {
        restored_from_config: currentConfig.id,
        deployed_at: Date.now(),
      }),
    ]);

    invalidateConfigCaches(req.workspaceId);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device.id,
      action: 'config.rollback',
      resourceType: 'configuration',
      resourceId: targetConfig.id,
      status: rollbackWarning ? 'warning' : 'success',
      summary: `Rolled back ${device.name} via ${rollbackMode}`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        rolled_back_config_id: currentConfig.id,
        restored_config_id: targetConfig.id,
        rollback_mode: rollbackMode,
        rollback_reason: reason || 'User initiated rollback',
        warning: rollbackWarning,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    console.log(`✅ Rollback successful: ${device.name} (${rollbackMode})`);

    res.json({
      success: true,
      message: `Successfully rolled back ${device.name} to previous configuration`,
      data: {
        rolled_back_config_id: currentConfig.id,
        restored_config_id: targetConfig.id,
        device_name: device.name,
        rollback_mode: rollbackMode,
        rollback_reason: reason || 'User initiated rollback',
        warning: rollbackWarning,
        ssh_output: sshResult.output,
      },
    });
  } catch (error) {
    console.error('Rollback error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to rollback configuration',
      error: error.message,
    });
  }
});

// GET /api/configurations/:id/rollback-info - Get rollback information for a configuration (viewer+)
router.get('/:id/rollback-info', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const config = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId);
    if (!config) {
      return res.status(404).json({
        success: false,
        message: 'Configuration not found',
      });
    }

    const rollbackInfo = {
      config_id: config.id,
      status: config.status,
      can_rollback_to: config.status === 'deployed',
      was_rolled_back: config.status === 'rolled_back',
    };

    if (config.status === 'rolled_back') {
      const replacedBy = config.rolled_back_by
        ? await ConfigurationHistory.findById(config.rolled_back_by)
        : null;

      rollbackInfo.rolled_back_at = config.rolled_back_at;
      rollbackInfo.rollback_reason = config.rollback_reason;
      rollbackInfo.replaced_by = replacedBy
        ? {
            id: replacedBy.id,
            prompt: replacedBy.prompt,
            deployed_at: replacedBy.deployed_at,
          }
        : null;
    }

    if (config.restored_from_config) {
      const restoredFromConfig = await ConfigurationHistory.findById(config.restored_from_config);
      rollbackInfo.restored_from_config = restoredFromConfig
        ? {
            id: restoredFromConfig.id,
            prompt: restoredFromConfig.prompt,
            deployed_at: restoredFromConfig.deployed_at,
          }
        : null;
    }

    if (config.restored_from) {
      const restoredBackup = await ConfigurationBackup.findById(config.restored_from, {
        includeConfig: false,
      });
      rollbackInfo.restored_from = restoredBackup
        ? {
            id: restoredBackup.id,
            prompt: restoredBackup.backup_name,
            deployed_at: restoredBackup.createdAt,
          }
        : null;
    }

    res.json({
      success: true,
      data: rollbackInfo,
    });
  } catch (error) {
    console.error('Error getting rollback info:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get rollback information',
      error: error.message,
    });
  }
});

// GET /api/configurations/:id - Get specific configuration (viewer+)
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const configuration = await ConfigurationHistory.findOneByWorkspace(id, req.workspaceId);
    if (!configuration) {
      return res.status(404).json({
        success: false,
        message: 'Configuration not found',
      });
    }

    const device = await Device.findOneByWorkspace(configuration.device_id, req.workspaceId);

    const enhancedConfiguration = {
      ...configuration,
      id: configuration.id,
      device_name: device?.name,
      device_type: device?.type,
      ip_address: device?.ip_address,
    };

    if (req.query.explain === 'true') {
      const explResult = await llmService.generateExplanation(
        configuration.generated_config,
        device?.type || 'router',
        configuration.prompt
      );
      enhancedConfiguration.explanation = explResult.explanation;
    }

    res.json({
      success: true,
      configuration: enhancedConfiguration,
    });
  } catch (error) {
    console.error('Error fetching configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch configuration',
    });
  }
});

// DELETE /api/configurations/:id - Delete configuration (admin only)
router.delete('/:id', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid configuration ID format',
      });
    }

    const configuration = await ConfigurationHistory.deleteByIdAndWorkspace(id, req.workspaceId);
    if (!configuration) {
      return res.status(404).json({
        success: false,
        message: 'Configuration not found',
      });
    }

    invalidateConfigCaches(req.workspaceId);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: configuration.device_id,
      action: 'config.delete',
      resourceType: 'configuration',
      resourceId: id,
      status: 'success',
      summary: 'Deleted configuration history entry',
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: 'Configuration deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting configuration:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete configuration',
    });
  }
});

export default router;
