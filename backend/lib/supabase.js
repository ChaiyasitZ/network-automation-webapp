import { createClient } from '@supabase/supabase-js';
import { config } from '../config/config.js';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let supabaseClient = null;

/**
 * Validate standard UUID v1-v5 format
 * @param {string} id
 * @returns {boolean}
 */
export function isValidUuid(id) {
  return typeof id === 'string' && UUID_REGEX.test(id);
}

/**
 * Get singleton Supabase admin client using SUPABASE_SECRET_KEY.
 * Server-side operations use the secret key and never persist client sessions.
 */
export function getSupabaseClient() {
  if (supabaseClient) {
    return supabaseClient;
  }

  const { url, secretKey } = config.supabase;
  if (!url || !secretKey) {
    throw new Error(
      'Supabase is not configured. Please set SUPABASE_URL and SUPABASE_SECRET_KEY in backend/.env'
    );
  }

  supabaseClient = createClient(url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return supabaseClient;
}

/**
 * Check Supabase connectivity and verify required tables exist.
 * @returns {Promise<{ ok: boolean, connected: boolean, tablesReady: boolean, auditLogsReady?: boolean, m1Ready?: boolean, code?: string, error?: string }>}
 */
export async function checkSupabaseHealth() {
  try {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('users')
      .select('id')
      .limit(1);

    if (!error) {
      let auditLogsReady = false;
      let m1Ready = false;

      try {
        const { error: auditErr } = await supabase
          .from('audit_logs')
          .select('id')
          .limit(1);
        auditLogsReady = !auditErr;
      } catch {
        auditLogsReady = false;
      }

      try {
        const { error: m1Err } = await supabase
          .from('refresh_sessions')
          .select('id')
          .limit(1);
        m1Ready = !m1Err;
      } catch {
        m1Ready = false;
      }

      return { ok: true, connected: true, tablesReady: true, auditLogsReady, m1Ready };
    }

    if (
      error.code === 'PGRST205' ||
      error.code === '42P01' ||
      error.message?.includes('schema cache')
    ) {
      return {
        ok: false,
        connected: true,
        tablesReady: false,
        auditLogsReady: false,
        m1Ready: false,
        code: error.code,
        error:
          'Supabase tables not initialized. Please run backend/supabase/schema.sql in Supabase Dashboard -> SQL Editor.',
      };
    }

    return {
      ok: false,
      connected: false,
      tablesReady: false,
      auditLogsReady: false,
      m1Ready: false,
      code: error.code,
      error: error.message || 'Supabase health check failed',
    };
  } catch (err) {
    return {
      ok: false,
      connected: false,
      tablesReady: false,
      auditLogsReady: false,
      m1Ready: false,
      error: err.message,
    };
  }
}

export default {
  UUID_REGEX,
  isValidUuid,
  getSupabaseClient,
  checkSupabaseHealth,
};
