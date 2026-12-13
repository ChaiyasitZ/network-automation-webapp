import crypto from 'crypto';
import { config } from '../config/config.js';
import Device from '../models/Device.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AuditLog from '../models/AuditLog.js';
import defaultSshService from '../services/sshService.js';
import { getDriverForDevice } from '../services/drivers/DriverFactory.js';
import { invalidateCache, CacheKeys } from '../lib/cache.js';
import { getAutomationQueue } from './automationQueue.js';

async function runWithConcurrency(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIdx = 0;

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await workerFn(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return results;
}

/**
 * Determine whether a config change detected during nightly backup occurred out-of-band
 * (i.e. without an authorized `deployed` ConfigurationHistory record since the previous backup).
 */
export function isOutOfBandDrift({ previousBackup, currentHash, recentHistories = [] }) {
  if (!previousBackup || !previousBackup.config_hash || !currentHash) {
    return false;
  }
  if (previousBackup.config_hash === currentHash) {
    return false;
  }

  const prevBackupTimeMs = previousBackup.created_at
    ? new Date(previousBackup.created_at).getTime()
    : 0;

  const hasAuthorizedDeploy = recentHistories.some((history) => {
    if (history.status !== 'deployed') return false;
    const deployedMs = Number(history.deployed_at || history.updated_at || 0);
    return deployedMs >= prevBackupTimeMs - 5000;
  });

  return !hasAuthorizedDeploy;
}

/**
 * Pull running-config from all active workspace devices, deduplicate unchanged configs,
 * encrypt & store new auto backups, and raise `backup.drift_detected` AuditLogs for
 * out-of-band CLI changes made outside the platform.
 */
export async function runNightlyBackupAndDriftCheck({
  workspaceId = config.auth.defaultWorkspaceId || 'default',
  devices = null,
  concurrency = config.queue.workerConcurrency,
  sshService = null,
  triggeredByUserId = null,
} = {}) {
  const targetDevices =
    Array.isArray(devices)
      ? devices
      : await Device.findAllByWorkspace(workspaceId, { status: 'active' });

  const summary = {
    workspaceId,
    totalDevices: targetDevices.length,
    backedUp: 0,
    unchanged: 0,
    driftDetected: 0,
    failed: 0,
    drifts: [],
    errors: [],
    startedAt: new Date().toISOString(),
  };

  if (targetDevices.length === 0) {
    summary.finishedAt = new Date().toISOString();
    return summary;
  }

  await runWithConcurrency(targetDevices, Math.max(1, concurrency), async (device) => {
    try {
      const backupRes = sshService
        ? await sshService.createFullBackup(device, { config_type: 'running-config' })
        : await getDriverForDevice(device, { sshService: defaultSshService }).createFullBackup(
            device,
            { config_type: 'running-config' }
          );
      if (!backupRes?.success || !backupRes.runningConfig) {
        throw new Error(
          backupRes?.runningError || backupRes?.generalError || 'Unable to retrieve running-config'
        );
      }

      const configHash = crypto
        .createHash('sha256')
        .update(backupRes.runningConfig)
        .digest('hex');

      const previousList = await ConfigurationBackup.findByDevice(device.id, {
        limit: 1,
        includeConfig: false,
      });
      const previousBackup = previousList[0] || null;

      if (previousBackup && previousBackup.config_hash === configHash) {
        summary.unchanged++;
        return;
      }

      const newBackup = await ConfigurationBackup.create({
        workspaceId,
        userId: triggeredByUserId,
        device_id: device.id,
        backup_name: `Nightly Auto: ${device.name} - ${new Date().toISOString().slice(0, 10)}`,
        description: 'Automated scheduled nightly running-config backup',
        running_config: backupRes.runningConfig,
        startup_config: null,
        backup_type: 'auto',
        config_type: 'running-config',
        file_size: Buffer.byteLength(backupRes.runningConfig, 'utf8'),
        config_hash: configHash,
        created_by: 'system',
        is_restore_point: false,
        tags: ['nightly', 'auto'],
      });
      summary.backedUp++;

      if (previousBackup) {
        const recentHistories = await ConfigurationHistory.findByDeviceInWorkspace(
          device.id,
          workspaceId,
          { limit: 15, offset: 0 }
        );

        const drifted = isOutOfBandDrift({
          previousBackup,
          currentHash: configHash,
          recentHistories,
        });

        if (drifted) {
          summary.driftDetected++;
          const driftInfo = {
            device_id: device.id,
            device_name: device.name,
            device_ip: device.ip_address,
            previous_backup_id: previousBackup.id,
            new_backup_id: newBackup.id,
            previous_hash: previousBackup.config_hash,
            current_hash: configHash,
          };
          summary.drifts.push(driftInfo);

          await AuditLog.record({
            userId: triggeredByUserId,
            workspaceId,
            deviceId: device.id,
            action: 'backup.drift_detected',
            resourceType: 'backup',
            resourceId: newBackup.id,
            status: 'warning',
            summary: `Out-of-band configuration drift detected on ${device.name} (${device.ip_address})`,
            details: driftInfo,
          });
        }
      }
    } catch (err) {
      summary.failed++;
      summary.errors.push({
        device_id: device.id,
        device_name: device.name,
        error: err.message,
      });
    }
  });

  if (summary.backedUp > 0) {
    invalidateCache(CacheKeys.backups(workspaceId));
  }

  summary.finishedAt = new Date().toISOString();

  await AuditLog.record({
    userId: triggeredByUserId,
    workspaceId,
    action: 'backup.nightly_completed',
    resourceType: 'backup',
    status: summary.failed > 0 || summary.driftDetected > 0 ? 'warning' : 'success',
    summary: `Nightly backup completed: ${summary.backedUp} new, ${summary.unchanged} unchanged, ${summary.driftDetected} drift(s), ${summary.failed} failed`,
    details: {
      totalDevices: summary.totalDevices,
      backedUp: summary.backedUp,
      unchanged: summary.unchanged,
      driftDetected: summary.driftDetected,
      failed: summary.failed,
    },
  });

  return summary;
}

/**
 * Purge expired auto/pre_change backups older than `retentionDays` while strictly
 * preserving restore points (`is_restore_point = true`) and manual backups.
 */
export async function runBackupRetentionCleanup({
  workspaceId = config.auth.defaultWorkspaceId || 'default',
  retentionDays = config.queue.backupRetentionDays,
  now = Date.now(),
} = {}) {
  const safeDays = Math.max(1, Number(retentionDays) || 90);
  const cutoffIso = new Date(now - safeDays * 24 * 60 * 60 * 1000).toISOString();

  const deletedRows = await ConfigurationBackup.deleteExpiredNonRestorePoints(cutoffIso, {
    workspaceId,
  });

  if (deletedRows.length > 0) {
    invalidateCache(CacheKeys.backups(workspaceId));
  }

  await AuditLog.record({
    workspaceId,
    action: 'backup.retention_cleanup',
    resourceType: 'backup',
    status: 'success',
    summary: `Retention cleanup removed ${deletedRows.length} expired auto/pre-change backup(s) older than ${safeDays} days`,
    details: {
      retentionDays: safeDays,
      cutoffIso,
      deletedCount: deletedRows.length,
    },
  });

  return {
    workspaceId,
    retentionDays: safeDays,
    cutoffIso,
    deletedCount: deletedRows.length,
  };
}

/**
 * Register BullMQ repeatable cron jobs for nightly backups & retention cleanup.
 * No-op in test mode or when ENABLE_SCHEDULED_JOBS=false.
 */
export async function registerScheduledJobs() {
  if (!config.queue.enableScheduledJobs || process.env.NODE_ENV === 'test') {
    return { registered: false, reason: 'disabled_or_test' };
  }

  const queue = getAutomationQueue();
  if (!queue) {
    console.log(
      `ℹ️ Scheduled cron jobs skipped (REDIS_URL not configured; trigger manually via POST /api/jobs/trigger-nightly-backup)`
    );
    return { registered: false, reason: 'redis_not_configured' };
  }

  const workspaceId = config.auth.defaultWorkspaceId || 'default';

  await queue.add(
    'scheduled_backup',
    { workspaceId },
    {
      jobId: `cron:scheduled_backup:${workspaceId}`,
      repeat: { pattern: config.queue.backupCronSchedule },
      removeOnComplete: 50,
      removeOnFail: 50,
    }
  );

  await queue.add(
    'retention_cleanup',
    { workspaceId, retentionDays: config.queue.backupRetentionDays },
    {
      jobId: `cron:retention_cleanup:${workspaceId}`,
      repeat: { pattern: config.queue.retentionCronSchedule },
      removeOnComplete: 50,
      removeOnFail: 50,
    }
  );

  console.log(
    `⏰ Scheduled BullMQ cron jobs registered (backup: "${config.queue.backupCronSchedule}", retention: "${config.queue.retentionCronSchedule}", keep ${config.queue.backupRetentionDays}d)`
  );

  return {
    registered: true,
    backupCron: config.queue.backupCronSchedule,
    retentionCron: config.queue.retentionCronSchedule,
  };
}

export default {
  isOutOfBandDrift,
  runNightlyBackupAndDriftCheck,
  runBackupRetentionCleanup,
  registerScheduledJobs,
};
