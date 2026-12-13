import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { config } from '../config/config.js';
import { getRedisClient, isRedisConfigured } from '../lib/redis.js';

export function isRateLimitEnabled() {
  if (process.env.ENABLE_RATE_LIMIT === 'true') return true;
  if (process.env.ENABLE_RATE_LIMIT === 'false') return false;
  return config.server.nodeEnv !== 'test';
}

function buildRedisStoreIfConfigured(prefix) {
  if (!isRedisConfigured()) return undefined;
  const client = getRedisClient();
  if (!client) return undefined;

  return new RedisStore({
    prefix: `${config.redis?.keyPrefix || 'netauto:'}rl:${prefix}:`,
    sendCommand: (...args) => client.call(...args),
  });
}

export function createEndpointLimiter({
  windowMs,
  max,
  code = 'RATE_LIMIT_EXCEEDED',
  message = 'Too many requests, please try again later.',
  prefix = code.toLowerCase(),
  skip,
}) {
  const store = buildRedisStoreIfConfigured(prefix);

  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    ...(store ? { store } : {}),
    message: {
      success: false,
      code,
      message,
    },
    skip: (req, res) => {
      if (!isRateLimitEnabled()) return true;
      return typeof skip === 'function' ? Boolean(skip(req, res)) : false;
    },
  });
}

// Baseline global API limiter: 1000 req / 5 min (skips /health)
export const globalApiLimiter = createEndpointLimiter({
  windowMs: 5 * 60 * 1000,
  max: 1000,
  code: 'API_RATE_LIMIT_EXCEEDED',
  prefix: 'global',
  message: 'Too many requests from this IP, please try again later.',
  skip: (req) => req.url.includes('/health'),
});

// Auth exchange & refresh limiter: 20 req / 15 min
export const authLimiter = createEndpointLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  code: 'AUTH_RATE_LIMIT_EXCEEDED',
  prefix: 'auth',
  message: 'Too many authentication attempts. Please wait 15 minutes and try again.',
});

// Gemini AI configuration generation limiter: 30 req / 15 min
export const llmLimiter = createEndpointLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  code: 'LLM_RATE_LIMIT_EXCEEDED',
  prefix: 'llm',
  message: 'Too many AI configuration generation requests. Please slow down and try again shortly.',
});

// Active SSH device actions limiter (apply, backup, restore, SSH connect/test): 30 req / 5 min
export const sshActionLimiter = createEndpointLimiter({
  windowMs: 5 * 60 * 1000,
  max: 30,
  code: 'SSH_RATE_LIMIT_EXCEEDED',
  prefix: 'ssh',
  message: 'Too many SSH device operations in a short window. Please wait a few minutes.',
});

export default {
  isRateLimitEnabled,
  createEndpointLimiter,
  globalApiLimiter,
  authLimiter,
  llmLimiter,
  sshActionLimiter,
};
