import crypto from 'crypto';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AuditLog from '../models/AuditLog.js';
import { invalidateCache, CacheKeys } from '../lib/cache.js';
import { getDriverForDevice } from './drivers/DriverFactory.js';

/**
 * Capture and persist a deduplicated Pre-Change Auto-Backup snapshot before config push.
 */
export async function createPreChangeAutoBackup({
  device,
  userId,
  workspaceId = 'default',
  configuration,
  reqMeta = {},
  tags = ['pre-change', 'auto'],
  driver = null,
  sshService = undefined,
}) {
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});
  const { ipAddress = null, requestId = null } = reqMeta;

  const backupResult = await activeDriver.createFullBackup(device, {
    config_type: 'running-config',
  });

  if (!backupResult?.success || !backupResult.runningConfig) {
    throw new Error(
      `Pre-change auto-backup failed: ${backupResult?.runningError || backupResult?.generalError || 'Unable to retrieve running-config'}`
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
        protocol: activeDriver.protocol,
        configuration_id: configuration?.id || null,
        reused: true,
      },
      ipAddress,
      requestId,
    });
    return {
      backup: { ...existingDuplicate, running_config: backupResult.runningConfig },
      reused: true,
    };
  }

  const timestampLabel = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const created = await ConfigurationBackup.create({
    workspaceId,
    userId,
    device_id: device.id,
    backup_name: `Pre-Change: ${device.name} - ${timestampLabel}`,
    description: configuration?.id
      ? `Automatic pre-change snapshot captured before deploying configuration ${configuration.id}`
      : `Automatic pre-change snapshot for ${device.name}`,
    running_config: backupResult.runningConfig,
    startup_config: null,
    backup_type: 'pre_change',
    config_type: 'running-config',
    file_size: Buffer.byteLength(backupResult.runningConfig, 'utf8'),
    config_hash: configHash,
    created_by: 'system',
    is_restore_point: true,
    tags,
  });

  invalidateCache(CacheKeys.backups(workspaceId));

  await AuditLog.record({
    userId,
    workspaceId,
    deviceId: device.id,
    action: 'backup.pre_change_auto',
    resourceType: 'backup',
    resourceId: created.id,
    status: 'success',
    summary: `Captured pre-change auto-backup "${created.backup_name}" for ${device.name}`,
    details: {
      device_name: device.name,
      device_ip: device.ip_address,
      protocol: activeDriver.protocol,
      configuration_id: configuration?.id || null,
      file_size: created.file_size,
      reused: false,
    },
    ipAddress,
    requestId,
  });

  return { backup: created, reused: false };
}

/**
 * Test device connectivity and configuration backup retrieval through the device's protocol driver.
 */
export async function testDeviceBackup({ device, driver = null, sshService = undefined }) {
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});
  const connectionTest = await activeDriver.testConnection(device);

  if (!connectionTest?.success) {
    return {
      success: false,
      connection: connectionTest,
      message: connectionTest?.message || 'Connection test failed',
    };
  }

  const configResult = await activeDriver.createFullBackup(device, { config_type: 'both' });

  return {
    success: true,
    protocol: activeDriver.protocol,
    connection: connectionTest,
    running:
      configResult?.success && configResult.runningConfig
        ? {
            success: true,
            config: configResult.runningConfig,
            size: configResult.runningConfigSize || configResult.runningConfig.length,
          }
        : {
            success: false,
            error: configResult?.message || 'No running config',
            config: '',
            size: 0,
          },
    startup:
      configResult?.success && configResult.startupConfig
        ? {
            success: true,
            config: configResult.startupConfig,
            size: configResult.startupConfigSize || configResult.startupConfig.length,
          }
        : {
            success: false,
            error: configResult?.message || 'No startup config',
            config: null,
            size: 0,
          },
  };
}

/**
 * Create a manual or custom configuration backup via the device's protocol driver.
 */
export async function createDeviceBackup({
  device,
  userId,
  workspaceId = 'default',
  backupName,
  description = '',
  backupType = 'manual',
  configType = 'running-config',
  createdBy = 'system',
  tags = [],
  reqMeta = {},
  driver = null,
  sshService = undefined,
}) {
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});
  const { ipAddress = null, requestId = null } = reqMeta;

  const backupResult = await activeDriver.createFullBackup(device, { config_type: configType });
  if (!backupResult?.success || (!backupResult.runningConfig && !backupResult.startupConfig)) {
    throw new Error(
      backupResult?.runningError ||
        backupResult?.generalError ||
        'Failed to retrieve configuration from device'
    );
  }

  const runningConfig = configType !== 'startup-config' ? backupResult.runningConfig || null : null;
  const startupConfig =
    configType === 'both' || configType === 'startup-config'
      ? backupResult.startupConfig || null
      : null;

  const hashSource = runningConfig || startupConfig || '';
  const configHash = crypto.createHash('sha256').update(hashSource).digest('hex');

  const fileSize =
    (runningConfig ? Buffer.byteLength(runningConfig, 'utf8') : 0) +
    (startupConfig ? Buffer.byteLength(startupConfig, 'utf8') : 0);

  const backup = await ConfigurationBackup.create({
    workspaceId,
    userId,
    device_id: device.id,
    backup_name: backupName,
    description,
    running_config: runningConfig,
    startup_config: startupConfig,
    backup_type: backupType,
    config_type: configType,
    file_size: fileSize,
    config_hash: configHash,
    created_by: createdBy,
    tags,
  });

  invalidateCache(CacheKeys.backups(workspaceId));

  await AuditLog.record({
    userId,
    workspaceId,
    deviceId: device.id,
    action: 'backup.create',
    resourceType: 'backup',
    resourceId: backup.id,
    status: 'success',
    summary: `Created backup "${backup.backup_name}" for ${device.name}`,
    details: {
      device_name: device.name,
      device_ip: device.ip_address,
      protocol: activeDriver.protocol,
      backup_name: backup.backup_name,
      config_type: backup.config_type,
      file_size: backup.file_size,
    },
    ipAddress,
    requestId,
  });

  return backup;
}

/**
 * Restore a configuration backup back to the target device via its protocol driver,
 * optionally creating a pre-restore checkpoint and updating configuration history + audit logs.
 */
export async function restoreDeviceBackup({
  backup,
  device,
  restoreType = 'running',
  createCheckpoint = true,
  userId,
  workspaceId = 'default',
  reqMeta = {},
  driver = null,
  sshService = undefined,
}) {
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});
  const { ipAddress = null, requestId = null } = reqMeta;

  let configToRestore = null;
  let configSource = 'running';

  if (restoreType === 'startup') {
    if (!backup.startup_config) {
      const err = new Error('Startup configuration not available in this backup');
      err.status = 400;
      throw err;
    }
    configToRestore = backup.startup_config;
    configSource = 'startup';
  } else if (restoreType === 'running') {
    if (!backup.running_config) {
      const err = new Error('Running configuration not available in this backup');
      err.status = 400;
      throw err;
    }
    configToRestore = backup.running_config;
    configSource = 'running';
  } else if (restoreType === 'both') {
    if (backup.running_config) {
      configToRestore = backup.running_config;
      configSource = 'running';
    } else if (backup.startup_config) {
      configToRestore = backup.startup_config;
      configSource = 'startup';
    } else {
      const err = new Error('No configuration available in this backup');
      err.status = 400;
      throw err;
    }
  }

  let checkpointId = null;
  if (createCheckpoint) {
    try {
      const cp = await createPreChangeAutoBackup({
        device,
        userId,
        workspaceId,
        reqMeta,
        tags: ['pre-restore', 'checkpoint'],
        driver: activeDriver,
      });
      checkpointId = cp.backup?.id || null;
    } catch (cpErr) {
      console.warn(`⚠️ Pre-restore checkpoint skipped for ${device.name}: ${cpErr.message}`);
    }
  }

  const restoreResult = await activeDriver.rollback(
    device,
    {
      method: 'pre_change_snapshot',
      runningConfig: configToRestore,
    },
    { tolerateErrors: true }
  );

  if (!restoreResult?.success) {
    throw new Error(
      restoreResult?.error || restoreResult?.message || 'Failed to restore configuration'
    );
  }

  const lastDeployedConfig = await ConfigurationHistory.findLatestDeployedByDevice(device.id, {
    workspaceId,
  });

  const configHistory = await ConfigurationHistory.create({
    device_id: device.id,
    userId,
    workspaceId,
    prompt: `Configuration restored from backup: ${backup.backup_name}`,
    generated_config: configToRestore,
    deployed_config: restoreResult.output || configToRestore,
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

  invalidateCache(CacheKeys.backups(workspaceId));
  invalidateCache(CacheKeys.configurations(workspaceId));
  invalidateCache(`configHistory:${workspaceId}`);

  await AuditLog.record({
    userId,
    workspaceId,
    deviceId: device.id,
    action: 'backup.restore',
    resourceType: 'backup',
    resourceId: backup.id,
    status: restoreResult.hasWarnings ? 'warning' : 'success',
    summary: `Restored backup "${backup.backup_name}" to ${device.name}`,
    details: {
      device_name: device.name,
      device_ip: device.ip_address,
      protocol: activeDriver.protocol,
      backup_name: backup.backup_name,
      restore_type: restoreType,
      restore_method: restoreResult.method,
      has_warnings: restoreResult.hasWarnings || false,
    },
    ipAddress,
    requestId,
  });

  return {
    configSource,
    configToRestore,
    checkpointId,
    restoreResult,
    lastDeployedConfig,
    configHistory,
  };
}

export default {
  createPreChangeAutoBackup,
  testDeviceBackup,
  createDeviceBackup,
  restoreDeviceBackup,
};
