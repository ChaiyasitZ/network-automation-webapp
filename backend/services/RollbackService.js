import ConfigurationHistory from '../models/ConfigurationHistory.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import AuditLog from '../models/AuditLog.js';
import { invalidateCache, CacheKeys } from '../lib/cache.js';
import { getDriverForDevice } from './drivers/DriverFactory.js';

function invalidateConfigCaches(workspaceId) {
  invalidateCache(CacheKeys.configurations(workspaceId));
  invalidateCache(`configHistory:${workspaceId}`);
}

/**
 * Execute automated 3-tier rollback after a mid-push CLI error or post-check regression.
 *
 * Tier 1: Cisco IOS/IOS-XE `configure revert now` (when revert timer is pending)
 * Tier 2: Cisco NX-OS `rollback running-config checkpoint <name>`
 * Tier 3: Pre-change snapshot restore (SSH cleaned backup restore or RESTCONF YANG PUT)
 */
export async function executeAutoRollback({
  device,
  reason,
  revertPending = false,
  nxosCheckpoint = null,
  preChangeBackup = null,
  driver = null,
  sshService = undefined,
}) {
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});

  try {
    if (revertPending && device.type !== 'nexus' && activeDriver.protocol === 'ssh') {
      await activeDriver.triggerImmediateRevert(device);
      return {
        triggered: true,
        success: true,
        method: 'configure_revert_now',
        reason,
      };
    }

    if (nxosCheckpoint && device.type === 'nexus' && activeDriver.protocol === 'ssh') {
      await activeDriver.rollback(device, {
        method: 'nxos_checkpoint',
        checkpointPath: nxosCheckpoint,
      });
      return {
        triggered: true,
        success: true,
        method: 'nxos_checkpoint',
        checkpoint: nxosCheckpoint,
        reason,
      };
    }

    if (preChangeBackup?.running_config) {
      await activeDriver.rollback(
        device,
        {
          method: 'pre_change_snapshot',
          runningConfig: preChangeBackup.running_config,
        },
        { tolerateErrors: true }
      );
      return {
        triggered: true,
        success: true,
        method:
          activeDriver.protocol === 'restconf' ? 'restconf_yang_replace' : 'pre_change_snapshot',
        backup_id: preChangeBackup.id || null,
        reason,
      };
    }

    return {
      triggered: false,
      success: false,
      method: 'none',
      reason: 'No revert timer, checkpoint, or pre-change backup available',
    };
  } catch (rbErr) {
    return {
      triggered: true,
      success: false,
      method: 'failed',
      error: rbErr.message,
      reason,
    };
  }
}

/**
 * Execute manual user-initiated rollback of a previously deployed configuration.
 * Prefers atomic checkpoint / pre-change backup when linked, otherwise re-applies target config.
 */
export async function executeManualRollback({
  targetConfig,
  device,
  userId,
  workspaceId = 'default',
  reason = 'Manual rollback initiated by user',
  reqMeta = {},
  driver = null,
  sshService = undefined,
}) {
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});
  const { ipAddress = null, requestId = null } = reqMeta;
  const rollbackStart = Date.now();

  let rollbackMethod = 'config_reapply';
  let appliedPayload = targetConfig.deployed_config || targetConfig.generated_config;
  let driverResult;

  // Prefer linked NX-OS / IOS checkpoint if present
  if (targetConfig.rollback_checkpoint && activeDriver.protocol === 'ssh') {
    rollbackMethod = device.type === 'nexus' ? 'nxos_checkpoint' : 'configure_replace';
    driverResult = await activeDriver.rollback(device, {
      method: rollbackMethod,
      checkpointPath: targetConfig.rollback_checkpoint,
    });
  } else if (targetConfig.pre_change_backup_id) {
    const preBackup = await ConfigurationBackup.findById(targetConfig.pre_change_backup_id, {
      includeConfig: true,
    });
    if (preBackup?.running_config) {
      rollbackMethod =
        activeDriver.protocol === 'restconf' ? 'restconf_yang_replace' : 'pre_change_snapshot';
      appliedPayload = preBackup.running_config;
      driverResult = await activeDriver.rollback(
        device,
        {
          method: 'pre_change_snapshot',
          runningConfig: preBackup.running_config,
        },
        { tolerateErrors: true }
      );
    }
  }

  if (!driverResult) {
    driverResult = await activeDriver.applyConfig(device, appliedPayload);
  }

  const deploymentTime = Date.now() - rollbackStart;
  const now = Date.now();

  const rollbackRecord = await ConfigurationHistory.create({
    device_id: device.id,
    userId,
    workspaceId,
    prompt: `Rollback of configuration ${targetConfig.id}: ${reason}`,
    generated_config: appliedPayload,
    deployment_config: appliedPayload,
    deployed_config: appliedPayload,
    ai_model: 'manual_rollback',
    status: 'deployed',
    approval_status: 'not_required',
    deployed_at: now,
    deployment_time: deploymentTime,
    rollback_reason: reason,
    restored_from_config: targetConfig.id,
    created_at: now,
  });

  await ConfigurationHistory.updateById(targetConfig.id, {
    status: 'rolled_back',
    rolled_back_at: now,
    rolled_back_by: rollbackRecord.id,
    rollback_reason: reason,
  });

  invalidateConfigCaches(workspaceId);

  await AuditLog.record({
    userId,
    workspaceId,
    deviceId: device.id,
    action: 'config.rollback',
    resourceType: 'configuration',
    resourceId: targetConfig.id,
    status: 'success',
    summary: `Rolled back configuration on ${device.name} via ${rollbackMethod}`,
    details: {
      device_name: device.name,
      device_ip: device.ip_address,
      protocol: activeDriver.protocol,
      rollback_method: rollbackMethod,
      rollback_record_id: rollbackRecord.id,
      reason,
      deployment_time_ms: deploymentTime,
    },
    ipAddress,
    requestId,
  });

  return {
    success: true,
    method: rollbackMethod,
    deployment_time: deploymentTime,
    rollback_record: rollbackRecord,
    output: driverResult?.output || '',
  };
}

export default {
  executeAutoRollback,
  executeManualRollback,
};
