import crypto from 'crypto';
import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';
import { config } from '../config/config.js';
import { logger } from '../utils/logger.js';

// In-memory fallback store used in test environments with placeholder Supabase URL
// or when migration_production_m1.sql has not been applied yet.
const memorySessionsByHash = new Map();
let warnedMissingTable = false;

function shouldUseMemoryStore() {
  return (
    process.env.NODE_ENV === 'test' &&
    (!config.supabase.url || config.supabase.url.includes('test-project.supabase.co'))
  );
}

function isMissingRefreshSessionsTableError(error) {
  if (!error) return false;
  return (
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    error.message?.includes('refresh_sessions') ||
    error.message?.includes('schema cache')
  );
}

function warnTableMissingOnce() {
  if (!warnedMissingTable) {
    warnedMissingTable = true;
    logger.warn(
      'refresh_sessions table not initialized yet; falling back to in-memory refresh store. Run backend/supabase/migration_production_m1.sql in Supabase SQL Editor.'
    );
  }
}

export function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function generateRawRefreshToken() {
  return crypto.randomBytes(48).toString('base64url');
}

export function formatSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    token_hash: row.token_hash,
    expires_at: row.expires_at,
    revoked_at: row.revoked_at ?? null,
    ip_address: row.ip_address ?? null,
    user_agent: row.user_agent ?? null,
    created_at: row.created_at,
  };
}

export async function createSession({
  userId,
  rawToken = generateRawRefreshToken(),
  expiresInDays = config.auth.refreshTokenExpiresDays || 30,
  ipAddress = null,
  userAgent = null,
}) {
  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  const record = {
    id: crypto.randomUUID(),
    user_id: userId,
    token_hash: tokenHash,
    expires_at: expiresAtIso,
    revoked_at: null,
    ip_address: ipAddress || null,
    user_agent: userAgent ? String(userAgent).slice(0, 512) : null,
    created_at: nowIso,
  };

  if (shouldUseMemoryStore()) {
    memorySessionsByHash.set(tokenHash, record);
    return { session: formatSession(record), rawToken };
  }

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('refresh_sessions')
      .insert({
        user_id: userId,
        token_hash: tokenHash,
        expires_at: expiresAtIso,
        ip_address: record.ip_address,
        user_agent: record.user_agent,
      })
      .select('*')
      .single();

    if (error) {
      if (isMissingRefreshSessionsTableError(error)) {
        warnTableMissingOnce();
        memorySessionsByHash.set(tokenHash, record);
        return { session: formatSession(record), rawToken };
      }
      throw error;
    }

    return { session: formatSession(data), rawToken };
  } catch (err) {
    if (isMissingRefreshSessionsTableError(err)) {
      warnTableMissingOnce();
      memorySessionsByHash.set(tokenHash, record);
      return { session: formatSession(record), rawToken };
    }
    throw err;
  }
}

export async function findByTokenHash(tokenHash) {
  if (!tokenHash) return null;

  if (shouldUseMemoryStore() || memorySessionsByHash.has(tokenHash)) {
    const mem = memorySessionsByHash.get(tokenHash);
    if (mem) return formatSession(mem);
    if (shouldUseMemoryStore()) return null;
  }

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('refresh_sessions')
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error) {
      if (isMissingRefreshSessionsTableError(error)) {
        warnTableMissingOnce();
        return formatSession(memorySessionsByHash.get(tokenHash) || null);
      }
      throw error;
    }

    return formatSession(data);
  } catch (err) {
    if (isMissingRefreshSessionsTableError(err)) {
      warnTableMissingOnce();
      return formatSession(memorySessionsByHash.get(tokenHash) || null);
    }
    throw err;
  }
}

export async function revokeById(id) {
  if (!id) return null;
  const nowIso = new Date().toISOString();

  for (const [hash, rec] of memorySessionsByHash.entries()) {
    if (rec.id === id) {
      rec.revoked_at = rec.revoked_at || nowIso;
      memorySessionsByHash.set(hash, rec);
      if (shouldUseMemoryStore()) return formatSession(rec);
    }
  }

  if (shouldUseMemoryStore() || !isValidUuid(id)) return null;

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('refresh_sessions')
      .update({ revoked_at: nowIso })
      .eq('id', id)
      .is('revoked_at', null)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingRefreshSessionsTableError(error)) {
        warnTableMissingOnce();
        return null;
      }
      throw error;
    }

    return formatSession(data);
  } catch (err) {
    if (isMissingRefreshSessionsTableError(err)) {
      warnTableMissingOnce();
      return null;
    }
    throw err;
  }
}

export async function revokeByTokenHash(tokenHash) {
  if (!tokenHash) return null;
  const nowIso = new Date().toISOString();

  if (memorySessionsByHash.has(tokenHash)) {
    const rec = memorySessionsByHash.get(tokenHash);
    rec.revoked_at = rec.revoked_at || nowIso;
    memorySessionsByHash.set(tokenHash, rec);
    if (shouldUseMemoryStore()) return formatSession(rec);
  }

  if (shouldUseMemoryStore()) return null;

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('refresh_sessions')
      .update({ revoked_at: nowIso })
      .eq('token_hash', tokenHash)
      .is('revoked_at', null)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingRefreshSessionsTableError(error)) {
        warnTableMissingOnce();
        return null;
      }
      throw error;
    }

    return formatSession(data);
  } catch (err) {
    if (isMissingRefreshSessionsTableError(err)) {
      warnTableMissingOnce();
      return null;
    }
    throw err;
  }
}

export async function revokeAllForUser(userId) {
  if (!userId) return 0;
  const nowIso = new Date().toISOString();
  let revokedCount = 0;

  for (const [hash, rec] of memorySessionsByHash.entries()) {
    if (rec.user_id === userId && !rec.revoked_at) {
      rec.revoked_at = nowIso;
      memorySessionsByHash.set(hash, rec);
      revokedCount += 1;
    }
  }

  if (shouldUseMemoryStore() || !isValidUuid(userId)) {
    return revokedCount;
  }

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('refresh_sessions')
      .update({ revoked_at: nowIso })
      .eq('user_id', userId)
      .is('revoked_at', null)
      .select('id');

    if (error) {
      if (isMissingRefreshSessionsTableError(error)) {
        warnTableMissingOnce();
        return revokedCount;
      }
      throw error;
    }

    return revokedCount + (data?.length || 0);
  } catch (err) {
    if (isMissingRefreshSessionsTableError(err)) {
      warnTableMissingOnce();
      return revokedCount;
    }
    throw err;
  }
}

export function _clearMemoryStore() {
  memorySessionsByHash.clear();
}

export default {
  hashToken,
  generateRawRefreshToken,
  formatSession,
  createSession,
  findByTokenHash,
  revokeById,
  revokeByTokenHash,
  revokeAllForUser,
  _clearMemoryStore,
};
