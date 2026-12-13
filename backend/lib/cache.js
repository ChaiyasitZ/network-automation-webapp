/**
 * Backend Performance Optimization Utilities
 * Implements workspace-scoped caching backed by Redis (multi-replica) with automatic
 * in-memory NodeCache fallback when REDIS_URL is not configured.
 */

import NodeCache from 'node-cache';
import { config } from '../config/config.js';
import { getRedisClient, isRedisReady } from './redis.js';

const memoryCache = new NodeCache({
  stdTTL: 60,
  checkperiod: 120,
  useClones: false,
  maxKeys: 1000,
});

const redisStats = {
  hits: 0,
  misses: 0,
};

function prefixKey(key) {
  return `${config.redis?.keyPrefix || 'netauto:'}cache:${key}`;
}

function getActiveRedis(overrideClient = null) {
  if (overrideClient) return overrideClient;
  const client = getRedisClient();
  return isRedisReady(client) ? client : null;
}

/**
 * Cache key generators for consistent workspace-scoped key naming
 */
export const CacheKeys = {
  // Device cache keys
  devices: (scopeId) => `devices:${scopeId}`,
  device: (scopeId, deviceId) => `device:${scopeId}:${deviceId}`,
  deviceStats: (scopeId) => `deviceStats:${scopeId}`,

  // Configuration cache keys
  configurations: (scopeId) => `configurations:${scopeId}`,
  configHistory: (scopeId, filter) => `configHistory:${scopeId}:${filter || 'all'}`,
  configAnalytics: (scopeId, days) => `configAnalytics:${scopeId}:${days}`,

  // Backup cache keys
  backups: (scopeId) => `backups:${scopeId}`,
  backupsByDevice: (scopeId, deviceId) => `backups:${scopeId}:${deviceId}`,
};

export async function getOrSetCache(key, fetchFn, ttl = 60, { redisClient = null } = {}) {
  const redis = getActiveRedis(redisClient);
  if (redis) {
    const rKey = prefixKey(key);
    try {
      const raw = await redis.get(rKey);
      if (raw !== null && raw !== undefined) {
        redisStats.hits++;
        console.log(`📦 Redis Cache HIT: ${key}`);
        return JSON.parse(raw);
      }
      redisStats.misses++;
      console.log(`🔍 Redis Cache MISS: ${key}`);
      const data = await fetchFn();
      if (data !== undefined) {
        await redis.set(rKey, JSON.stringify(data), 'EX', Math.max(1, Math.floor(ttl)));
      }
      return data;
    } catch (err) {
      console.warn(`⚠️ Redis cache fallback to local memory for "${key}": ${err.message}`);
    }
  }

  const cached = memoryCache.get(key);
  if (cached !== undefined) {
    console.log(`📦 Cache HIT: ${key}`);
    return cached;
  }

  console.log(`🔍 Cache MISS: ${key}`);
  const data = await fetchFn();
  memoryCache.set(key, data, ttl);
  return data;
}

async function invalidateRedisPattern(redis, pattern) {
  const match = `${prefixKey(pattern)}*`;
  let cursor = '0';
  let deleted = 0;

  do {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', match, 'COUNT', 100);
    cursor = String(nextCursor);
    if (Array.isArray(keys) && keys.length > 0) {
      deleted += await redis.del(...keys);
    }
  } while (cursor !== '0');

  return deleted;
}

export function invalidateCache(pattern, { redisClient = null } = {}) {
  const keys = memoryCache.keys();
  const matchedKeys = keys.filter((key) => key.startsWith(pattern));
  matchedKeys.forEach((key) => memoryCache.del(key));
  console.log(`🗑️ Cache invalidated: ${matchedKeys.length} keys matching "${pattern}"`);

  const redis = getActiveRedis(redisClient);
  if (redis) {
    return invalidateRedisPattern(redis, pattern).catch((err) => {
      console.warn(`⚠️ Redis cache invalidation warning for "${pattern}": ${err.message}`);
      return 0;
    });
  }
  return Promise.resolve(matchedKeys.length);
}

export function invalidateWorkspaceCache(workspaceId) {
  invalidateCache(`devices:${workspaceId}`);
  invalidateCache(`device:${workspaceId}`);
  invalidateCache(`deviceStats:${workspaceId}`);
  invalidateCache(`configurations:${workspaceId}`);
  invalidateCache(`configHistory:${workspaceId}`);
  invalidateCache(`configAnalytics:${workspaceId}`);
  invalidateCache(`backups:${workspaceId}`);
}

// Backward-compatible alias
export const invalidateUserCache = invalidateWorkspaceCache;

export function getCacheStats() {
  const stats = memoryCache.getStats();
  const usingRedis = Boolean(getActiveRedis());
  const hits = usingRedis ? redisStats.hits : stats.hits;
  const misses = usingRedis ? redisStats.misses : stats.misses;
  return {
    backend: usingRedis ? 'redis' : 'memory',
    keys: memoryCache.keys().length,
    hits,
    misses,
    hitRate: hits / (hits + misses) || 0,
  };
}

export function clearAllCache() {
  memoryCache.flushAll();
  console.log('🗑️ All cache cleared');
}

export default memoryCache;
