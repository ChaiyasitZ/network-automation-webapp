import express from 'express';
import Joi from 'joi';
import crypto from 'crypto';
import Device from '../models/Device.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AuditLog from '../models/AuditLog.js';
import sshService from '../services/sshService.js';
import { authenticateToken, requireRole } from '../middleware/auth.js';
import { getOrSetCache, invalidateCache, CacheKeys } from '../lib/cache.js';
import { isValidUuid } from '../lib/supabase.js';
import { getClientIp } from '../utils/logger.js';

const router = express.Router();

// Apply authentication middleware to all routes
router.use(authenticateToken);

// Validation schemas
const createBackupSchema = Joi.object({
  device_id: Joi.string().required(),
  backup_name: Joi.string().required().min(1).max(255),
  description: Joi.string().max(1000).allow(''),
  backup_type: Joi.string().valid('manual').default('manual'),
  config_type: Joi.string().valid('running-config', 'startup-config', 'both').default('running-config'),
  created_by: Joi.string().max(255).allow('').default('system'),
  tags: Joi.array().items(Joi.string()).optional(),
});

// Helper function to fetch workspace backups data
async function fetchBackupsData(
  workspaceId,
  device_id,
  backup_type,
  limit,
  offset,
  sort_by,
  sort_order
) {
  const workspaceDevices = await Device.findAllSimpleByWorkspace(workspaceId);
  const deviceMap = new Map(workspaceDevices.map((d) => [d.id, d]));
  const deviceIds = workspaceDevices.map((d) => d.id);

  if (device_id && !deviceMap.has(device_id)) {
    return {
      success: true,
      backups: [],
      pagination: { total: 0, limit: parseInt(limit), offset: parseInt(offset) },
    };
  }

  const { backups, total } = await ConfigurationBackup.findByDeviceIds(deviceIds, {
    deviceId: device_id,
    backupType: backup_type,
    limit,
    offset,
    sortBy: sort_by,
    sortOrder: sort_order,
  });

  const enhancedBackups = backups.map((b) => {
    const dev = deviceMap.get(b.device_id);
    return {
      ...b,
      id: b.id,
      device_name: dev?.name,
      device_type: dev?.type,
      ip_address: dev?.ip_address,
    };
  });

  return {
    success: true,
    backups: enhancedBackups,
    pagination: {
      total,
      limit: parseInt(limit),
      offset: parseInt(offset),
      hasMore: parseInt(offset) + parseInt(limit) < total,
    },
  };
}

// GET /api/backups - Get all workspace backups with filters (viewer+)
router.get('/', async (req, res) => {
  try {
    const {
      device_id,
      backup_type,
      limit = 50,
      offset = 0,
      sort_by = 'created_at',
      sort_order = 'desc',
      noCache,
    } = req.query;

    const cacheKey = `backups:${req.workspaceId}:${device_id || 'all'}:${backup_type || 'all'}:${limit}:${offset}:${sort_by}:${sort_order}`;

    if (noCache !== 'true') {
      const cachedData = await getOrSetCache(
        cacheKey,
        async () =>
          await fetchBackupsData(
            req.workspaceId,
            device_id,
            backup_type,
            limit,
            offset,
            sort_by,
            sort_order
          ),
        30
      );

      if (cachedData) {
        return res.json(cachedData);
      }
    }

    const result = await fetchBackupsData(
      req.workspaceId,
      device_id,
      backup_type,
      limit,
      offset,
      sort_by,
      sort_order
    );
    res.json(result);
  } catch (error) {
    console.error('Error fetching backups:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch backups',
    });
  }
});

// GET /api/backups/device/:device_id - Get backups for specific device (viewer+)
router.get('/device/:device_id', async (req, res) => {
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

    const backups = await ConfigurationBackup.findByDevice(device_id, {
      limit,
      offset,
      includeConfig: false,
    });

    const enhancedBackups = backups.map((backup) => ({
      ...backup,
      id: backup.id,
      device_name: device.name,
      device_type: device.type,
    }));

    res.json({
      success: true,
      backups: enhancedBackups,
    });
  } catch (error) {
    console.error('Error fetching device backups:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch device backups',
    });
  }
});

// GET /api/backups/test/:device_id - Test backup configuration retrieval via SSH (operator+)
router.get('/test/:device_id', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { device_id } = req.params;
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

    console.log(`🧪 Testing backup for ${device.name}`);

    try {
      const connectionTest = await sshService.testConnection(device);

      if (!connectionTest.success) {
        return res.json({
          success: false,
          message: 'Connection test failed',
          error: connectionTest.message,
          device_name: device.name,
          device_ip: device.ip_address,
        });
      }

      const configResult = await sshService.createFullBackup(device, { config_type: 'both' });

      const runningConfigResult =
        configResult.success && configResult.runningConfig
          ? {
              success: true,
              config: configResult.runningConfig,
              size: configResult.runningConfigSize || configResult.runningConfig.length,
            }
          : { success: false, error: configResult.message || 'No running config', config: '', size: 0 };

      const startupConfigResult =
        configResult.success && configResult.startupConfig
          ? {
              success: true,
              config: configResult.startupConfig,
              size: configResult.startupConfigSize || configResult.startupConfig.length,
            }
          : {
              success: false,
              error: configResult.message || 'No startup config',
              config: null,
              size: 0,
            };

      res.json({
        success: true,
        message: 'Backup test completed successfully',
        test_results: {
          connection: {
            success: true,
            message: connectionTest.message,
            device_type: connectionTest.deviceType,
            requires_enable: connectionTest.requiresEnable || false,
          },
          running_config: {
            success: runningConfigResult.success,
            size: runningConfigResult.size,
            length: runningConfigResult.config.length,
            preview: runningConfigResult.config
              ? runningConfigResult.config.substring(0, 300) + '...'
              : 'Not available',
            has_version: runningConfigResult.config.includes('version'),
            has_hostname: runningConfigResult.config.includes('hostname'),
            has_interfaces: runningConfigResult.config.includes('interface'),
            line_count: runningConfigResult.config
              ? runningConfigResult.config.split('\n').length
              : 0,
          },
          startup_config: {
            success: startupConfigResult.success,
            size: startupConfigResult.size || 0,
            length: startupConfigResult.config ? startupConfigResult.config.length : 0,
            preview: startupConfigResult.config
              ? startupConfigResult.config.substring(0, 300) + '...'
              : 'Not available',
            error: startupConfigResult.error || null,
          },
        },
        device_info: {
          name: device.name,
          type: device.type,
          ip_address: device.ip_address,
          model: device.model,
        },
        summary: {
          total_config_size: runningConfigResult.size + (startupConfigResult?.size || 0),
          running_config_lines: runningConfigResult.config.split('\n').length,
          startup_available: startupConfigResult?.success || false,
        },
      });
    } catch (backupError) {
      console.error('Backup test error:', backupError.message);
      res.status(500).json({
        success: false,
        message: 'Backup test failed',
        error: backupError.message,
        device_name: device.name,
        device_ip: device.ip_address,
      });
    }
  } catch (error) {
    console.error('Error running backup test:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to run backup test',
    });
  }
});

// GET /api/backups/:id/preview - Preview backup configuration content (viewer+)
router.get('/:id/preview', async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid backup ID format',
      });
    }

    const backup = await ConfigurationBackup.findById(id, { includeConfig: true });
    if (!backup) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    const device = await Device.findOneByWorkspace(backup.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    res.json({
      success: true,
      backup: {
        id: backup.id,
        backup_name: backup.backup_name,
        device_name: device.name,
        device_type: device.type,
        backup_type: backup.backup_type,
        file_size: backup.file_size,
        created_at: backup.createdAt,
        created_by: backup.created_by,
        description: backup.description,
        is_restore_point: backup.is_restore_point,
      },
      content: {
        running_config: backup.running_config || 'No running configuration available',
        startup_config: backup.startup_config || 'No startup configuration available',
        has_running_config: !!backup.running_config,
        has_startup_config: !!backup.startup_config,
      },
      preview: {
        running_config_lines: backup.running_config ? backup.running_config.split('\n').length : 0,
        startup_config_lines: backup.startup_config ? backup.startup_config.split('\n').length : 0,
        running_config_preview: backup.running_config
          ? backup.running_config.substring(0, 500) +
            (backup.running_config.length > 500 ? '...' : '')
          : '',
        startup_config_preview: backup.startup_config
          ? backup.startup_config.substring(0, 500) +
            (backup.startup_config.length > 500 ? '...' : '')
          : '',
      },
    });
  } catch (error) {
    console.error('Error previewing backup:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error.message,
    });
  }
});

// GET /api/backups/:id - Get specific backup (viewer+)
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid backup ID format',
      });
    }

    const { include_config = 'false' } = req.query;
    const backup = await ConfigurationBackup.findById(id, {
      includeConfig: include_config === 'true',
    });

    if (!backup) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    const device = await Device.findOneByWorkspace(backup.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    res.json({
      success: true,
      backup: {
        ...backup,
        id: backup.id,
        device_name: device.name,
        device_type: device.type,
        ip_address: device.ip_address,
      },
    });
  } catch (error) {
    console.error('Error fetching backup:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch backup',
    });
  }
});

// POST /api/backups - Create new manual backup (operator+)
router.post('/', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { error, value } = createBackupSchema.validate(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    const { device_id, backup_name, description, backup_type, config_type, created_by, tags } =
      value;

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

    console.log(`💾 Creating backup for ${device.name} (${device.ip_address})`);

    try {
      const backupResult = await sshService.createFullBackup(device, { config_type });

      if (!backupResult.success) {
        throw new Error(
          `Backup creation failed: ${backupResult.runningError || backupResult.startupError || 'Unknown error'}`
        );
      }

      const configForHash = backupResult.runningConfig || backupResult.startupConfig || '';
      const configHash = crypto.createHash('sha256').update(configForHash).digest('hex');

      const duplicateBackup = await ConfigurationBackup.findDuplicateHash(device_id, configHash);
      if (duplicateBackup) {
        return res.status(409).json({
          success: false,
          message: `Duplicate backup detected. Same configuration already exists in backup: ${duplicateBackup.backup_name}`,
          duplicate_backup_id: duplicateBackup.id,
        });
      }

      const backup = await ConfigurationBackup.create({
        device_id,
        backup_name,
        description,
        running_config: backupResult.runningConfig,
        startup_config: backupResult.startupConfig,
        backup_type,
        config_type,
        file_size: (backupResult.runningConfigSize || 0) + (backupResult.startupConfigSize || 0),
        config_hash: configHash,
        created_by: created_by || req.user?.email || 'system',
        tags: tags || [],
        userId: req.userId,
        workspaceId: req.workspaceId,
      });

      invalidateCache(CacheKeys.backups(req.workspaceId));

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'backup.create',
        resourceType: 'backup',
        resourceId: backup.id,
        status: 'success',
        summary: `Created backup "${backup.backup_name}" for ${device.name}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          backup_name: backup.backup_name,
          config_type,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      const { running_config: _rc, startup_config: _sc, ...backupResponse } = backup;

      res.status(201).json({
        success: true,
        message: 'Backup created successfully',
        backup: {
          ...backupResponse,
          id: backup.id,
          device_name: device.name,
          device_type: device.type,
          device_ip: device.ip_address,
          config_summary: {
            running_config_size: backupResult.runningConfigSize,
            startup_config_size: backupResult.startupConfigSize,
            has_startup_config: !!backupResult.startupConfig,
          },
        },
      });
    } catch (backupError) {
      if (backupError.code === '23505') {
        return res.status(409).json({
          success: false,
          message: `Backup with name "${backup_name}" already exists for this device`,
        });
      }

      console.error('SSH backup error:', backupError.message);

      let userMessage = 'Failed to create backup';
      let statusCode = 500;

      if (backupError.message.includes('timeout')) {
        userMessage = `Backup timeout - device ${device.ip_address} is not responding. Please check device connectivity.`;
        statusCode = 504;
      } else if (backupError.message.includes('Authentication failed') || backupError.message.includes('auth')) {
        userMessage = `Authentication failed for device ${device.name}. Please check username and password.`;
        statusCode = 401;
      } else if (backupError.message.includes('Connection refused') || backupError.message.includes('ECONNREFUSED')) {
        userMessage = `Cannot connect to device ${device.name} at ${device.ip_address}. Device may be offline or SSH is disabled.`;
        statusCode = 503;
      } else if (backupError.message.includes('Host unreachable') || backupError.message.includes('EHOSTUNREACH')) {
        userMessage = `Device ${device.name} at ${device.ip_address} is unreachable. Please check network connectivity.`;
        statusCode = 503;
      } else if (
        backupError.message.includes('No password set') ||
        backupError.message.includes('Device configuration prevents enable')
      ) {
        userMessage = `Device ${device.name} has no enable password configured. Attempting backup with limited user mode access.`;
        statusCode = 422;
      }

      res.status(statusCode).json({
        success: false,
        message: userMessage,
        error: backupError.message,
        device: {
          name: device.name,
          ip_address: device.ip_address,
          type: device.type,
        },
        troubleshooting: [
          'Check device connectivity and SSH access',
          'Verify device credentials are correct',
          'Ensure device is not overloaded or unresponsive',
          'Try using the "Test Backup Connection" button first',
        ],
      });
    }
  } catch (error) {
    console.error('Error creating backup:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create backup',
    });
  }
});

// POST /api/backups/:id/restore - Restore from backup (admin only)
router.post('/:id/restore', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { restore_type = 'running', create_checkpoint = true } = req.body;

    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid backup ID format',
      });
    }

    if (!['running', 'startup', 'both'].includes(restore_type)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid restore_type. Must be: running, startup, or both',
        valid_options: ['running', 'startup', 'both'],
      });
    }

    const backup = await ConfigurationBackup.findById(id, { includeConfig: true });
    if (!backup) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    const device = await Device.findOneByWorkspace(backup.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    try {
      let checkpointId = null;
      if (create_checkpoint) {
        try {
          const checkpointResult = await sshService.createFullBackup(device, {
            config_type: 'running-config',
          });
          if (checkpointResult.success) {
            const checkpointHash = crypto
              .createHash('sha256')
              .update(checkpointResult.runningConfig || '')
              .digest('hex');

            const checkpoint = await ConfigurationBackup.create({
              device_id: device.id,
              backup_name: `Pre-restore checkpoint - ${new Date().toISOString()}`,
              description: `Automatic checkpoint before restoring backup: ${backup.backup_name}`,
              running_config: checkpointResult.runningConfig,
              startup_config: checkpointResult.startupConfig,
              backup_type: 'manual',
              file_size:
                (checkpointResult.runningConfigSize || 0) +
                (checkpointResult.startupConfigSize || 0),
              config_hash: checkpointHash,
              created_by: 'system',
              is_restore_point: true,
              userId: req.userId,
              workspaceId: req.workspaceId,
            });
            checkpointId = checkpoint.id;
          }
        } catch {
          // Non-fatal: continue with restore even if checkpoint fails
        }
      }

      let configToRestore = '';
      let configSource = '';

      if (restore_type === 'startup') {
        if (!backup.startup_config) {
          return res.status(400).json({
            success: false,
            message: 'Startup configuration not available in this backup',
          });
        }
        configToRestore = backup.startup_config;
        configSource = 'startup';
      } else if (restore_type === 'running') {
        if (!backup.running_config) {
          return res.status(400).json({
            success: false,
            message: 'Running configuration not available in this backup',
          });
        }
        configToRestore = backup.running_config;
        configSource = 'running';
      } else if (restore_type === 'both') {
        if (backup.running_config) {
          configToRestore = backup.running_config;
          configSource = 'running';
        } else if (backup.startup_config) {
          configToRestore = backup.startup_config;
          configSource = 'startup';
        } else {
          return res.status(400).json({
            success: false,
            message: 'No configuration available in this backup',
          });
        }
      }

      const restoreResult = await sshService.restoreBackupSafely(device, configToRestore, {
        tolerateErrors: true,
      });
      if (!restoreResult.success) {
        throw new Error(
          restoreResult.error || restoreResult.message || 'Failed to restore configuration'
        );
      }

      const lastDeployedConfig = await ConfigurationHistory.findLatestDeployedByDevice(device.id, {
        workspaceId: req.workspaceId,
      });

      const configHistory = await ConfigurationHistory.create({
        device_id: device.id,
        userId: req.userId,
        workspaceId: req.workspaceId,
        prompt: `Configuration restored from backup: ${backup.backup_name}`,
        generated_config: configToRestore,
        deployed_config: restoreResult.output,
        status: 'deployed',
        ai_model: 'backup_restore',
        execution_time: 0,
        deployed_at: Date.now(),
        restored_from: backup.id,
        restored_from_config: lastDeployedConfig?.id || null,
      });

      if (lastDeployedConfig) {
        await ConfigurationHistory.updateById(lastDeployedConfig.id, {
          status: 'rolled_back',
          rolled_back_at: Date.now(),
          rolled_back_by: configHistory.id,
          rollback_reason: `Rolled back by restoring backup: ${backup.backup_name}`,
        });
      }

      invalidateCache(CacheKeys.backups(req.workspaceId));
      invalidateCache(CacheKeys.configurations(req.workspaceId));
      invalidateCache(`configHistory:${req.workspaceId}`);

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'backup.restore',
        resourceType: 'backup',
        resourceId: backup.id,
        status: restoreResult.hasWarnings ? 'warning' : 'success',
        summary: `Restored backup "${backup.backup_name}" to ${device.name}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          backup_name: backup.backup_name,
          restore_type,
          restore_method: restoreResult.method,
          has_warnings: restoreResult.hasWarnings || false,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      console.log(`✅ Configuration restored from backup: ${backup.backup_name}`);

      res.json({
        success: true,
        message: `Configuration restored successfully from ${configSource} backup`,
        restore_details: {
          backup_name: backup.backup_name,
          restore_type,
          config_source: configSource,
          restore_method: restoreResult.method,
          has_warnings: restoreResult.hasWarnings || false,
          warning_message: restoreResult.warningMessage || null,
          config_size: configToRestore.length,
          checkpoint_created: !!checkpointId,
          checkpoint_id: checkpointId,
          device_name: device.name,
          device_ip: device.ip_address,
          restored_at: new Date().toISOString(),
          session_reused: restoreResult.sessionReused || false,
          command_count: restoreResult.commandCount || 0,
          rolled_back_config_id: lastDeployedConfig?.id || null,
          new_config_id: configHistory.id,
        },
        output: restoreResult.output,
      });
    } catch (restoreError) {
      console.error('Configuration restore error:', restoreError.message);

      let userMessage = 'Failed to restore configuration';
      let statusCode = 500;

      if (restoreError.message.includes('No active SSH session')) {
        userMessage = `No SSH session connected to ${device.name}. Please connect SSH session first from Device Management.`;
        statusCode = 400;
      } else if (restoreError.message.includes('timeout')) {
        userMessage = `Restore timeout - device ${device.ip_address} is not responding during configuration restore.`;
        statusCode = 504;
      } else if (restoreError.message.includes('Authentication failed')) {
        userMessage = `Authentication failed during restore to device ${device.name}. Please check credentials.`;
        statusCode = 401;
      } else if (restoreError.message.includes('Connection refused')) {
        userMessage = `Cannot connect to device ${device.name} for restore. Device may be offline.`;
        statusCode = 503;
      }

      res.status(statusCode).json({
        success: false,
        message: userMessage,
        error: restoreError.message,
        device: {
          name: device.name,
          ip_address: device.ip_address,
          type: device.type,
        },
        troubleshooting: [
          'Ensure SSH session is connected to the device',
          'Check device connectivity and SSH access',
          'Verify device is not in configuration mode',
          'Try connecting SSH session from Device Management first',
        ],
      });
    }
  } catch (error) {
    console.error('Error restoring backup:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to restore backup',
    });
  }
});

// DELETE /api/backups/:id - Delete backup (admin only)
router.delete('/:id', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid backup ID format',
      });
    }

    const backup = await ConfigurationBackup.findById(id, { includeConfig: false });
    if (!backup) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    const device = await Device.findOneByWorkspace(backup.device_id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Backup not found',
      });
    }

    await ConfigurationBackup.deleteById(id);
    invalidateCache(CacheKeys.backups(req.workspaceId));

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: backup.device_id,
      action: 'backup.delete',
      resourceType: 'backup',
      resourceId: id,
      status: 'success',
      summary: `Deleted backup "${backup.backup_name}"`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        backup_name: backup.backup_name,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: 'Backup deleted successfully',
      deleted_backup: backup.backup_name,
    });
  } catch (error) {
    console.error('Error deleting backup:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete backup',
    });
  }
});

// POST /api/backups/:id/set-restore-point - Mark backup as restore point (operator+)
router.post(
  '/:id/set-restore-point',
  requireRole('operator', 'approver', 'admin'),
  async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid backup ID format',
        });
      }

      const existingBackup = await ConfigurationBackup.findById(id, { includeConfig: false });
      if (!existingBackup) {
        return res.status(404).json({
          success: false,
          message: 'Backup not found',
        });
      }

      const device = await Device.findOneByWorkspace(existingBackup.device_id, req.workspaceId);
      if (!device) {
        return res.status(404).json({
          success: false,
          message: 'Backup not found',
        });
      }

      const backup = await ConfigurationBackup.updateById(id, { is_restore_point: true });
      if (!backup) {
        return res.status(404).json({
          success: false,
          message: 'Backup not found',
        });
      }

      invalidateCache(CacheKeys.backups(req.workspaceId));

      res.json({
        success: true,
        message: 'Backup marked as restore point',
        backup_name: backup.backup_name,
      });
    } catch (error) {
      console.error('Error setting restore point:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to set restore point',
      });
    }
  }
);

// POST /api/backups/custom - Create backup with custom name and description (operator+)
router.post('/custom', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const {
      device_id,
      backup_name,
      description,
      backup_type = 'running-config',
    } = req.body;

    if (!device_id || !backup_name) {
      return res.status(400).json({
        success: false,
        message: 'Device ID and backup name are required',
      });
    }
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

    console.log(`💾 Creating custom backup "${backup_name}" for ${device.name}...`);

    const backupResult = await sshService.createFullBackup(device, { config_type: 'both' });
    if (!backupResult.success) {
      throw new Error('Failed to create backup');
    }

    const configHash = crypto
      .createHash('sha256')
      .update(backupResult.runningConfig || '')
      .digest('hex');

    const backup = await ConfigurationBackup.create({
      device_id: device.id,
      backup_name,
      description: description || '',
      running_config: backupResult.runningConfig,
      startup_config: backup_type === 'both' ? backupResult.startupConfig : null,
      backup_type: 'manual',
      config_type: backup_type,
      file_size:
        (backupResult.runningConfigSize || 0) +
        (backup_type === 'both' ? backupResult.startupConfigSize || 0 : 0),
      config_hash: configHash,
      created_by: req.user?.email || 'user',
      tags: ['post-deploy', 'custom'],
      userId: req.userId,
      workspaceId: req.workspaceId,
    });

    invalidateCache(CacheKeys.backups(req.workspaceId));

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device.id,
      action: 'backup.create',
      resourceType: 'backup',
      resourceId: backup.id,
      status: 'success',
      summary: `Created custom backup "${backup.backup_name}" for ${device.name}`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        backup_name: backup.backup_name,
        config_type: backup.config_type,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.status(201).json({
      success: true,
      message: 'Custom backup created successfully',
      backup: {
        id: backup.id,
        backup_name: backup.backup_name,
        description: backup.description,
        device_name: device.name,
        device_type: device.type,
        file_size: backup.file_size,
        backup_type: backup.backup_type,
        config_type: backup.config_type,
        created_at: backup.createdAt,
      },
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'A backup with that name already exists for this device',
      });
    }
    console.error('Error creating custom backup:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create custom backup',
      error: error.message,
    });
  }
});

export default router;
