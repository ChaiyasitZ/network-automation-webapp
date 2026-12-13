import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config/config.js';
import { checkSupabaseHealth } from './lib/supabase.js';
import { checkRedisHealth, closeRedisConnections } from './lib/redis.js';
import { closeAutomationQueue, getQueueMetrics } from './queues/automationQueue.js';
import { startAutomationWorker, stopAutomationWorker } from './workers/automationWorker.js';
import { registerScheduledJobs } from './queues/scheduledJobs.js';
import sshService from './services/sshService.js';
import { requestCorrelationMiddleware } from './utils/logger.js';
import {
  globalApiLimiter,
  authLimiter,
  llmLimiter,
  sshActionLimiter,
} from './middleware/rateLimiters.js';

// Performance middleware
import { compressionMiddleware, responseTimeMiddleware } from './middleware/performance.js';

// Import routes
import devicesRouter from './routes/devices.js';
import configurationsRouter from './routes/configurations.js';
import backupsRouter from './routes/backups.js';
import authRouter, { passport } from './routes/auth.js';
import auditLogsRouter from './routes/auditLogs.js';
import usersRouter from './routes/users.js';
import templatesRouter from './routes/templates.js';
import jobsRouter from './routes/jobs.js';

const app = express();

// Request correlation ID for tracing & audit logs
app.use(requestCorrelationMiddleware);

// Security middleware — strict Content Security Policy (fonts are self-hosted)
const cspConnectSrc = ["'self'"];
if (config.supabase.url) {
  cspConnectSrc.push(config.supabase.url);
}

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'", 'data:'],
        imgSrc: ["'self'", 'data:', 'https://lh3.googleusercontent.com'],
        connectSrc: cspConnectSrc,
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

// Baseline + granular endpoint rate limiters (active in dev & prod; toggled via ENABLE_RATE_LIMIT)
app.use('/api/', globalApiLimiter);
app.use('/api/auth/refresh', authLimiter);
app.use('/api/auth/exchange', authLimiter);
app.use('/api/configurations/generate', llmLimiter);
app.use('/api/configurations/generate-multi', llmLimiter);
app.use('/api/templates/generate-ai', llmLimiter);
app.post('/api/configurations/apply', sshActionLimiter);
app.post('/api/configurations/apply-multi', sshActionLimiter);
app.post('/api/backups', sshActionLimiter);
app.post('/api/backups/custom', sshActionLimiter);
app.post('/api/backups/:id/restore', sshActionLimiter);
app.post('/api/devices/:id/test', sshActionLimiter);
app.post('/api/devices/:id/ssh/connect', sshActionLimiter);
app.post('/api/devices/:id/ssh/disconnect', sshActionLimiter);

// CORS (with credentials for HttpOnly refresh cookie)
app.use(cors(config.cors));

// Response compression & timing
app.use(compressionMiddleware);
app.use(responseTimeMiddleware);

// Body & signed cookie parsers (stateless — no express-session MemoryStore)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(config.auth.cookieSecret));

// Initialize stateless Passport (OAuth state verified via signed cookie)
app.use(passport.initialize());

// Health check endpoint
app.get('/api/health', async (req, res) => {
  const [health, redisHealth, queue] = await Promise.all([
    checkSupabaseHealth(),
    checkRedisHealth(),
    getQueueMetrics(),
  ]);

  if (health.ok) {
    return res.json({
      success: true,
      message: 'Server is healthy',
      timestamp: new Date().toISOString(),
      version: '2.2.0',
      environment: config.server.nodeEnv,
      database: 'Supabase (PostgreSQL)',
      tablesReady: true,
      auditLogsReady: Boolean(health.auditLogsReady),
      m1Ready: Boolean(health.m1Ready),
      redis: redisHealth,
      queue,
    });
  }

  return res.status(503).json({
    success: false,
    message: 'Server is unhealthy',
    database: 'Supabase (PostgreSQL)',
    connected: health.connected,
    tablesReady: health.tablesReady,
    auditLogsReady: Boolean(health.auditLogsReady),
    m1Ready: Boolean(health.m1Ready),
    redis: redisHealth,
    queue,
    error: health.error,
  });
});

// API routes
app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/devices', devicesRouter);
app.use('/api/configurations', configurationsRouter);
app.use('/api/backups', backupsRouter);
app.use('/api/audit-logs', auditLogsRouter);
app.use('/api/templates', templatesRouter);
app.use('/api/jobs', jobsRouter);

// API index endpoint
app.get('/api', (req, res) => {
  res.json({
    success: true,
    message: 'Network Automation API',
    version: '2.1.0',
    endpoints: {
      health: { url: '/api/health', description: 'Server health check' },
      auth: { url: '/api/auth', description: 'Google OAuth (one-time code), JWT & HttpOnly cookie auth' },
      users: { url: '/api/users', description: 'Admin team & RBAC user management' },
      devices: { url: '/api/devices', description: 'Team device management (CRUD & SSH)' },
      configurations: {
        url: '/api/configurations',
        description: 'Gemini AI configuration generation, dry-run diff, approval & SSH deployment',
      },
      backups: { url: '/api/backups', description: 'Configuration backups and restore via SSH' },
      templates: { url: '/api/templates', description: 'Idempotent Cisco Golden Config Templates & Template-Guided AI' },
      jobs: { url: '/api/jobs', description: 'Async batch deployments (Canary/Rolling/Parallel), SSE streaming & scheduled jobs' },
      auditLogs: { url: '/api/audit-logs', description: 'Append-only change & access audit trail' },
    },
    protocols: ['SSH', 'RESTCONF'],
    features: [
      'Team Workspace RBAC (viewer / operator / approver / admin)',
      'Stateless HttpOnly Refresh Token Rotation',
      'Google Gemini AI Configuration Generation',
      'Direct Local SSH Session Reuse',
      'Configuration Backups & Restore',
      'Configuration History & Rollback',
    ],
  });
});

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    success: true,
    message: 'Local Network Automation API with Google Gemini AI',
    version: '2.1.0',
    database: 'Supabase (PostgreSQL)',
    llmProvider: config.llm.provider,
    llmModel: config.llm.model,
    llmFallbackModel: config.llm.fallbackModel,
    endpoints: {
      health: '/api/health',
      auth: '/api/auth',
      users: '/api/users',
      devices: '/api/devices',
      configurations: '/api/configurations',
      backups: '/api/backups',
      templates: '/api/templates',
      jobs: '/api/jobs',
      auditLogs: '/api/audit-logs',
    },
    protocols: ['SSH', 'RESTCONF'],
    vendors: ['Cisco'],
  });
});

// Error handling middleware
app.use((err, req, res, _next) => {
  console.error('❌ Unhandled error:', err);

  res.status(err.status || 500).json({
    success: false,
    message:
      config.server.nodeEnv === 'production' ? 'Internal server error' : err.message,
    ...(config.server.nodeEnv !== 'production' && { stack: err.stack }),
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Endpoint not found',
    path: req.originalUrl,
  });
});

// Graceful shutdown
async function gracefulShutdown(signal) {
  console.log(`🛑 ${signal} received, shutting down gracefully`);
  try {
    await stopAutomationWorker();
    await closeAutomationQueue();
    await closeRedisConnections();
    sshService.disconnectAll?.();
    sshService.shutdown?.();
    console.log('✅ Cleanup complete');
    process.exit(0);
  } catch (error) {
    console.error('❌ Error during shutdown:', error);
    process.exit(1);
  }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

const PORT = config.server.port || 3001;

if (process.env.NODE_ENV !== 'test') {
  if (config.server.nodeEnv === 'production') {
    if (
      !config.auth.jwtSecret ||
      config.auth.jwtSecret === 'your-super-secret-jwt-key-change-in-production' ||
      !config.auth.cookieSecret ||
      config.auth.cookieSecret === 'your-cookie-secret-change-in-production' ||
      config.auth.cookieSecret === 'your-session-secret-change-in-production'
    ) {
      console.error('❌ Refusing to start in production with default JWT_SECRET or COOKIE_SECRET.');
      process.exit(1);
    }
    if (!config.security?.deviceEncryptionKey) {
      console.error('❌ Refusing to start in production without DEVICE_ENCRYPTION_KEY.');
      process.exit(1);
    }
  }

  checkSupabaseHealth().then((health) => {
    if (health.ok) {
      console.log('🗄️ Connected to Supabase (PostgreSQL)');
      if (!health.m1Ready) {
        console.warn('⚠️ Milestone 1 tables/columns not initialized yet.');
        console.warn('👉 Run backend/supabase/migration_production_m1.sql once in Supabase Dashboard -> SQL Editor.');
      }
    } else if (health.connected && !health.tablesReady) {
      console.warn('⚠️ Connected to Supabase, but tables are not created yet.');
      console.warn('👉 Run backend/supabase/schema.sql once in Supabase Dashboard -> SQL Editor.');
    } else {
      console.error('❌ Supabase connection check failed:', health.error);
    }

    if (process.env.DISABLE_INLINE_WORKER !== 'true') {
      startAutomationWorker();
      registerScheduledJobs().catch((err) => {
        console.warn(`⚠️ Scheduled jobs registration skipped: ${err.message}`);
      });
    }

    app.listen(PORT, () => {
      console.log(`🚀 Network Automation API server running on http://localhost:${PORT}`);
      console.log(`🌍 Environment: ${config.server.nodeEnv}`);
      console.log(`🤖 LLM Provider: ${config.llm.provider}`);
      console.log(
        `🧠 Gemini Model: ${config.llm.model} (fallback: ${config.llm.fallbackModel}, thinking: ${config.llm.thinkingLevel})`
      );
      console.log(`🔗 Frontend URL: ${config.auth.frontendUrl}`);
      console.log(`🔌 SSH Mode: Direct local SSH`);
    });
  });
}

export default app;
