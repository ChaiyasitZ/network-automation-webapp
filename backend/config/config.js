import dotenv from 'dotenv';

dotenv.config();

function parseCsvList(value) {
  if (!value || typeof value !== 'string') return [];
  return value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

const supabaseUrl = process.env.SUPABASE_URL || '';
const nodeEnv = process.env.NODE_ENV || 'development';

const corsOrigins = Array.from(
  new Set(
    process.env.FRONTEND_URL
      ? [
          process.env.FRONTEND_URL,
          ...(process.env.ADDITIONAL_ORIGINS
            ? process.env.ADDITIONAL_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
            : []),
          'http://localhost:5173',
          'http://localhost:3000',
        ]
      : ['http://localhost:5173', 'http://localhost:3000']
  )
);

export const config = {
  // Supabase Configuration
  supabase: {
    url: supabaseUrl,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || '',
    secretKey: process.env.SUPABASE_SECRET_KEY || '',
    jwksUrl:
      process.env.SUPABASE_JWKS_URL ||
      (supabaseUrl ? `${supabaseUrl.replace(/\/+$/, '')}/auth/v1/.well-known/jwks.json` : ''),
  },

  // LLM Configuration (Google Gemini API)
  llm: {
    provider: 'gemini',
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-4-hydrogen',
    fallbackModel: process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite',
    thinkingLevel: process.env.GEMINI_THINKING_LEVEL || 'low',
  },

  // Server Configuration
  server: {
    port: process.env.PORT || 3001,
    nodeEnv,
  },

  // Authentication & RBAC Configuration
  auth: {
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL || 'http://localhost:3001/api/auth/google/callback',
    frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
    jwtSecret: process.env.JWT_SECRET || 'your-super-secret-jwt-key-change-in-production',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '15m',
    refreshTokenExpiresDays: Math.max(
      1,
      parseInt(process.env.REFRESH_TOKEN_EXPIRES_DAYS || '30', 10) || 30
    ),
    cookieSecret:
      process.env.COOKIE_SECRET ||
      process.env.SESSION_SECRET ||
      process.env.JWT_SECRET ||
      'your-cookie-secret-change-in-production',
    refreshCookieName: process.env.REFRESH_COOKIE_NAME || 'netauto_rt',
    oauthStateCookieName: 'netauto_oauth_state',
    allowedEmailDomains: parseCsvList(process.env.ALLOWED_EMAIL_DOMAINS),
    bootstrapAdminEmails: parseCsvList(process.env.BOOTSTRAP_ADMIN_EMAILS),
    defaultNewUserRole:
      process.env.DEFAULT_USER_ROLE || (nodeEnv === 'production' ? 'viewer' : 'operator'),
    defaultWorkspaceId: process.env.DEFAULT_WORKSPACE_ID || 'default',
    requireChangeApproval: process.env.REQUIRE_CHANGE_APPROVAL === 'true',
  },

  // Security Configuration
  security: {
    deviceEncryptionKey: process.env.DEVICE_ENCRYPTION_KEY || '',
    backupEncryptionKey:
      process.env.BACKUP_ENCRYPTION_KEY || process.env.DEVICE_ENCRYPTION_KEY || '',
    allowedDeviceCidrs: parseCsvList(process.env.ALLOWED_DEVICE_CIDRS),
    enableRateLimit:
      process.env.ENABLE_RATE_LIMIT !== undefined
        ? process.env.ENABLE_RATE_LIMIT === 'true'
        : nodeEnv !== 'test',
  },

  // Redis & Async Automation Queue Configuration (Milestone 4)
  redis: {
    url: (process.env.REDIS_URL || '').trim(),
    keyPrefix: process.env.REDIS_KEY_PREFIX || 'netauto:',
  },

  queue: {
    workerConcurrency: Math.max(
      1,
      Math.min(100, parseInt(process.env.WORKER_CONCURRENCY || '10', 10) || 10)
    ),
    deviceLockTtlMs: Math.max(
      5000,
      parseInt(process.env.DEVICE_LOCK_TTL_MS || '120000', 10) || 120000
    ),
    backupCronSchedule: process.env.BACKUP_CRON_SCHEDULE || '0 2 * * *',
    retentionCronSchedule: process.env.RETENTION_CRON_SCHEDULE || '30 3 * * *',
    backupRetentionDays: Math.max(
      1,
      parseInt(process.env.BACKUP_RETENTION_DAYS || '90', 10) || 90
    ),
    enableScheduledJobs:
      process.env.ENABLE_SCHEDULED_JOBS !== undefined
        ? process.env.ENABLE_SCHEDULED_JOBS === 'true'
        : nodeEnv !== 'test',
  },

  // CORS Configuration
  cors: {
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  },
};
