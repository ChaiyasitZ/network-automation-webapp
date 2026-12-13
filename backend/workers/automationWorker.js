import { Worker } from 'bullmq';
import { config } from '../config/config.js';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AutomationJob from '../models/AutomationJob.js';
import AuditLog from '../models/AuditLog.js';
import { executeConfigurationDeploy } from '../services/deployExecutor.js';
import {
  isRedisConfigured,
  createRedisConnection,
  getRedisClient,
  isRedisReady,
} from '../lib/redis.js';
import {
  AUTOMATION_QUEUE_NAME,
  publishJobEvent,
  registerLocalJobProcessor,
} from '../queues/automationQueue.js';
import {
  runNightlyBackupAndDriftCheck,
  runBackupRetentionCleanup,
} from '../queues/scheduledJobs.js';

const cancelledJobs = new Set();
let bullWorker = null;
let workerConnection = null;

function cancelKey(jobId) {
  return `${config.redis?.keyPrefix || 'netauto:'}job:cancel:${jobId}`;
}

export async function requestJobCancellation(jobId, reason = 'Cancelled by user') {
  cancelledJobs.add(jobId);

  const redis = getRedisClient();
  if (isRedisReady(redis)) {
    try {
      await redis.set(cancelKey(jobId), '1', 'EX', 3600);
    } catch {
      // ignore
    }
  }

  const cancelledItems = await AutomationJob.cancelQueuedItems(jobId, reason, 'cancelled');
  for (const item of cancelledItems) {
    publishJobEvent(jobId, 'item_update', item);
  }

  return cancelledItems;
}

export async function isJobCancelled(jobId) {
  if (cancelledJobs.has(jobId)) return true;
  const redis = getRedisClient();
  if (isRedisReady(redis)) {
    try {
      const val = await redis.get(cancelKey(jobId));
      if (val === '1') {
        cancelledJobs.add(jobId);
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

export function clearCancelledJob(jobId) {
  cancelledJobs.delete(jobId);
}

/**
 * Execute an async batch deployment job supporting:
 *  - strategy: 'canary' | 'rolling' | 'parallel'
 *  - canary_count: number of canary devices validated before rollout
 *  - halt_on_error: abort remaining queued devices immediately upon any failure
 *  - bounded concurrency capped by WORKER_CONCURRENCY
 *  - real-time SSE events via publishJobEvent
 */
export async function processBatchDeployJob(jobData, deps = {}) {
  const {
    jobId,
    workspaceId = 'default',
    userId = null,
    role = 'operator',
    reqMeta = {},
  } = jobData;

  const deployItemFn = deps.deployItemFn || defaultDeployItem;

  const job = await AutomationJob.findByIdAndWorkspace(jobId, workspaceId);
  if (!job) {
    throw new Error(`Automation job ${jobId} not found`);
  }

  if (job.status === 'cancelled' || (await isJobCancelled(jobId))) {
    return job;
  }

  const items = (job.items || []).slice().sort((a, b) => a.sequence_order - b.sequence_order);
  const strategy = job.strategy || 'canary';
  const haltOnError = job.halt_on_error !== false;
  const maxConcurrency = Math.max(
    1,
    Math.min(
      Number(job.options?.concurrency) || config.queue.workerConcurrency,
      config.queue.workerConcurrency
    )
  );

  const counters = {
    completed: 0,
    failed: 0,
    skipped: 0,
  };

  let halted = false;
  let haltReason = null;

  const emitJobUpdate = async (patch) => {
    const updated = await AutomationJob.updateJob(jobId, {
      completed_items: counters.completed,
      failed_items: counters.failed,
      skipped_items: counters.skipped,
      ...patch,
    });
    if (updated) {
      publishJobEvent(jobId, 'job_update', updated);
    }
    return updated;
  };

  const startedAt = new Date().toISOString();
  await emitJobUpdate({
    status: 'running',
    phase: strategy === 'canary' ? 'canary' : 'rollout',
    started_at: startedAt,
  });

  const runSingleItem = async (item) => {
    if (halted || (await isJobCancelled(jobId))) {
      return { skipped: true };
    }

    const itemStart = new Date().toISOString();
    const runningItem = await AutomationJob.updateItem(jobId, item.id, {
      status: 'running',
      started_at: itemStart,
    });
    if (runningItem) publishJobEvent(jobId, 'item_update', runningItem);

    let outcome;
    try {
      outcome = await deployItemFn({
        item,
        job,
        workspaceId,
        userId,
        role,
        reqMeta,
      });
    } catch (err) {
      outcome = {
        success: false,
        status: 'failed',
        error: err.message,
      };
    }

    const finishedAt = new Date().toISOString();
    const itemStatus = outcome.success
      ? 'succeeded'
      : outcome.status === 'rolled_back'
        ? 'rolled_back'
        : 'failed';

    if (outcome.success) {
      counters.completed++;
    } else {
      counters.failed++;
    }

    const updatedItem = await AutomationJob.updateItem(jobId, item.id, {
      status: itemStatus,
      result: {
        deployment_time: outcome.deployment_time ?? null,
        pre_change_backup: outcome.pre_change_backup || null,
        protection: outcome.protection || null,
        post_check_report: outcome.post_check_report || null,
        auto_rollback: outcome.auto_rollback || null,
      },
      error_message: outcome.success ? null : outcome.error || 'Deployment failed',
      finished_at: finishedAt,
    });

    if (updatedItem) publishJobEvent(jobId, 'item_update', updatedItem);
    await emitJobUpdate({});

    return {
      success: Boolean(outcome.success),
      itemStatus,
      error: outcome.error || null,
    };
  };

  const runWave = async (waveItems, concurrency) => {
    let nextIdx = 0;
    const workers = Array.from(
      { length: Math.min(Math.max(1, concurrency), waveItems.length) },
      async () => {
        while (nextIdx < waveItems.length) {
          if (halted || (await isJobCancelled(jobId))) return;
          const current = waveItems[nextIdx++];
          const res = await runSingleItem(current);
          if (!res.skipped && !res.success && haltOnError) {
            halted = true;
            haltReason =
              current.phase === 'canary'
                ? `Halted: Canary device "${current.device_name || current.device_id}" failed (${res.error || 'deployment error'})`
                : `Halted on error at device "${current.device_name || current.device_id}" (${res.error || 'deployment error'})`;
            return;
          }
        }
      }
    );
    await Promise.all(workers);
  };

  if (strategy === 'canary') {
    const canaryItems = items.filter((i) => i.phase === 'canary');
    const rolloutItems = items.filter((i) => i.phase !== 'canary');

    if (canaryItems.length > 0) {
      await emitJobUpdate({ phase: 'canary' });
      await runWave(canaryItems, Math.min(maxConcurrency, canaryItems.length));
    }

    if (!halted && !(await isJobCancelled(jobId)) && rolloutItems.length > 0) {
      await emitJobUpdate({ phase: 'rollout' });
      await runWave(rolloutItems, maxConcurrency);
    }
  } else if (strategy === 'rolling') {
    const batchSize = Math.max(1, Number(job.options?.batch_size) || 1);
    await emitJobUpdate({ phase: 'rollout' });
    for (let i = 0; i < items.length; i += batchSize) {
      if (halted || (await isJobCancelled(jobId))) break;
      const slice = items.slice(i, i + batchSize);
      await runWave(slice, Math.min(batchSize, maxConcurrency));
    }
  } else {
    // parallel
    await emitJobUpdate({ phase: 'rollout' });
    await runWave(items, maxConcurrency);
  }

  const cancelled = await isJobCancelled(jobId);

  if (halted || cancelled) {
    const reason = cancelled
      ? 'Cancelled before execution'
      : haltReason || 'Halted due to earlier device failure';
    const targetStatus = cancelled ? 'cancelled' : 'skipped';
    const skippedItems = await AutomationJob.cancelQueuedItems(jobId, reason, targetStatus);
    counters.skipped += skippedItems.length;
    for (const skipped of skippedItems) {
      publishJobEvent(jobId, 'item_update', skipped);
    }
  }

  let finalStatus = 'completed';
  if (cancelled) {
    finalStatus = 'cancelled';
  } else if (halted) {
    finalStatus = 'halted';
  } else if (counters.failed > 0 && counters.completed === 0) {
    finalStatus = 'failed';
  }

  const finalJob = await emitJobUpdate({
    status: finalStatus,
    phase: finalStatus,
    error_message: halted ? haltReason : null,
    finished_at: new Date().toISOString(),
    summary: {
      total: items.length,
      succeeded: counters.completed,
      failed: counters.failed,
      skipped: counters.skipped,
      strategy,
      halt_on_error: haltOnError,
    },
  });

  await AuditLog.record({
    userId,
    workspaceId,
    action:
      finalStatus === 'halted'
        ? 'job.batch_deploy_halted'
        : finalStatus === 'cancelled'
          ? 'job.batch_deploy_cancelled'
          : 'job.batch_deploy_completed',
    resourceType: 'job',
    resourceId: jobId,
    status: finalStatus === 'completed' && counters.failed === 0 ? 'success' : 'warning',
    summary: `Batch deploy (${strategy}) ${finalStatus}: ${counters.completed}/${items.length} succeeded, ${counters.failed} failed, ${counters.skipped} skipped`,
    details: {
      job_id: jobId,
      strategy,
      halt_on_error: haltOnError,
      succeeded: counters.completed,
      failed: counters.failed,
      skipped: counters.skipped,
      halt_reason: haltReason,
    },
    ipAddress: reqMeta.ipAddress || null,
    requestId: reqMeta.requestId || null,
  });

  publishJobEvent(jobId, 'job_done', finalJob);
  clearCancelledJob(jobId);

  return finalJob;
}

async function defaultDeployItem({ item, job, workspaceId, userId, role, reqMeta }) {
  const configuration = await ConfigurationHistory.findOneByWorkspace(
    item.configuration_id,
    workspaceId
  );
  if (!configuration) {
    return { success: false, status: 'failed', error: 'Configuration not found' };
  }
  if (configuration.status !== 'generated') {
    return {
      success: false,
      status: 'failed',
      error: `Configuration status is "${configuration.status}", expected "generated"`,
    };
  }

  const device = await Device.findOneByWorkspace(configuration.device_id, workspaceId);
  if (!device) {
    return { success: false, status: 'failed', error: 'Target device not found' };
  }

  return executeConfigurationDeploy({
    configuration,
    device,
    userId,
    workspaceId,
    role,
    options: job.options || {},
    reqMeta,
  });
}

/**
 * Unified job dispatcher used by both BullMQ Worker and local in-memory fallback runner.
 */
export async function handleAutomationJob(bullOrLocalJob) {
  const { name, data = {} } = bullOrLocalJob;
  switch (name) {
    case 'batch_deploy':
      return processBatchDeployJob(data);
    case 'scheduled_backup':
    case 'drift_check': {
      const summary = await runNightlyBackupAndDriftCheck(data);
      if (data.jobId) {
        const updated = await AutomationJob.updateJob(data.jobId, {
          status: summary.failed > 0 && summary.backedUp === 0 ? 'failed' : 'completed',
          phase: 'completed',
          total_items: summary.totalDevices,
          completed_items: summary.backedUp + summary.unchanged,
          failed_items: summary.failed,
          summary,
          finished_at: new Date().toISOString(),
        });
        publishJobEvent(data.jobId, 'job_done', updated);
      }
      return summary;
    }
    case 'retention_cleanup':
      return runBackupRetentionCleanup(data);
    default:
      throw new Error(`Unknown automation job type: ${name}`);
  }
}

// Always register the local fallback processor on module load
registerLocalJobProcessor(handleAutomationJob);

/**
 * Start the BullMQ Worker when REDIS_URL is configured.
 * When running locally without Redis, the in-process fallback handles enqueued jobs automatically.
 */
export function startAutomationWorker() {
  registerLocalJobProcessor(handleAutomationJob);

  if (!isRedisConfigured()) {
    console.log('ℹ️ Automation worker running in local in-memory fallback mode (no REDIS_URL)');
    return null;
  }

  if (bullWorker) return bullWorker;

  workerConnection = createRedisConnection({ maxRetriesPerRequest: null });
  if (!workerConnection) return null;

  bullWorker = new Worker(AUTOMATION_QUEUE_NAME, handleAutomationJob, {
    connection: workerConnection,
    prefix: `${config.redis?.keyPrefix || 'netauto:'}bull`,
    concurrency: config.queue.workerConcurrency,
  });

  bullWorker.on('failed', (job, err) => {
    console.error(`❌ BullMQ job ${job?.id} (${job?.name}) failed: ${err?.message}`);
  });

  console.log(
    `⚙️ BullMQ Automation Worker started (queue: ${AUTOMATION_QUEUE_NAME}, concurrency: ${config.queue.workerConcurrency})`
  );

  return bullWorker;
}

export async function stopAutomationWorker() {
  if (bullWorker) {
    try {
      await bullWorker.close();
    } catch {
      // ignore
    }
    bullWorker = null;
  }
  if (workerConnection) {
    try {
      await workerConnection.quit();
    } catch {
      try {
        workerConnection.disconnect();
      } catch {
        // ignore
      }
    }
    workerConnection = null;
  }
}

export default {
  requestJobCancellation,
  isJobCancelled,
  clearCancelledJob,
  processBatchDeployJob,
  handleAutomationJob,
  startAutomationWorker,
  stopAutomationWorker,
};
