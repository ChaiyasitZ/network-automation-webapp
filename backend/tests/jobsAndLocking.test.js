import { describe, test, expect, jest, afterEach } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../server.js';
import { config as appConfig } from '../config/config.js';
import { clearUserAuthCache } from '../middleware/auth.js';
import User from '../models/User.js';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import AutomationJob from '../models/AutomationJob.js';
import AuditLog from '../models/AuditLog.js';
import {
  LUA_RELEASE_SCRIPT,
  LUA_RENEW_SCRIPT,
  acquireDeviceLock,
  withDistributedDeviceLock,
} from '../lib/distributedLock.js';
import { getOrSetCache, invalidateCache } from '../lib/cache.js';
import {
  processBatchDeployJob,
  requestJobCancellation,
} from '../workers/automationWorker.js';
import {
  isOutOfBandDrift,
  runNightlyBackupAndDriftCheck,
  runBackupRetentionCleanup,
} from '../queues/scheduledJobs.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Lightweight in-memory Redis mock supporting SET NX PX, GET, DEL, SCAN, and Lua lock scripts.
 */
function createMockRedis() {
  const store = new Map();
  return {
    status: 'ready',
    _store: store,
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt && Date.now() > entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async set(key, value, ...args) {
      let nx = false;
      let ttlMs = null;
      for (let i = 0; i < args.length; i++) {
        const flag = String(args[i]).toUpperCase();
        if (flag === 'NX') nx = true;
        if (flag === 'PX') ttlMs = Number(args[++i]);
        if (flag === 'EX') ttlMs = Number(args[++i]) * 1000;
      }
      const existing = await this.get(key);
      if (nx && existing !== null) {
        return null;
      }
      store.set(key, {
        value: String(value),
        expiresAt: ttlMs ? Date.now() + ttlMs : null,
      });
      return 'OK';
    },
    async del(...keys) {
      let removed = 0;
      for (const k of keys) {
        if (store.delete(k)) removed++;
      }
      return removed;
    },
    async scan(_cursor, _matchFlag, pattern) {
      const prefix = pattern.replace(/\*$/, '');
      const matched = Array.from(store.keys()).filter((k) => k.startsWith(prefix));
      return ['0', matched];
    },
    async eval(script, _numKeys, key, token, newTtl) {
      const current = await this.get(key);
      if (script === LUA_RELEASE_SCRIPT) {
        if (current === token) {
          store.delete(key);
          return 1;
        }
        return 0;
      }
      if (script === LUA_RENEW_SCRIPT) {
        if (current === token) {
          store.set(key, { value: current, expiresAt: Date.now() + Number(newTtl) });
          return 1;
        }
        return 0;
      }
      return 0;
    },
  };
}

describe('Milestone 4 — Distributed Device Lock & Redis Cache', () => {
  test('enforces mutual exclusion via Redis SET NX PX, Lua atomic release, and lock renewal', async () => {
    const mockRedis = createMockRedis();
    const order = [];

    const firstLock = await acquireDeviceLock('dev-100', {
      redisClient: mockRedis,
      ttlMs: 5000,
      autoRenew: false,
    });
    expect(firstLock).not.toBeNull();
    expect(await firstLock.renew(10000)).toBe(true);

    // Concurrent second caller must wait until firstLock is released
    const secondPromise = withDistributedDeviceLock(
      'dev-100',
      async () => {
        order.push('second');
        return 'ok-second';
      },
      { redisClient: mockRedis, retryDelayMs: 15, acquireTimeoutMs: 2000, autoRenew: false }
    );

    await new Promise((r) => setTimeout(r, 40));
    order.push('first-releasing');
    expect(await firstLock.release()).toBe(true);
    // Releasing a second time is idempotent
    expect(await firstLock.release()).toBe(false);

    const res = await secondPromise;
    expect(res).toBe('ok-second');
    expect(order).toEqual(['first-releasing', 'second']);
  });

  test('Lua release script never deletes a lock owned by a different token and times out when held', async () => {
    const mockRedis = createMockRedis();
    const lock = await acquireDeviceLock('dev-locked', {
      redisClient: mockRedis,
      ttlMs: 5000,
      autoRenew: false,
    });

    // Wrong token must NOT delete the key
    const wrongRelease = await mockRedis.eval(LUA_RELEASE_SCRIPT, 1, lock.key, 'wrong-token');
    expect(wrongRelease).toBe(0);
    expect(await mockRedis.get(lock.key)).toBe(lock.token);

    // Second acquire must time out with DEVICE_LOCK_TIMEOUT
    await expect(
      acquireDeviceLock('dev-locked', {
        redisClient: mockRedis,
        acquireTimeoutMs: 60,
        retryDelayMs: 15,
        autoRenew: false,
      })
    ).rejects.toMatchObject({ code: 'DEVICE_LOCK_TIMEOUT' });

    await lock.release();
  });

  test('getOrSetCache and invalidateCache use Redis when available', async () => {
    const mockRedis = createMockRedis();
    let fetchCount = 0;
    const fetcher = async () => {
      fetchCount++;
      return { devices: ['R1', 'R2'] };
    };

    const v1 = await getOrSetCache('devices:ws-test', fetcher, 60, { redisClient: mockRedis });
    const v2 = await getOrSetCache('devices:ws-test', fetcher, 60, { redisClient: mockRedis });
    expect(v1).toEqual({ devices: ['R1', 'R2'] });
    expect(v2).toEqual({ devices: ['R1', 'R2'] });
    expect(fetchCount).toBe(1);

    await invalidateCache('devices:ws-test', { redisClient: mockRedis });
    const v3 = await getOrSetCache('devices:ws-test', fetcher, 60, { redisClient: mockRedis });
    expect(v3).toEqual({ devices: ['R1', 'R2'] });
    expect(fetchCount).toBe(2);
  });
});

describe('Milestone 4 — Canary Rollout, Halt-on-Error & Cancellation (automationWorker.js)', () => {
  afterEach(() => {
    AutomationJob.clearMemoryJobs();
    jest.restoreAllMocks();
  });

  test('Canary strategy with halt_on_error halts immediately if Device 1 fails and skips Devices 2-4', async () => {
    const auditSpy = jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    const job = await AutomationJob.createJobWithItems(
      {
        workspace_id: 'default',
        job_type: 'batch_deploy',
        strategy: 'canary',
        canary_count: 1,
        halt_on_error: true,
      },
      [
        { device_name: 'R1-CANARY', device_ip: '10.1.0.1', phase: 'canary', sequence_order: 0 },
        { device_name: 'R2-ROLL', device_ip: '10.1.0.2', phase: 'rollout', sequence_order: 1 },
        { device_name: 'R3-ROLL', device_ip: '10.1.0.3', phase: 'rollout', sequence_order: 2 },
        { device_name: 'R4-ROLL', device_ip: '10.1.0.4', phase: 'rollout', sequence_order: 3 },
      ]
    );

    const attemptedDevices = [];
    const finalJob = await processBatchDeployJob(
      { jobId: job.id, workspaceId: 'default', userId: null, role: 'operator' },
      {
        deployItemFn: async ({ item }) => {
          attemptedDevices.push(item.device_name);
          if (item.device_name === 'R1-CANARY') {
            return {
              success: false,
              status: 'rolled_back',
              error: 'Post-check OSPF drop detected',
              auto_rollback: { triggered: true, success: true, method: 'configure_revert_now' },
            };
          }
          return { success: true, status: 'deployed', deployment_time: 120 };
        },
      }
    );

    expect(attemptedDevices).toEqual(['R1-CANARY']);
    expect(finalJob.status).toBe('halted');
    expect(finalJob.completed_items).toBe(0);
    expect(finalJob.failed_items).toBe(1);
    expect(finalJob.skipped_items).toBe(3);

    const refreshed = await AutomationJob.findByIdAndWorkspace(job.id, 'default');
    expect(refreshed.items[0].status).toBe('rolled_back');
    expect(refreshed.items.slice(1).every((i) => i.status === 'skipped')).toBe(true);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'job.batch_deploy_halted' })
    );
  });

  test('Canary strategy proceeds to Rollout phase when Canary succeeds', async () => {
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    const job = await AutomationJob.createJobWithItems(
      {
        workspace_id: 'default',
        job_type: 'batch_deploy',
        strategy: 'canary',
        canary_count: 1,
        halt_on_error: true,
      },
      [
        { device_name: 'R1-CANARY', device_ip: '10.1.0.1', phase: 'canary', sequence_order: 0 },
        { device_name: 'R2-ROLL', device_ip: '10.1.0.2', phase: 'rollout', sequence_order: 1 },
        { device_name: 'R3-ROLL', device_ip: '10.1.0.3', phase: 'rollout', sequence_order: 2 },
      ]
    );

    const executionOrder = [];
    const finalJob = await processBatchDeployJob(
      { jobId: job.id, workspaceId: 'default' },
      {
        deployItemFn: async ({ item }) => {
          executionOrder.push(`${item.phase}:${item.device_name}`);
          return { success: true, status: 'deployed', deployment_time: 80 };
        },
      }
    );

    expect(executionOrder[0]).toBe('canary:R1-CANARY');
    expect(executionOrder).toHaveLength(3);
    expect(finalJob.status).toBe('completed');
    expect(finalJob.completed_items).toBe(3);
    expect(finalJob.failed_items).toBe(0);
    expect(finalJob.skipped_items).toBe(0);
  });

  test('requestJobCancellation stops rolling deployment before remaining devices run', async () => {
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    const job = await AutomationJob.createJobWithItems(
      {
        workspace_id: 'default',
        job_type: 'batch_deploy',
        strategy: 'rolling',
        canary_count: 0,
        halt_on_error: false,
      },
      [
        { device_name: 'SW1', phase: 'rollout', sequence_order: 0 },
        { device_name: 'SW2', phase: 'rollout', sequence_order: 1 },
        { device_name: 'SW3', phase: 'rollout', sequence_order: 2 },
      ]
    );

    const executed = [];
    const finalJob = await processBatchDeployJob(
      { jobId: job.id, workspaceId: 'default' },
      {
        deployItemFn: async ({ item }) => {
          executed.push(item.device_name);
          if (item.device_name === 'SW1') {
            await requestJobCancellation(job.id, 'Operator cancelled');
          }
          return { success: true, status: 'deployed', deployment_time: 50 };
        },
      }
    );

    expect(executed).toEqual(['SW1']);
    expect(finalJob.status).toBe('cancelled');
    const refreshed = await AutomationJob.findByIdAndWorkspace(job.id, 'default');
    expect(refreshed.items[1].status).toBe('cancelled');
    expect(refreshed.items[2].status).toBe('cancelled');
  });
});

describe('Milestone 4 — Jobs API & SSE Stream (routes/jobs.js)', () => {
  const viewerId = '11111111-1111-4111-8111-111111111111';
  const operatorId = '22222222-2222-4222-8222-222222222222';
  const device1 = '33333333-3333-4333-8333-333333333331';
  const device2 = '33333333-3333-4333-8333-333333333332';
  const cfg1 = '44444444-4444-4444-8444-444444444441';
  const cfg2 = '44444444-4444-4444-8444-444444444442';

  function signToken(id, role) {
    return jwt.sign({ userId: id, email: `${role}@example.com` }, appConfig.auth.jwtSecret, {
      expiresIn: '1h',
    });
  }

  afterEach(() => {
    clearUserAuthCache();
    AutomationJob.clearMemoryJobs();
    jest.restoreAllMocks();
  });

  test('POST /api/jobs/deploy-batch enforces RBAC, queues canary job (202), and GET /:jobId/stream serves SSE', async () => {
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    // Viewer gets 403
    jest.spyOn(User, 'findById').mockResolvedValue({
      id: viewerId,
      email: 'viewer@example.com',
      isActive: true,
      role: 'viewer',
      workspaceId: 'default',
    });

    const viewerRes = await request(app)
      .post('/api/jobs/deploy-batch')
      .set('Authorization', `Bearer ${signToken(viewerId, 'viewer')}`)
      .send({ configuration_ids: [cfg1, cfg2], strategy: 'canary', canary_count: 1 });
    expect(viewerRes.status).toBe(403);

    // Operator succeeds with 202
    clearUserAuthCache();
    jest.spyOn(User, 'findById').mockResolvedValue({
      id: operatorId,
      email: 'operator@example.com',
      isActive: true,
      role: 'operator',
      workspaceId: 'default',
    });

    jest.spyOn(ConfigurationHistory, 'findOneByWorkspace').mockImplementation(async (id) => ({
      id,
      device_id: id === cfg1 ? device1 : device2,
      status: 'generated',
      approval_status: 'approved',
      generated_config: 'hostname TEST',
    }));
    jest.spyOn(Device, 'findOneByWorkspace').mockImplementation(async (id) => ({
      id,
      name: id === device1 ? 'R1' : 'R2',
      ip_address: id === device1 ? '10.10.0.1' : '10.10.0.2',
      type: 'router',
    }));

    // Create a completed job to test SSE terminal snapshot cleanly without dangling timers
    const completedJob = await AutomationJob.createJobWithItems(
      {
        workspace_id: 'default',
        created_by: operatorId,
        job_type: 'batch_deploy',
        strategy: 'canary',
        canary_count: 1,
        status: 'completed',
        phase: 'completed',
      },
      [{ configuration_id: cfg1, device_id: device1, device_name: 'R1', phase: 'canary', status: 'succeeded' }]
    );

    const getRes = await request(app)
      .get(`/api/jobs/${completedJob.id}`)
      .set('Authorization', `Bearer ${signToken(operatorId, 'operator')}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.job.id).toBe(completedJob.id);

    const sseRes = await request(app)
      .get(`/api/jobs/${completedJob.id}/stream`)
      .set('Authorization', `Bearer ${signToken(operatorId, 'operator')}`);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.text).toContain('event: snapshot');
    expect(sseRes.text).toContain('event: job_done');
  });
});

describe('Milestone 4 — Nightly Backups, Out-of-Band Drift Detection & Retention', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('detects out-of-band CLI drift when config hash changes without an authorized deployment', async () => {
    const hashA = crypto.createHash('sha256').update('hostname R1\ninterface Gi0/0').digest('hex');
    const hashB = crypto.createHash('sha256').update('hostname R1-CHANGED-BY-HAND').digest('hex');
    const hashC = crypto.createHash('sha256').update('hostname R2-AUTHORIZED').digest('hex');
    const prevTime = new Date(Date.now() - 3600_000).toISOString();

    expect(
      isOutOfBandDrift({
        previousBackup: { config_hash: hashA, created_at: prevTime },
        currentHash: hashB,
        recentHistories: [],
      })
    ).toBe(true);

    expect(
      isOutOfBandDrift({
        previousBackup: { config_hash: hashA, created_at: prevTime },
        currentHash: hashC,
        recentHistories: [{ status: 'deployed', deployed_at: Date.now() - 60_000 }],
      })
    ).toBe(false);

    const devices = [
      { id: 'd1', name: 'R1-UNCHANGED', ip_address: '10.1.0.1' },
      { id: 'd2', name: 'R2-AUTHORIZED', ip_address: '10.1.0.2' },
      { id: 'd3', name: 'R3-DRIFTED', ip_address: '10.1.0.3' },
    ];

    const mockSsh = {
      async createFullBackup(dev) {
        if (dev.id === 'd1') return { success: true, runningConfig: 'hostname R1\ninterface Gi0/0' };
        if (dev.id === 'd2') return { success: true, runningConfig: 'hostname R2-AUTHORIZED' };
        return { success: true, runningConfig: 'hostname R1-CHANGED-BY-HAND' };
      },
    };

    jest.spyOn(ConfigurationBackup, 'findByDevice').mockImplementation(async (devId) => [
      { id: `prev-${devId}`, config_hash: hashA, created_at: prevTime },
    ]);
    jest.spyOn(ConfigurationBackup, 'create').mockImplementation(async (data) => ({
      id: `new-${data.device_id}`,
      ...data,
    }));
    jest.spyOn(ConfigurationHistory, 'findByDeviceInWorkspace').mockImplementation(async (devId) => {
      if (devId === 'd2') {
        return [{ status: 'deployed', deployed_at: Date.now() - 120_000 }];
      }
      return [];
    });
    const auditSpy = jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    const summary = await runNightlyBackupAndDriftCheck({
      workspaceId: 'default',
      devices,
      sshService: mockSsh,
    });

    expect(summary.totalDevices).toBe(3);
    expect(summary.unchanged).toBe(1);
    expect(summary.backedUp).toBe(2);
    expect(summary.driftDetected).toBe(1);
    expect(summary.drifts[0].device_name).toBe('R3-DRIFTED');
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'backup.drift_detected',
        status: 'warning',
        deviceId: 'd3',
      })
    );
  });

  test('runBackupRetentionCleanup deletes expired non-restore-point backups with exact 90-day cutoff', async () => {
    const fixedNow = new Date('2026-12-13T02:00:00.000Z').getTime();
    const deleteSpy = jest
      .spyOn(ConfigurationBackup, 'deleteExpiredNonRestorePoints')
      .mockResolvedValue([{ id: 'b1' }, { id: 'b2' }]);
    const auditSpy = jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    const res = await runBackupRetentionCleanup({
      workspaceId: 'default',
      retentionDays: 90,
      now: fixedNow,
    });

    expect(res.deletedCount).toBe(2);
    expect(deleteSpy).toHaveBeenCalledWith(
      new Date(fixedNow - 90 * 86400 * 1000).toISOString(),
      { workspaceId: 'default' }
    );
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'backup.retention_cleanup' })
    );
  });
});

describe('Milestone 4 — SQL Migration & SSH Fingerprint Exclusion Check', () => {
  test('migration_production_m4.sql and schema.sql define automation_jobs tables and sshService preserves hostVerifier: () => true', () => {
    const supabaseDir = path.resolve(__dirname, '../supabase');
    const m4Sql = fs.readFileSync(path.join(supabaseDir, 'migration_production_m4.sql'), 'utf8');
    const schemaSql = fs.readFileSync(path.join(supabaseDir, 'schema.sql'), 'utf8');
    const sshSource = fs.readFileSync(path.resolve(__dirname, '../services/sshService.js'), 'utf8');

    for (const sql of [m4Sql, schemaSql]) {
      expect(sql).toContain('public.automation_jobs');
      expect(sql).toContain('public.automation_job_items');
      expect(sql).toContain('ALTER TABLE public.automation_jobs ENABLE ROW LEVEL SECURITY');
      expect(sql).toContain('ALTER TABLE public.automation_job_items ENABLE ROW LEVEL SECURITY');
    }

    expect(sshSource).toContain('hostVerifier: () => true');
  });
});
