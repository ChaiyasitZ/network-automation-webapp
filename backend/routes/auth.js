import crypto from 'crypto';
import express from 'express';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { config } from '../config/config.js';
import User from '../models/User.js';
import RefreshSession from '../models/RefreshSession.js';
import AuditLog from '../models/AuditLog.js';
import { getClientIp } from '../utils/logger.js';
import {
  authenticateToken,
  optionalAuth,
  generateToken,
  invalidateUserAuthCache,
  verifyBearerToken,
} from '../middleware/auth.js';

const router = express.Router();

// Short-lived one-time OAuth exchange codes (TTL: 30 seconds)
const EXCHANGE_CODE_TTL_MS = 30 * 1000;
const MAX_EXCHANGE_CODES = 1000;
const exchangeCodeStore = new Map();

function pruneExpiredExchangeCodes() {
  const now = Date.now();
  for (const [code, entry] of exchangeCodeStore.entries()) {
    if (entry.expiresAt <= now) {
      exchangeCodeStore.delete(code);
    }
  }
}

export function issueOneTimeExchangeCode(userId, ttlMs = EXCHANGE_CODE_TTL_MS) {
  pruneExpiredExchangeCodes();
  if (exchangeCodeStore.size >= MAX_EXCHANGE_CODES) {
    const oldestKey = exchangeCodeStore.keys().next().value;
    exchangeCodeStore.delete(oldestKey);
  }
  const code = crypto.randomBytes(32).toString('hex');
  exchangeCodeStore.set(code, {
    userId,
    createdAt: Date.now(),
    expiresAt: Date.now() + ttlMs,
  });
  return code;
}

function consumeOneTimeExchangeCode(code) {
  if (!code || typeof code !== 'string') return null;
  const entry = exchangeCodeStore.get(code);
  if (!entry) return null;
  // Consume immediately so the code can never be replayed
  exchangeCodeStore.delete(code);
  if (entry.expiresAt <= Date.now()) {
    return null;
  }
  return entry;
}

export function _clearExchangeCodes() {
  exchangeCodeStore.clear();
}

export function getAuthPolicy() {
  return {
    requireChangeApproval: Boolean(config.auth.requireChangeApproval),
  };
}

function getRefreshCookieOptions() {
  const isProd = config.server.nodeEnv === 'production';
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/api/auth',
    maxAge: (config.auth.refreshTokenExpiresDays || 30) * 24 * 60 * 60 * 1000,
  };
}

function clearRefreshCookie(res) {
  const isProd = config.server.nodeEnv === 'production';
  res.clearCookie(config.auth.refreshCookieName, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/api/auth',
  });
}

function getOAuthStateCookieOptions() {
  const isProd = config.server.nodeEnv === 'production';
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    signed: true,
    path: '/api/auth',
    maxAge: 10 * 60 * 1000,
  };
}

function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Configure Passport Google Strategy only when credentials are present
if (config.auth.googleClientId && config.auth.googleClientSecret) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: config.auth.googleClientId,
        clientSecret: config.auth.googleClientSecret,
        callbackURL: config.auth.googleCallbackUrl,
        scope: ['profile', 'email'],
      },
      async (accessToken, refreshToken, profile, done) => {
        try {
          const user = await User.findOrCreateFromGoogle(profile);
          return done(null, user);
        } catch (error) {
          console.error('Google OAuth error:', error);
          return done(error, null);
        }
      }
    )
  );
} else {
  console.warn('⚠️ Google OAuth credentials not configured; /api/auth/google disabled.');
}

/**
 * @route   GET /api/auth/google
 * @desc    Initiate Google OAuth login with signed state cookie (no express-session)
 * @access  Public
 */
router.get('/google', (req, res, next) => {
  const state = crypto.randomBytes(24).toString('hex');
  res.cookie(config.auth.oauthStateCookieName, state, getOAuthStateCookieOptions());

  passport.authenticate('google', {
    session: false,
    scope: ['profile', 'email'],
    prompt: 'select_account',
    state,
  })(req, res, next);
});

/**
 * @route   GET /api/auth/google/callback
 * @desc    Google OAuth callback — validates state cookie and redirects with a 30s one-time code
 * @access  Public
 */
router.get('/google/callback', (req, res, next) => {
  const expectedState = req.signedCookies?.[config.auth.oauthStateCookieName];
  const incomingState = typeof req.query.state === 'string' ? req.query.state : '';

  res.clearCookie(config.auth.oauthStateCookieName, {
    httpOnly: true,
    secure: config.server.nodeEnv === 'production',
    sameSite: 'lax',
    path: '/api/auth',
  });

  if (!expectedState || !incomingState || !safeTimingEqual(expectedState, incomingState)) {
    return res.redirect(`${config.auth.frontendUrl}/#/login?error=invalid_oauth_state`);
  }

  passport.authenticate('google', { session: false }, async (err, user) => {
    try {
      if (err) {
        if (err.code === 'EMAIL_DOMAIN_NOT_ALLOWED') {
          await AuditLog.record({
            action: 'auth.login_blocked',
            resourceType: 'user',
            status: 'blocked',
            summary: `Blocked Google OAuth login: ${err.message}`,
            ipAddress: getClientIp(req),
            requestId: req.requestId,
          });
          return res.redirect(`${config.auth.frontendUrl}/#/login?error=email_domain_not_allowed`);
        }
        return res.redirect(`${config.auth.frontendUrl}/#/login?error=auth_failed`);
      }

      if (!user) {
        return res.redirect(`${config.auth.frontendUrl}/#/login?error=auth_failed`);
      }

      if (!user.isActive) {
        await AuditLog.record({
          userId: user.id,
          workspaceId: user.workspaceId,
          action: 'auth.login_blocked',
          resourceType: 'user',
          resourceId: user.id,
          status: 'blocked',
          summary: `Blocked login for deactivated user ${user.email}`,
          ipAddress: getClientIp(req),
          requestId: req.requestId,
        });
        return res.redirect(`${config.auth.frontendUrl}/#/login?error=account_deactivated`);
      }

      const code = issueOneTimeExchangeCode(user.id);
      const redirectUrl = `${config.auth.frontendUrl}/#/auth/callback?code=${encodeURIComponent(code)}`;
      return res.redirect(redirectUrl);
    } catch (callbackErr) {
      console.error('OAuth callback error:', callbackErr);
      return res.redirect(`${config.auth.frontendUrl}/#/login?error=token_generation_failed`);
    }
  })(req, res, next);
});

/**
 * @route   POST /api/auth/exchange
 * @desc    Exchange a 30s one-time OAuth code for a 15m access token + HttpOnly refresh cookie
 * @access  Public (with valid one-time code)
 */
router.post('/exchange', async (req, res) => {
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!code) {
      return res.status(400).json({
        success: false,
        message: 'Authorization code is required',
        code: 'INVALID_EXCHANGE_CODE',
      });
    }

    const entry = consumeOneTimeExchangeCode(code);
    if (!entry) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired authorization code',
        code: 'INVALID_EXCHANGE_CODE',
      });
    }

    const user = await User.findById(entry.userId);
    if (!user || !user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'User not found or deactivated',
        code: 'ACCOUNT_DEACTIVATED',
      });
    }

    const accessToken = generateToken(user);
    const { rawToken } = await RefreshSession.createSession({
      userId: user.id,
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || null,
    });

    res.cookie(config.auth.refreshCookieName, rawToken, getRefreshCookieOptions());

    await AuditLog.record({
      userId: user.id,
      workspaceId: user.workspaceId,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: user.id,
      status: 'success',
      summary: `User ${user.email} signed in (${user.role})`,
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    return res.json({
      success: true,
      token: accessToken,
      user: User.toSafeObject(user),
      policy: getAuthPolicy(),
    });
  } catch (error) {
    console.error('Auth code exchange error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to complete authentication exchange',
    });
  }
});

/**
 * @route   GET /api/auth/me
 * @desc    Get current authenticated user and workspace policy
 * @access  Private
 */
router.get('/me', authenticateToken, (req, res) => {
  res.json({
    success: true,
    user: User.toSafeObject(req.user),
    policy: getAuthPolicy(),
  });
});

/**
 * @route   POST /api/auth/refresh
 * @desc    Rotate HttpOnly refresh session cookie and issue a fresh short-lived access token
 * @access  Public (requires HttpOnly refresh cookie)
 */
router.post('/refresh', async (req, res) => {
  try {
    const rawRefreshToken = req.cookies?.[config.auth.refreshCookieName];

    if (!rawRefreshToken) {
      return res.status(401).json({
        success: false,
        message: 'Refresh session required',
        code: 'NO_REFRESH_SESSION',
      });
    }

    const tokenHash = RefreshSession.hashToken(rawRefreshToken);
    const existingSession = await RefreshSession.findByTokenHash(tokenHash);

    if (!existingSession) {
      clearRefreshCookie(res);
      return res.status(401).json({
        success: false,
        message: 'Invalid refresh session',
        code: 'INVALID_REFRESH_TOKEN',
      });
    }

    // Reuse detection: revoked token presented again -> revoke all active sessions for that user
    if (existingSession.revoked_at) {
      await RefreshSession.revokeAllForUser(existingSession.user_id);
      invalidateUserAuthCache(existingSession.user_id);
      clearRefreshCookie(res);

      await AuditLog.record({
        userId: existingSession.user_id,
        action: 'auth.refresh_reuse_detected',
        resourceType: 'refresh_session',
        resourceId: existingSession.id,
        status: 'blocked',
        summary: 'Detected reuse of a revoked refresh token; revoked all user sessions',
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      return res.status(401).json({
        success: false,
        message: 'Refresh session revoked',
        code: 'REFRESH_TOKEN_REVOKED',
      });
    }

    if (new Date(existingSession.expires_at).getTime() <= Date.now()) {
      await RefreshSession.revokeById(existingSession.id);
      clearRefreshCookie(res);
      return res.status(401).json({
        success: false,
        message: 'Refresh session expired',
        code: 'REFRESH_TOKEN_EXPIRED',
      });
    }

    const user = await User.findById(existingSession.user_id);
    if (!user || !user.isActive) {
      await RefreshSession.revokeAllForUser(existingSession.user_id);
      clearRefreshCookie(res);
      return res.status(401).json({
        success: false,
        message: 'User not found or inactive',
        code: 'ACCOUNT_DEACTIVATED',
      });
    }

    // Rotate refresh token: revoke consumed session and mint a fresh one
    await RefreshSession.revokeById(existingSession.id);
    const { rawToken: nextRefreshToken } = await RefreshSession.createSession({
      userId: user.id,
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || null,
    });

    const newAccessToken = generateToken(user);
    res.cookie(config.auth.refreshCookieName, nextRefreshToken, getRefreshCookieOptions());

    return res.json({
      success: true,
      token: newAccessToken,
      user: User.toSafeObject(user),
      policy: getAuthPolicy(),
    });
  } catch (error) {
    console.error('Token refresh error:', error);
    clearRefreshCookie(res);
    return res.status(401).json({
      success: false,
      message: 'Invalid refresh session',
    });
  }
});

/**
 * @route   POST /api/auth/logout
 * @desc    Revoke current refresh session and clear HttpOnly cookie
 * @access  Public / Private (works even if short-lived access token already expired)
 */
router.post('/logout', optionalAuth, async (req, res) => {
  try {
    const rawRefreshToken = req.cookies?.[config.auth.refreshCookieName];
    let revokedSession = null;

    if (rawRefreshToken) {
      const tokenHash = RefreshSession.hashToken(rawRefreshToken);
      revokedSession = await RefreshSession.revokeByTokenHash(tokenHash);
    }

    clearRefreshCookie(res);

    const actorId = req.userId || revokedSession?.user_id || null;
    if (actorId) {
      await AuditLog.record({
        userId: actorId,
        workspaceId: req.workspaceId || config.auth.defaultWorkspaceId,
        action: 'auth.logout',
        resourceType: 'user',
        resourceId: actorId,
        status: 'success',
        summary: `User ${req.user?.email || actorId} logged out`,
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });
    }

    res.json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    console.error('Logout error:', error);
    clearRefreshCookie(res);
    res.json({
      success: true,
      message: 'Logged out successfully',
    });
  }
});

/**
 * @route   POST /api/auth/logout-all
 * @desc    Revoke all refresh sessions for the authenticated user across all devices
 * @access  Private
 */
router.post('/logout-all', authenticateToken, async (req, res) => {
  try {
    const revokedCount = await RefreshSession.revokeAllForUser(req.userId);
    invalidateUserAuthCache(req.userId);
    clearRefreshCookie(res);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      action: 'auth.logout_all',
      resourceType: 'user',
      resourceId: req.userId,
      status: 'success',
      summary: `Revoked all active sessions (${revokedCount}) for ${req.user?.email || req.userId}`,
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: 'All sessions revoked successfully',
      revokedSessions: revokedCount,
    });
  } catch (error) {
    console.error('Logout-all error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to revoke sessions',
    });
  }
});

/**
 * @route   PUT /api/auth/preferences
 * @desc    Update user preferences
 * @access  Private
 */
router.put('/preferences', authenticateToken, async (req, res) => {
  try {
    const { theme, language, notifications } = req.body;

    const user = await User.updatePreferences(req.userId, {
      theme,
      language,
      notifications,
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    invalidateUserAuthCache(req.userId);

    res.json({
      success: true,
      user: User.toSafeObject(user),
    });
  } catch (error) {
    console.error('Update preferences error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update preferences',
    });
  }
});

/**
 * @route   GET /api/auth/status
 * @desc    Check authentication status (public)
 * @access  Public
 */
router.get('/status', async (req, res) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.json({
      success: true,
      authenticated: false,
    });
  }

  try {
    const { decoded } = await verifyBearerToken(token);
    res.json({
      success: true,
      authenticated: true,
      userId: decoded.userId || decoded.sub,
    });
  } catch {
    res.json({
      success: true,
      authenticated: false,
    });
  }
});

export { passport };
export default router;
