import Redis from 'ioredis';
import { config } from '../config/config.js';

let primaryClient = null;
const managedClients = new Set();
let warnedUnavailable = false;

export function getRedisUrl() {
  const live = typeof process.env.REDIS_URL === 'string' ? process.env.REDIS_URL.trim() : '';
  return live || config.redis?.url || '';
}

export function isRedisConfigured() {
  if (process.env.NODE_ENV === 'test' && !process.env.REDIS_URL_FORCE_TEST) {
    return false;
  }
  return Boolean(getRedisUrl());
}

/**
 * Create a new ioredis connection (used by BullMQ Queue/Worker/PubSub or dedicated clients).
 * Returns null gracefully when REDIS_URL is not configured.
 */
export function createRedisConnection(overrides = {}) {
  const url = overrides.url || getRedisUrl();
  if (!url) return null;

  const { url: _ignoredUrl, ...redisOpts } = overrides;
  const client = new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
    retryStrategy(times) {
      if (times > 10) return null;
      return Math.min(times * 250, 3000);
    },
    ...redisOpts,
  });

  client.on('error', (err) => {
    if (!warnedUnavailable) {
      warnedUnavailable = true;
      console.warn(`⚠️ Redis connection warning (falling back safely where supported): ${err.message}`);
    }
  });

  client.on('ready', () => {
    warnedUnavailable = false;
  });

  managedClients.add(client);
  return client;
}

/**
 * Return the shared primary Redis client (singleton), or null in local fallback mode.
 */
export function getRedisClient() {
  if (!isRedisConfigured()) return null;
  if (!primaryClient) {
    primaryClient = createRedisConnection();
  }
  return primaryClient;
}

export function isRedisReady(client = primaryClient) {
  return Boolean(client && client.status === 'ready');
}

export async function checkRedisHealth() {
  if (!isRedisConfigured()) {
    return {
      configured: false,
      mode: 'in-memory-fallback',
      ok: true,
    };
  }

  const client = getRedisClient();
  if (!client) {
    return {
      configured: true,
      mode: 'redis',
      ok: false,
      error: 'Redis client unavailable',
    };
  }

  try {
    const pong = await Promise.race([
      client.ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Redis ping timeout')), 2000)),
    ]);
    return {
      configured: true,
      mode: 'redis',
      ok: pong === 'PONG',
    };
  } catch (err) {
    return {
      configured: true,
      mode: 'redis',
      ok: false,
      error: err.message,
    };
  }
}

export async function closeRedisConnections() {
  const clients = Array.from(managedClients);
  managedClients.clear();
  primaryClient = null;

  await Promise.allSettled(
    clients.map(async (client) => {
      try {
        await client.quit();
      } catch {
        try {
          client.disconnect();
        } catch {
          // ignore
        }
      }
    })
  );
}

export default {
  getRedisUrl,
  isRedisConfigured,
  createRedisConnection,
  getRedisClient,
  isRedisReady,
  checkRedisHealth,
  closeRedisConnections,
};
