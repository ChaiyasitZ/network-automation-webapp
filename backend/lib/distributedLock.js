import crypto from 'crypto';
import { config } from '../config/config.js';
import { getRedisClient, isRedisReady } from './redis.js';

// Atomic compare-and-delete Lua script: only release if lock token matches owner
export const LUA_RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

// Atomic compare-and-pexpire Lua script: only extend TTL if lock token still matches owner
export const LUA_RENEW_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`;

// Local single-node FIFO mutex chains (used when Redis is not configured or unavailable)
const localDeviceLocks = new Map();

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function getLockKey(deviceId) {
  const prefix = config.redis?.keyPrefix || 'netauto:';
  return `${prefix}lock:device:${String(deviceId || 'default')}`;
}

async function withLocalDeviceLock(deviceId, fn) {
  const key = String(deviceId || 'default');
  const prev = localDeviceLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  localDeviceLocks.set(key, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (localDeviceLocks.get(key) === chained) {
      localDeviceLocks.delete(key);
    }
  }
}

/**
 * Acquire a distributed per-device lock via Redis SET NX PX + automatic TTL renewal.
 * Accepts an explicit `redisClient` for unit testing or falls back to the shared Redis client.
 * Returns null if no usable Redis client is available (caller should fall back to local lock).
 */
export async function acquireDeviceLock(
  deviceId,
  {
    ttlMs = config.queue?.deviceLockTtlMs || 120000,
    acquireTimeoutMs = 30000,
    retryDelayMs = 120,
    redisClient = null,
    autoRenew = true,
  } = {}
) {
  const client = redisClient || (isRedisReady() ? getRedisClient() : null);
  if (!client) return null;

  const lockKey = getLockKey(deviceId);
  const token = crypto.randomBytes(16).toString('hex');
  const deadline = Date.now() + acquireTimeoutMs;

  while (true) {
    const acquired = await client.set(lockKey, token, 'PX', ttlMs, 'NX');
    if (acquired === 'OK') {
      let released = false;
      let renewTimer = null;

      if (autoRenew && ttlMs >= 300) {
        const renewEvery = Math.max(100, Math.floor(ttlMs / 3));
        renewTimer = setInterval(() => {
          if (released) return;
          Promise.resolve(client.eval(LUA_RENEW_SCRIPT, 1, lockKey, token, String(ttlMs))).catch(
            () => {
              // Lock may have expired or Redis reconnecting
            }
          );
        }, renewEvery);
        renewTimer.unref?.();
      }

      return {
        key: lockKey,
        token,
        ttlMs,
        async renew(newTtlMs = ttlMs) {
          if (released) return false;
          const res = await client.eval(LUA_RENEW_SCRIPT, 1, lockKey, token, String(newTtlMs));
          return Number(res) === 1;
        },
        async release() {
          if (released) return false;
          released = true;
          if (renewTimer) {
            clearInterval(renewTimer);
            renewTimer = null;
          }
          const res = await client.eval(LUA_RELEASE_SCRIPT, 1, lockKey, token);
          return Number(res) === 1;
        },
      };
    }

    if (Date.now() >= deadline) {
      const err = new Error(
        `Timed out after ${acquireTimeoutMs}ms waiting for distributed lock on device ${deviceId}`
      );
      err.code = 'DEVICE_LOCK_TIMEOUT';
      err.status = 423;
      throw err;
    }

    const jitter = Math.floor(Math.random() * Math.max(10, Math.floor(retryDelayMs * 0.4)));
    await sleep(retryDelayMs + jitter);
  }
}

/**
 * Execute `fn` while holding an exclusive lock for `deviceId`.
 * Uses Redis distributed lock across multi-replica deployments when available,
 * and seamlessly falls back to an in-process FIFO mutex when running locally without Redis.
 */
export async function withDistributedDeviceLock(deviceId, fn, options = {}) {
  const client = options.redisClient || (isRedisReady() ? getRedisClient() : null);

  if (!client) {
    return withLocalDeviceLock(deviceId, fn);
  }

  const lock = await acquireDeviceLock(deviceId, { ...options, redisClient: client });
  if (!lock) {
    return withLocalDeviceLock(deviceId, fn);
  }

  try {
    return await fn(lock);
  } finally {
    try {
      await lock.release();
    } catch (releaseErr) {
      console.warn(`⚠️ Failed to release distributed lock ${lock.key}: ${releaseErr.message}`);
    }
  }
}

export default {
  LUA_RELEASE_SCRIPT,
  LUA_RENEW_SCRIPT,
  acquireDeviceLock,
  withDistributedDeviceLock,
};
