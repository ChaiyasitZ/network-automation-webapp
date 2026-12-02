import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config/config.js';
import User from '../models/User.js';

/**
 * In-memory user cache to avoid hitting Supabase on every authenticated request.
 * TTL: 60 seconds — balances freshness with performance.
 */
const userCache = new Map();
const USER_CACHE_TTL = 60 * 1000;

/**
 * In-memory JWKS cache for optional Supabase Auth JWT verification via SUPABASE_JWKS_URL.
 * TTL: 10 minutes.
 */
const jwksCache = {
  keys: [],
  fetchedAt: 0,
};
const JWKS_CACHE_TTL = 10 * 60 * 1000;

function getCachedUser(userId) {
  const entry = userCache.get(userId);
  if (entry && Date.now() - entry.timestamp < USER_CACHE_TTL) {
    return entry.user;
  }
  if (entry) userCache.delete(userId);
  return null;
}

function setCachedUser(userId, user) {
  userCache.set(userId, { user, timestamp: Date.now() });
  if (userCache.size > 500) {
    const oldestKey = userCache.keys().next().value;
    userCache.delete(oldestKey);
  }
}

/** Invalidate cached user (call on profile update, deactivation, etc.) */
export function invalidateUserAuthCache(userId) {
  userCache.delete(userId?.toString());
}

async function getJwksKeys() {
  if (!config.supabase.jwksUrl) {
    return [];
  }
  if (jwksCache.keys.length > 0 && Date.now() - jwksCache.fetchedAt < JWKS_CACHE_TTL) {
    return jwksCache.keys;
  }

  const response = await fetch(config.supabase.jwksUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch Supabase JWKS: HTTP ${response.status}`);
  }
  const payload = await response.json();
  jwksCache.keys = Array.isArray(payload?.keys) ? payload.keys : [];
  jwksCache.fetchedAt = Date.now();
  return jwksCache.keys;
}

/**
 * Verify either an application HS256 JWT or a Supabase Auth asymmetric JWT (via SUPABASE_JWKS_URL).
 * @param {string} token
 * @returns {Promise<{ source: 'app' | 'supabase', decoded: Object }>}
 */
export async function verifyBearerToken(token) {
  const decodedComplete = jwt.decode(token, { complete: true });
  const header = decodedComplete?.header || {};

  if (!header.kid || header.alg === 'HS256') {
    const decoded = jwt.verify(token, config.auth.jwtSecret);
    return { source: 'app', decoded };
  }

  if (!config.supabase.jwksUrl) {
    const err = new Error('Invalid token');
    err.name = 'JsonWebTokenError';
    throw err;
  }

  let keys = await getJwksKeys();
  let jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) {
    // Refresh once on unknown kid (key rotation)
    jwksCache.fetchedAt = 0;
    keys = await getJwksKeys();
    jwk = keys.find(k => k.kid === header.kid);
  }

  if (!jwk) {
    const err = new Error('Invalid token');
    err.name = 'JsonWebTokenError';
    throw err;
  }

  const pem = crypto.createPublicKey({ key: jwk, format: 'jwk' }).export({
    type: 'spki',
    format: 'pem',
  });
  const alg = jwk.alg || header.alg || 'ES256';
  const decoded = jwt.verify(token, pem, { algorithms: [alg] });
  return { source: 'supabase', decoded };
}

async function resolveUserFromToken(verification) {
  const { source, decoded } = verification;
  if (source === 'supabase') {
    const cacheKey = `sb:${decoded.sub}`;
    let user = getCachedUser(cacheKey);
    if (!user) {
      user = await User.findOrCreateFromSupabaseJwt(decoded);
      if (user) {
        setCachedUser(cacheKey, user);
        setCachedUser(user.id, user);
      }
    }
    return user;
  }

  let user = getCachedUser(decoded.userId);
  if (!user) {
    user = await User.findById(decoded.userId);
    if (user) {
      setCachedUser(decoded.userId, user);
    }
  }
  return user;
}

/**
 * Middleware to verify JWT token and attach user to request
 */
export const authenticateToken = async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Access token required',
      });
    }

    const verification = await verifyBearerToken(token);
    const user = await resolveUserFromToken(verification);

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found',
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Account is deactivated',
      });
    }

    req.user = user;
    req.userId = user.id;

    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        message: 'Token expired',
        code: 'TOKEN_EXPIRED',
      });
    }

    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        success: false,
        message: 'Invalid token',
      });
    }

    console.error('Auth middleware error:', error);
    return res.status(500).json({
      success: false,
      message: 'Authentication error',
    });
  }
};

/**
 * Optional authentication - doesn't fail if no token, just doesn't attach user
 */
export const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token) {
      const verification = await verifyBearerToken(token);
      const user = await resolveUserFromToken(verification);

      if (user && user.isActive) {
        req.user = user;
        req.userId = user.id;
      }
    }

    next();
  } catch {
    next();
  }
};

/**
 * Middleware to check if user has admin role
 */
export const requireAdmin = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required',
    });
  }

  if (req.user.role !== 'admin') {
    return res.status(403).json({
      success: false,
      message: 'Admin access required',
    });
  }

  next();
};

/**
 * Generate JWT token for user
 */
export const generateToken = (user) => {
  const userId = user.id || user._id;
  return jwt.sign(
    {
      userId,
      email: user.email,
      role: user.role,
    },
    config.auth.jwtSecret,
    { expiresIn: config.auth.jwtExpiresIn || '7d' }
  );
};

/**
 * Generate refresh token for user
 */
export const generateRefreshToken = (user) => {
  const userId = user.id || user._id;
  return jwt.sign(
    { userId, type: 'refresh' },
    config.auth.jwtSecret,
    { expiresIn: '30d' }
  );
};

export default {
  authenticateToken,
  optionalAuth,
  requireAdmin,
  generateToken,
  generateRefreshToken,
  invalidateUserAuthCache,
  verifyBearerToken,
};
