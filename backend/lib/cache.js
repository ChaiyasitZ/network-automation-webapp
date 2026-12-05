/**
 * Backend Performance Optimization Utilities
 * Implements workspace-scoped caching, query optimization, and response compression
 */

import NodeCache from 'node-cache';

const cache = new NodeCache({
  stdTTL: 60,
  checkperiod: 120,
  useClones: false,
  maxKeys: 1000,
});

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

export async function getOrSetCache(key, fetchFn, ttl = 60) {
  const cached = cache.get(key);
  if (cached !== undefined) {
    console.log(`📦 Cache HIT: ${key}`);
    return cached;
  }

  console.log(`🔍 Cache MISS: ${key}`);
  const data = await fetchFn();
  cache.set(key, data, ttl);
  return data;
}

export function invalidateCache(pattern) {
  const keys = cache.keys();
  const matchedKeys = keys.filter((key) => key.startsWith(pattern));
  matchedKeys.forEach((key) => cache.del(key));
  console.log(`🗑️ Cache invalidated: ${matchedKeys.length} keys matching "${pattern}"`);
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
  const stats = cache.getStats();
  return {
    keys: cache.keys().length,
    hits: stats.hits,
    misses: stats.misses,
    hitRate: stats.hits / (stats.hits + stats.misses) || 0,
  };
}

export function clearAllCache() {
  cache.flushAll();
  console.log('🗑️ All cache cleared');
}

export default cache;
