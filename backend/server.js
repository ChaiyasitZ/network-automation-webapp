import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import session from 'express-session';
import { config } from './config/config.js';
import { checkSupabaseHealth } from './lib/supabase.js';
import sshService from './services/sshService.js';
import { requestCorrelationMiddleware } from './utils/logger.js';

// Performance middleware
import { compressionMiddleware, responseTimeMiddleware } from './middleware/performance.js';

// Import routes
import devicesRouter from './routes/devices.js';
import configurationsRouter from './routes/configurations.js';
import backupsRouter from './routes/backups.js';
import authRouter, { passport } from './routes/auth.js';
import auditLogsRouter from './routes/auditLogs.js';

const app = express();

// Request correlation ID for tracing & audit logs
app.use(requestCorrelationMiddleware);

// Security middleware
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);

// Rate limiting
const limiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 1000,
  message: {
    success: false,
    message: 'Too many requests from this IP, please try again later.',
  },
  skip: (req) => req.url.includes('/health'),
});

if (config.server.nodeEnv === 'production') {
  app.use('/api/', limiter);
}

// CORS
app.use(cors(config.cors));

// Response compression & timing
app.use(compressionMiddleware);
app.use(responseTimeMiddleware);

// Body parser
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Session configuration (required for Passport OAuth flow)
app.use(
  session({
    secret: config.auth.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: config.server.nodeEnv === 'production',
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000,
    },
  })
);

// Initialize Passport
app.use(passport.initialize());
app.use(passport.session());

// Health check endpoint
app.get('/api/health', async (req, res) => {
  const health = await checkSupabaseHealth();

  if (health.ok) {
    return res.json({
      success: true,
      message: 'Server is healthy',
      timestamp: new Date().toISOString(),
      version: '2.0.0',
      environment: config.server.nodeEnv,
      database: 'Supabase (PostgreSQL)',
      tablesReady: true,
      auditLogsReady: Boolean(health.auditLogsReady),
    });
  }

  return res.status(503).json({
    success: false,
    message: 'Server is unhealthy',
    database: 'Supabase (PostgreSQL)',
    connected: health.connected,
    tablesReady: health.tablesReady,
    auditLogsReady: Boolean(health.auditLogsReady),
    error: health.error,
  });
});

// API routes
app.use('/api/auth', authRouter);
app.use('/api/devices', devicesRouter);
app.use('/api/configurations', configurationsRouter);
app.use('/api/backups', backupsRouter);
app.use('/api/audit-logs', auditLogsRouter);

// API index endpoint
app.get('/api', (req, res) => {
  res.json({
    success: true,
    message: 'Network Automation API',
    version: '2.0.0',
    endpoints: {
      health: { url: '/api/health', description: 'Server health check' },
      auth: { url: '/api/auth', description: 'Google OAuth & JWT authentication' },
      devices: { url: '/api/devices', description: 'Device management (CRUD & SSH)' },
      configurations: {
        url: '/api/configurations',
        description: 'Gemini AI configuration generation, dry-run diff & SSH deployment',
      },
      backups: { url: '/api/backups', description: 'Configuration backups and restore via SSH' },
      auditLogs: { url: '/api/audit-logs', description: 'Immutable change & access audit trail' },
    },
    protocols: ['SSH'],
    features: [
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
    version: '2.0.0',
    database: 'Supabase (PostgreSQL)',
    llmProvider: config.llm.provider,
    llmModel: config.llm.model,
    llmFallbackModel: config.llm.fallbackModel,
    endpoints: {
      health: '/api/health',
      auth: '/api/auth',
      devices: '/api/devices',
      configurations: '/api/configurations',
      backups: '/api/backups',
      auditLogs: '/api/audit-logs',
    },
    protocols: ['SSH'],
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
      !config.auth.sessionSecret ||
      config.auth.sessionSecret === 'your-session-secret-change-in-production'
    ) {
      console.error('❌ Refusing to start in production with default JWT_SECRET or SESSION_SECRET.');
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
    } else if (health.connected && !health.tablesReady) {
      console.warn('⚠️ Connected to Supabase, but tables are not created yet.');
      console.warn('👉 Run backend/supabase/schema.sql once in Supabase Dashboard -> SQL Editor.');
    } else {
      console.error('❌ Supabase connection check failed:', health.error);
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
