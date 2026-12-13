/**
 * Response Compression and Optimization Middleware
 * Improves API response times through compression and latency logging
 */

import compression from 'compression';

/**
 * Compression middleware configuration
 * Compresses responses > 1KB
 */
export const compressionMiddleware = compression({
  threshold: 1024,
  level: 6,
  filter: (req, res) => {
    if (
      req.headers['x-no-compression'] ||
      req.path?.endsWith('/stream') ||
      req.headers.accept?.includes('text/event-stream') ||
      String(res.getHeader('Content-Type') || '').includes('text/event-stream')
    ) {
      return false;
    }
    return compression.filter(req, res);
  },
});

/**
 * Response time tracking middleware
 * Adds X-Response-Time header and logs slow requests (> 500ms)
 */
export function responseTimeMiddleware(req, res, next) {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const end = process.hrtime.bigint();
    const durationMs = Number(end - start) / 1_000_000;

    if (durationMs > 500) {
      console.warn(`⚠️ Slow request: ${req.method} ${req.path} took ${durationMs.toFixed(2)}ms`);
    }
  });

  const originalSend = res.send;
  res.send = function (body) {
    const end = process.hrtime.bigint();
    const durationMs = Number(end - start) / 1_000_000;
    res.set('X-Response-Time', `${durationMs.toFixed(2)}ms`);
    return originalSend.call(this, body);
  };

  next();
}

export default {
  compressionMiddleware,
  responseTimeMiddleware,
};
