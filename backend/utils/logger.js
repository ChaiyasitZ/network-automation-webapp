import crypto from 'crypto';
import { redactCiscoSecrets } from './crypto.js';

const SENSITIVE_KEYS = new Set([
  'password',
  'enable_password',
  'token',
  'refreshtoken',
  'secret',
  'apikey',
  'authorization',
  'jwt_secret',
  'session_secret',
  'device_encryption_key',
]);

/**
 * Recursively sanitize metadata objects: redact sensitive keys and mask Cisco CLI secrets in strings.
 */
export function sanitizeMeta(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactCiscoSecrets(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMeta(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeMeta(v, depth + 1);
      }
    }
    return out;
  }

  return value;
}

function writeLog(level, message, meta = {}) {
  const safeMessage = typeof message === 'string' ? redactCiscoSecrets(message) : String(message);
  const safeMeta = meta && typeof meta === 'object' ? sanitizeMeta(meta) : {};

  if (process.env.LOG_FORMAT === 'pretty') {
    const metaStr = Object.keys(safeMeta).length ? ` ${JSON.stringify(safeMeta)}` : '';
    const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${safeMessage}${metaStr}`;
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
    return;
  }

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message: safeMessage,
    ...safeMeta,
  };
  const serialized = JSON.stringify(entry);
  if (level === 'error') console.error(serialized);
  else if (level === 'warn') console.warn(serialized);
  else console.log(serialized);
}

export const logger = {
  info: (message, meta) => writeLog('info', message, meta),
  warn: (message, meta) => writeLog('warn', message, meta),
  error: (message, meta) => writeLog('error', message, meta),
  debug: (message, meta) => {
    if (process.env.LOG_LEVEL === 'debug' || process.env.SSH_DEBUG === 'true') {
      writeLog('debug', message, meta);
    }
  },
};

export function requestCorrelationMiddleware(req, res, next) {
  const incomingId = req.headers?.['x-request-id'];
  const requestId =
    typeof incomingId === 'string' && incomingId.trim() ? incomingId.trim() : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function getClientIp(req) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req?.ip || req?.socket?.remoteAddress || '';
}

export default {
  sanitizeMeta,
  logger,
  requestCorrelationMiddleware,
  getClientIp,
};
