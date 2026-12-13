import express from 'express';
import Joi from 'joi';
import { config as appConfig } from '../config/config.js';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AutomationJob from '../models/AutomationJob.js';
import AuditLog from '../models/AuditLog.js';
import { authenticateToken, requireRole } from '../middleware/auth.js';
import { sshActionLimiter } from '../middleware/rateLimiters.js';
import { isValidUuid } from '../lib/supabase.js';
import { getClientIp } from '../utils/logger.js';
import {
  enqueueJob,
  subscribeToJobEvents,
  getQueueMetrics,
  publishJobEvent,
} from '../queues/automationQueue.js';
import { requestJobCancellation } from '../workers/automationWorker.js';

const router = express.Router();
router.use(authenticateToken);

const TERMINAL_JOB_STATUSES = new Set(['completed', 'halted', 'failed', 'cancelled']);

const deployBatchSchema = Joi.object({
  configuration_ids: Joi.array().items(Joi.string().required()).min(1).max(500).required(),
  strategy: Joi.string().valid('canary', 'rolling', 'parallel').default('canary'),
  canary_count: Joi.number().integer().min(1).max(50).default(1),
  halt_on_error: Joi.boolean().default(true),
  concurrency: Joi.number().integer().min(1).max(50).default(5),
  batch_size: Joi.number().integer().min(1).max(50).default(1),
  skip_backup: Joi.boolean().default(false),
  enable_revert_timer: Joi.boolean().default(true),
  revert_timer_minutes: Joi.number().integer().min(1).max(60).default(3),
  auto_rollback_on_error: Joi.boolean().default(true),
  run_post_check: Joi.boolean().default(true),
  rollback_on_post_check_fail: Joi.boolean().default(true),
});

// GET /api/jobs - List recent workspace automation jobs (viewer+)
router.get('/', async (req, res) => {
  try {
    const { limit = 30, job_type } = req.query;
    const [jobs, queue] = await Promise.all([
      AutomationJob.findAllByWorkspace(req.workspaceId, { limit, jobType: job_type }),
      getQueueMetrics(),
    ]);
    res.json({
      success: true,
      jobs,
      queue,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: 'Failed to list automation jobs',
      error: err.message,
    });
  }
});

// POST /api/jobs/deploy-batch - Enqueue an asynchronous batch deployment with Canary/Rolling/Parallel rollout
router.post(
  '/deploy-batch',
  requireRole('operator', 'approver', 'admin'),
  sshActionLimiter,
  async (req, res) => {
    try {
      const { error, value } = deployBatchSchema.validate(req.body, { abortEarly: false });
      if (error) {
        return res.status(400).json({
          success: false,
          message: 'Validation error',
          details: error.details,
        });
      }

      const uniqueIds = Array.from(new Set(value.configuration_ids));
      const invalidIds = uniqueIds.filter((id) => !isValidUuid(id));
      if (invalidIds.length > 0) {
        return res.status(400).json({
          success: false,
          message: `Invalid configuration UUID format: ${invalidIds.join(', ')}`,
        });
      }

      const resolvedItems = [];
      for (let i = 0; i < uniqueIds.length; i++) {
        const configId = uniqueIds[i];
        const cfg = await ConfigurationHistory.findOneByWorkspace(configId, req.workspaceId);
        if (!cfg) {
          return res.status(404).json({
            success: false,
            message: `Configuration ${configId} not found in workspace`,
          });
        }
        if (cfg.status !== 'generated') {
          return res.status(400).json({
            success: false,
            message: `Configuration ${configId} has status "${cfg.status}" and cannot be deployed`,
          });
        }
        if (
          appConfig.auth.requireChangeApproval &&
          req.userRole === 'operator' &&
          cfg.approval_status !== 'approved'
        ) {
          return res.status(403).json({
            success: false,
            code: 'APPROVAL_REQUIRED',
            message: `Configuration ${configId} requires Approver/Admin approval before batch deployment`,
          });
        }

        const device = await Device.findOneByWorkspace(cfg.device_id, req.workspaceId);
        if (!device) {
          return res.status(404).json({
            success: false,
            message: `Target device for configuration ${configId} not found`,
          });
        }

        const isCanary = value.strategy === 'canary' && i < value.canary_count;
        resolvedItems.push({
          configuration_id: cfg.id,
          device_id: device.id,
          device_name: device.name,
          device_ip: device.ip_address,
          phase: isCanary ? 'canary' : 'rollout',
          sequence_order: i,
          status: 'queued',
        });
      }

      const job = await AutomationJob.createJobWithItems(
        {
          workspace_id: req.workspaceId,
          created_by: req.userId,
          job_type: 'batch_deploy',
          strategy: value.strategy,
          canary_count: value.strategy === 'canary' ? Math.min(value.canary_count, resolvedItems.length) : 0,
          halt_on_error: value.halt_on_error,
          status: 'queued',
          phase: 'queued',
          options: {
            concurrency: value.concurrency,
            batch_size: value.batch_size,
            skip_backup: value.skip_backup,
            enable_revert_timer: value.enable_revert_timer,
            revert_timer_minutes: value.revert_timer_minutes,
            auto_rollback_on_error: value.auto_rollback_on_error,
            run_post_check: value.run_post_check,
            rollback_on_post_check_fail: value.rollback_on_post_check_fail,
          },
        },
        resolvedItems
      );

      const enqueueInfo = await enqueueJob('batch_deploy', {
        jobId: job.id,
        workspaceId: req.workspaceId,
        userId: req.userId,
        role: req.userRole,
        reqMeta: {
          ipAddress: getClientIp(req),
          requestId: req.requestId,
        },
      });

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        action: 'job.batch_deploy_queued',
        resourceType: 'job',
        resourceId: job.id,
        status: 'success',
        summary: `Queued ${value.strategy} batch deploy for ${resolvedItems.length} device(s)`,
        details: {
          job_id: job.id,
          strategy: value.strategy,
          canary_count: job.canary_count,
          halt_on_error: value.halt_on_error,
          device_count: resolvedItems.length,
          queue_backend: enqueueInfo.backend,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      res.status(202).json({
        success: true,
        message: `Batch deployment job queued (${value.strategy}, ${resolvedItems.length} device(s))`,
        job,
        queue: enqueueInfo,
      });
    } catch (err) {
      res.status(500).json({
        success: false,
        message: 'Failed to enqueue batch deployment job',
        error: err.message,
      });
    }
  }
);

// POST /api/jobs/trigger-nightly-backup - Manually trigger nightly backup + drift check (admin)
router.post(
  '/trigger-nightly-backup',
  requireRole('admin'),
  sshActionLimiter,
  async (req, res) => {
    try {
      const job = await AutomationJob.createJobWithItems(
        {
          workspace_id: req.workspaceId,
          created_by: req.userId,
          job_type: 'scheduled_backup',
          strategy: 'parallel',
          canary_count: 0,
          halt_on_error: false,
          status: 'queued',
          phase: 'queued',
        },
        []
      );

      const enqueueInfo = await enqueueJob('scheduled_backup', {
        jobId: job.id,
        workspaceId: req.workspaceId,
        triggeredByUserId: req.userId,
      });

      res.status(202).json({
        success: true,
        message: 'Nightly backup & drift check job queued',
        job,
        queue: enqueueInfo,
      });
    } catch (err) {
      res.status(500).json({
        success: false,
        message: 'Failed to trigger nightly backup job',
        error: err.message,
      });
    }
  }
);

// GET /api/jobs/:jobId - Get full job state & per-device items (viewer+)
router.get('/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params;
    if (!isValidUuid(jobId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid job ID format',
      });
    }

    const job = await AutomationJob.findByIdAndWorkspace(jobId, req.workspaceId);
    if (!job) {
      return res.status(404).json({
        success: false,
        message: 'Job not found',
      });
    }

    res.json({
      success: true,
      job,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch job details',
      error: err.message,
    });
  }
});

// GET /api/jobs/:jobId/stream - Real-time Server-Sent Events (SSE) stream for job progress (viewer+)
router.get('/:jobId/stream', async (req, res) => {
  try {
    const { jobId } = req.params;
    if (!isValidUuid(jobId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid job ID format',
      });
    }

    const job = await AutomationJob.findByIdAndWorkspace(jobId, req.workspaceId);
    if (!job) {
      return res.status(404).json({
        success: false,
        message: 'Job not found',
      });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (event, data) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent('snapshot', job);

    if (TERMINAL_JOB_STATUSES.has(job.status)) {
      writeEvent('job_done', job);
      return res.end();
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 15000);
    heartbeat.unref?.();

    let unsubscribe = () => {};
    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };

    unsubscribe = subscribeToJobEvents(jobId, (envelope) => {
      writeEvent(envelope.eventType, envelope.payload);
      if (
        envelope.eventType === 'job_done' ||
        (envelope.eventType === 'job_update' && TERMINAL_JOB_STATUSES.has(envelope.payload?.status))
      ) {
        cleanup();
        if (!res.writableEnded) res.end();
      }
    });

    req.on('close', cleanup);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        message: 'Failed to stream job events',
        error: err.message,
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

// POST /api/jobs/:jobId/cancel - Cancel remaining queued items in an active job (operator+)
router.post('/:jobId/cancel', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { jobId } = req.params;
    if (!isValidUuid(jobId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid job ID format',
      });
    }

    const job = await AutomationJob.findByIdAndWorkspace(jobId, req.workspaceId);
    if (!job) {
      return res.status(404).json({
        success: false,
        message: 'Job not found',
      });
    }

    if (TERMINAL_JOB_STATUSES.has(job.status)) {
      return res.status(400).json({
        success: false,
        message: `Job is already in terminal state "${job.status}"`,
      });
    }

    const cancelledItems = await requestJobCancellation(jobId, 'Cancelled by user');
    const updatedJob = await AutomationJob.updateJob(jobId, {
      status: 'cancelled',
      phase: 'cancelled',
      skipped_items: (job.skipped_items || 0) + cancelledItems.length,
      finished_at: new Date().toISOString(),
    });

    publishJobEvent(jobId, 'job_update', updatedJob);
    publishJobEvent(jobId, 'job_done', updatedJob);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      action: 'job.cancelled',
      resourceType: 'job',
      resourceId: jobId,
      status: 'warning',
      summary: `Cancelled automation job ${jobId} (${cancelledItems.length} queued item(s) cancelled)`,
      details: { job_id: jobId, cancelled_items: cancelledItems.length },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    const refreshed = await AutomationJob.findByIdAndWorkspace(jobId, req.workspaceId);
    res.json({
      success: true,
      message: `Cancelled ${cancelledItems.length} remaining queued item(s)`,
      job: refreshed || updatedJob,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: 'Failed to cancel job',
      error: err.message,
    });
  }
});

export default router;
