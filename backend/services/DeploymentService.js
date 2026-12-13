import { config as appConfig } from '../config/config.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import AuditLog from '../models/AuditLog.js';
import { invalidateCache, CacheKeys } from '../lib/cache.js';
import { evaluateConfigSafety } from '../utils/configSafetyPolicy.js';
import {
  computeCiscoConfigDiff,
  detectArchiveAndRollbackSupport,
} from '../utils/configDiff.js';
import {
  extractInterfaceReferences,
  parseInterfaceBriefOutput,
  compareInterfaces,
} from '../utils/interfaceNaming.js';
import { compareOperationalSnapshots } from '../utils/operationalChecks.js';
import { getDriverForDevice } from './drivers/DriverFactory.js';
import { createPreChangeAutoBackup } from './BackupService.js';
import { executeAutoRollback } from './RollbackService.js';

function invalidateConfigCaches(workspaceId) {
  invalidateCache(CacheKeys.configurations(workspaceId));
  invalidateCache(`configHistory:${workspaceId}`);
}

/**
 * Dry-run check: static safety policy, interface verification (SSH), baseline diff, and rollback readiness.
 */
export async function dryRunConfiguration({
  configuration,
  device,
  overrideConfig = null,
  driver = null,
  sshService = undefined,
}) {
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});
  const configText =
    typeof overrideConfig === 'string' && overrideConfig.trim()
      ? overrideConfig.trim()
      : configuration.deployment_config || configuration.generated_config || '';

  const safety = evaluateConfigSafety(configText, device);

  let baselineConfig = '';
  let baselineSource = 'none';

  try {
    const liveRes = await activeDriver.getRunningConfig(device);
    if (liveRes?.success && liveRes.config) {
      baselineConfig = liveRes.config;
      baselineSource = activeDriver.protocol === 'restconf' ? 'live-restconf' : 'live-ssh';
    }
  } catch {
    // Fall back to latest stored backup
  }

  if (!baselineConfig) {
    const latestBackups = await ConfigurationBackup.findByDevice(device.id, {
      limit: 1,
      includeConfig: true,
    });
    if (latestBackups[0]?.running_config) {
      baselineConfig = latestBackups[0].running_config;
      baselineSource = 'latest-backup';
    }
  }

  const diff = computeCiscoConfigDiff(baselineConfig, configText);
  const rollbackReadiness =
    activeDriver.protocol === 'restconf'
      ? {
          hasArchiveConfig: false,
          recommendedMethod: 'restconf_yang_replace',
          note: 'RESTCONF devices roll back atomically via YANG datastore PUT replace.',
        }
      : detectArchiveAndRollbackSupport(baselineConfig, device.type);

  let interfaces = { checked: false, blocked: false, matched: [], mismatches: [] };
  if (activeDriver.protocol === 'ssh') {
    const referenced = extractInterfaceReferences(configText);
    if (referenced.length > 0) {
      try {
        const briefRes = await activeDriver.executeReadCommand(device, 'show ip interface brief');
        const deviceInterfaces = parseInterfaceBriefOutput(briefRes?.output || '');
        if (deviceInterfaces.length > 0) {
          const cmp = compareInterfaces(referenced, deviceInterfaces);
          const mismatches = cmp.mismatched || [];
          interfaces = {
            checked: true,
            blocked: mismatches.length > 0,
            matched: cmp.matched || [],
            mismatches,
            deviceInterfaces,
          };
        }
      } catch {
        // Non-fatal if device unreachable during dry-run
      }
    }
  }

  return {
    success: true,
    protocol: activeDriver.protocol,
    baselineSource,
    safety,
    diff,
    interfaces,
    rollbackReadiness,
  };
}

/**
 * Unified single-device configuration deployment orchestrator (Protocol-Agnostic via DriverFactory).
 * Shared by Express `POST /api/configurations/apply` and BullMQ `automationWorker`.
 */
export async function deployConfiguration({
  configuration,
  device,
  userId,
  workspaceId = 'default',
  role = 'operator',
  options = {},
  reqMeta = {},
  driver = null,
  sshService = undefined,
}) {
  const {
    skip_backup = false,
    override_config = null,
    enable_revert_timer = true,
    revert_timer_minutes = 3,
    auto_rollback_on_error = true,
    run_post_check = false,
    rollback_on_post_check_fail = true,
  } = options;

  const { ipAddress = null, requestId = null } = reqMeta;
  const activeDriver = driver || getDriverForDevice(device, sshService ? { sshService } : {});

  const trimmedOverride =
    typeof override_config === 'string' && override_config.trim() ? override_config.trim() : '';

  // 1. 4-Eyes Change Approval Gate
  if (appConfig.auth.requireChangeApproval && role === 'operator') {
    if (configuration.approval_status !== 'approved') {
      await AuditLog.record({
        userId,
        workspaceId,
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
        ipAddress,
        requestId,
      });
      return {
        success: false,
        status: 'failed',
        httpStatus: 403,
        code: 'APPROVAL_REQUIRED',
        approval_status: configuration.approval_status,
        message:
          'Change approval from an approver or admin is required before deploying this configuration.',
        error: 'Change approval by an approver or admin is required before deployment',
      };
    }

    const approvedBody = (
      configuration.deployment_config ||
      configuration.generated_config ||
      ''
    ).trim();
    if (trimmedOverride && trimmedOverride !== approvedBody) {
      return {
        success: false,
        status: 'failed',
        httpStatus: 403,
        code: 'APPROVAL_INVALIDATED',
        message:
          'Cannot modify an approved configuration at deploy time. Save edits and request re-approval.',
        error: 'Approved configuration cannot be modified at deploy time',
      };
    }
  }

  // 2. Sync edited override_config if supplied
  let configToApply = configuration.deployment_config || configuration.generated_config;
  if (trimmedOverride) {
    if (trimmedOverride !== configToApply) {
      await ConfigurationHistory.updateById(configuration.id, {
        generated_config: trimmedOverride,
        deployment_config: trimmedOverride,
      });
    }
    configToApply = trimmedOverride;
  }

  // 3. Static Safety Policy Gate
  const safety = evaluateConfigSafety(configToApply, device);
  if (!safety.allowed) {
    await AuditLog.record({
      userId,
      workspaceId,
      deviceId: device.id,
      action: 'config.deploy_blocked',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: 'blocked',
      summary: `Blocked unsafe configuration deployment to ${device.name}`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        protocol: activeDriver.protocol,
        violations: safety.violations,
      },
      ipAddress,
      requestId,
    });
    return {
      success: false,
      status: 'failed',
      httpStatus: 400,
      code: 'SAFETY_POLICY_BLOCKED',
      message: 'Deployment blocked by safety policy',
      error: safety.violations.map((v) => v.reason).join('; '),
      violations: safety.violations,
      safety,
    };
  }

  // 4. Mandatory Pre-Change Auto-Backup (unless skip_backup=true)
  let preChangeBackup = null;
  let preChangeReused = false;
  if (!skip_backup) {
    try {
      const preRes = await createPreChangeAutoBackup({
        device,
        userId,
        workspaceId,
        configuration,
        reqMeta,
        driver: activeDriver,
      });
      preChangeBackup = preRes.backup;
      preChangeReused = preRes.reused;
    } catch (backupErr) {
      await ConfigurationHistory.updateById(configuration.id, {
        status: 'failed',
        error_message: backupErr.message,
      });
      invalidateConfigCaches(workspaceId);

      await AuditLog.record({
        userId,
        workspaceId,
        deviceId: device.id,
        action: 'config.deploy_failed',
        resourceType: 'configuration',
        resourceId: configuration.id,
        status: 'failed',
        summary: `Deployment aborted before push: ${backupErr.message}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          protocol: activeDriver.protocol,
          stage: 'pre_change_backup',
          error: backupErr.message,
        },
        ipAddress,
        requestId,
      });

      return {
        success: false,
        status: 'failed',
        httpStatus: 502,
        code: 'PRE_CHANGE_BACKUP_FAILED',
        message: 'Pre-change auto-backup failed; deployment aborted for safety',
        error: backupErr.message,
      };
    }
  }

  // 5. Tier-2 Protection: Native NX-OS checkpoint (SSH only)
  let nxosCheckpoint = null;
  if (device.type === 'nexus' && !skip_backup && activeDriver.protocol === 'ssh') {
    try {
      const cpRes = await activeDriver.createCheckpoint(device, `netauto_pre_${Date.now()}`);
      if (cpRes?.success && cpRes.checkpointName) {
        nxosCheckpoint = cpRes.checkpointName;
      }
    } catch (cpErr) {
      console.warn(`⚠️ NX-OS checkpoint creation skipped on ${device.name}: ${cpErr.message}`);
    }
  }

  // 6. Tier-1 Protection: Cisco IOS revert timer (SSH + archive only)
  const rollbackReadiness =
    activeDriver.protocol === 'ssh' && preChangeBackup?.running_config
      ? detectArchiveAndRollbackSupport(preChangeBackup.running_config, device.type)
      : { hasArchiveConfig: false };
  const shouldUseRevertTimer =
    activeDriver.protocol === 'ssh' &&
    Boolean(enable_revert_timer) &&
    device.type !== 'nexus' &&
    Boolean(rollbackReadiness.hasArchiveConfig);
  const shouldDeferConfirm = shouldUseRevertTimer && Boolean(run_post_check);
  const shouldDeferSave = Boolean(run_post_check) && Boolean(rollback_on_post_check_fail);

  // 7. Pre-Check Operational State Snapshot
  let preCheckSnapshot = null;
  if (run_post_check) {
    preCheckSnapshot = await activeDriver.captureOperationalState(device);
  }

  const deploymentStart = Date.now();
  try {
    console.log(
      `📡 Deploying configuration via ${activeDriver.protocol.toUpperCase()} to ${device.ip_address} (${String(configToApply).split('\n').length} lines)`
    );

    const hasSafetyOptions = shouldUseRevertTimer || shouldDeferConfirm || shouldDeferSave;
    const applyResult = hasSafetyOptions
      ? await activeDriver.applyConfig(device, configToApply, {
          revertTimerMinutes: shouldUseRevertTimer ? revert_timer_minutes : 0,
          deferConfirm: shouldDeferConfirm,
          deferSave: shouldDeferSave,
        })
      : await activeDriver.applyConfig(device, configToApply);

    // 8. Post-Check Operational Validation (Before vs After)
    let postCheckReport = null;
    if (run_post_check) {
      const postCheckSnapshot = await activeDriver.captureOperationalState(device);
      postCheckReport = compareOperationalSnapshots(preCheckSnapshot, postCheckSnapshot);

      if (!postCheckReport.passed && rollback_on_post_check_fail) {
        const autoRollback = await executeAutoRollback({
          device,
          reason: `Post-check operational validation failed (${postCheckReport.regressionCount} regression(s))`,
          revertPending: Boolean(applyResult.pendingConfirm),
          nxosCheckpoint,
          preChangeBackup,
          driver: activeDriver,
        });
        const deploymentTime = Date.now() - deploymentStart;

        await ConfigurationHistory.updateById(configuration.id, {
          status: autoRollback.success ? 'rolled_back' : 'failed',
          error_message: `Post-check failed: ${postCheckReport.regressions.map((r) => r.message).join('; ')}`,
          rolled_back_at: autoRollback.success ? Date.now() : null,
          rollback_reason: autoRollback.success
            ? `Auto-rollback (${autoRollback.method}) triggered by post-check failure`
            : null,
          deployment_time: deploymentTime,
          pre_change_backup_id: preChangeBackup?.id || null,
          rollback_checkpoint: nxosCheckpoint || null,
          post_check_report: postCheckReport,
        });
        invalidateConfigCaches(workspaceId);

        await AuditLog.record({
          userId,
          workspaceId,
          deviceId: device.id,
          action: 'config.auto_rollback',
          resourceType: 'configuration',
          resourceId: configuration.id,
          status: autoRollback.success ? 'warning' : 'failed',
          summary: `Post-check regression detected on ${device.name}; auto-rollback ${autoRollback.success ? 'succeeded' : 'failed'} (${autoRollback.method})`,
          details: {
            device_name: device.name,
            device_ip: device.ip_address,
            protocol: activeDriver.protocol,
            regressions: postCheckReport.regressions,
            auto_rollback: autoRollback,
          },
          ipAddress,
          requestId,
        });

        return {
          success: false,
          status: autoRollback.success ? 'rolled_back' : 'failed',
          httpStatus: 422,
          code: 'POST_CHECK_FAILED_ROLLED_BACK',
          message: autoRollback.success
            ? `Post-check operational validation detected ${postCheckReport.regressionCount} regression(s); changes were automatically rolled back (${autoRollback.method}).`
            : `Post-check operational validation failed and auto-rollback could not complete.`,
          error: `Post-check operational validation detected ${postCheckReport.regressionCount} regression(s)`,
          post_check_report: postCheckReport,
          auto_rollback: autoRollback,
          deployment_time: deploymentTime,
        };
      }

      if (applyResult.pendingConfirm || applyResult.savedToNvram === false) {
        await activeDriver.confirmAndSave(device, {
          confirmRevert: Boolean(applyResult.pendingConfirm),
        });
      }
    }

    const deploymentTime = Date.now() - deploymentStart;
    console.log(`✅ Configuration deployed successfully in ${deploymentTime}ms`);

    const historyUpdate = {
      status: 'deployed',
      deployed_config: configToApply,
      deployed_at: Date.now(),
      deployment_time: deploymentTime,
      pre_change_backup_id: preChangeBackup?.id || null,
      validated_before_deploy: true,
    };
    if (nxosCheckpoint) historyUpdate.rollback_checkpoint = nxosCheckpoint;
    if (postCheckReport) historyUpdate.post_check_report = postCheckReport;

    await ConfigurationHistory.updateById(configuration.id, historyUpdate);
    invalidateConfigCaches(workspaceId);

    await AuditLog.record({
      userId,
      workspaceId,
      deviceId: device.id,
      action: 'config.deploy',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: postCheckReport && !postCheckReport.passed ? 'warning' : 'success',
      summary: `Deployed configuration to ${device.name} (${deploymentTime}ms)`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        protocol: activeDriver.protocol,
        deployment_time_ms: deploymentTime,
        pre_change_backup_id: preChangeBackup?.id || null,
        pre_change_backup_reused: preChangeReused,
        rollback_checkpoint: nxosCheckpoint,
        revert_timer_used: Boolean(applyResult.revertTimerActive),
        post_check_passed: postCheckReport ? postCheckReport.passed : null,
        session_reused: applyResult.sessionReused || false,
      },
      ipAddress,
      requestId,
    });

    return {
      success: true,
      status: 'deployed',
      httpStatus: 200,
      protocol: activeDriver.protocol,
      message: 'Configuration deployed successfully',
      deployment_time: deploymentTime,
      deployment_time_ms: deploymentTime,
      deployment_time_seconds: (deploymentTime / 1000).toFixed(2),
      output: applyResult.output,
      session_reused: applyResult.sessionReused || false,
      pre_change_backup: preChangeBackup
        ? {
            id: preChangeBackup.id,
            backup_name: preChangeBackup.backup_name,
            reused: preChangeReused,
          }
        : null,
      protection: {
        revert_timer_used: Boolean(applyResult.revertTimerActive),
        revert_timer_minutes: applyResult.revertTimerActive ? revert_timer_minutes : 0,
        nxos_checkpoint: nxosCheckpoint,
      },
      post_check_report: postCheckReport,
    };
  } catch (deployError) {
    const deploymentTime = Date.now() - deploymentStart;
    console.error(`❌ Deployment failed after ${deploymentTime}ms: ${deployError.message}`);

    let autoRollback = null;
    if (auto_rollback_on_error) {
      if (deployError.revertedImmediately) {
        autoRollback = {
          triggered: true,
          success: true,
          method: 'configure_revert_now',
          reason: deployError.message,
        };
      } else if (nxosCheckpoint || preChangeBackup?.running_config) {
        autoRollback = await executeAutoRollback({
          device,
          reason: deployError.message,
          revertPending: false,
          nxosCheckpoint,
          preChangeBackup,
          driver: activeDriver,
        });
      }
    }

    await ConfigurationHistory.updateById(configuration.id, {
      status: autoRollback?.success ? 'rolled_back' : 'failed',
      error_message: deployError.message,
      rolled_back_at: autoRollback?.success ? Date.now() : null,
      rollback_reason: autoRollback?.success
        ? `Auto-rollback (${autoRollback.method}) after mid-push error: ${deployError.message}`
        : null,
      deployment_time: deploymentTime,
      pre_change_backup_id: preChangeBackup?.id || null,
      rollback_checkpoint: nxosCheckpoint || null,
    });
    invalidateConfigCaches(workspaceId);

    await AuditLog.record({
      userId,
      workspaceId,
      deviceId: device.id,
      action: autoRollback?.triggered ? 'config.auto_rollback' : 'config.deploy_failed',
      resourceType: 'configuration',
      resourceId: configuration.id,
      status: 'failed',
      summary: autoRollback?.success
        ? `Deployment failed on ${device.name}; auto-rollback succeeded (${autoRollback.method})`
        : `Deployment failed on ${device.name}: ${deployError.message}`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        protocol: activeDriver.protocol,
        deployment_time_ms: deploymentTime,
        pre_change_backup_id: preChangeBackup?.id || null,
        rollback_checkpoint: nxosCheckpoint,
        auto_rollback: autoRollback,
        error: deployError.message,
      },
      ipAddress,
      requestId,
    });

    let errorType = 'deployment_error';
    if (deployError.message.includes('timeout') || deployError.message.includes('unreachable')) {
      errorType = 'connection_timeout';
    } else if (
      deployError.message.includes('authentication') ||
      deployError.message.includes('login')
    ) {
      errorType = 'authentication_failed';
    }

    return {
      success: false,
      status: autoRollback?.success ? 'rolled_back' : 'failed',
      httpStatus: deployError.status || 500,
      code: deployError.code || 'DEPLOYMENT_ERROR',
      error: deployError.message,
      errorType,
      deployment_time: deploymentTime,
      deploymentTime,
      auto_rollback: autoRollback,
    };
  }
}

export default {
  dryRunConfiguration,
  deployConfiguration,
};
