import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';
import { config } from '../config/config.js';
import { logger, sanitizeMeta } from '../utils/logger.js';
import { redactCiscoSecrets } from '../utils/crypto.js';

let warnedMissingAuditTable = false;

function isMissingAuditTableError(error) {
  if (!error) return false;
  return (
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    error.message?.includes('audit_logs') ||
    error.message?.includes('schema cache')
  );
}

export function formatAuditLog(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    device_id: row.device_id ?? null,
    action: row.action,
    resource_type: row.resource_type,
    resource_id: row.resource_id ?? null,
    status: row.status || 'success',
    summary: row.summary,
    details: row.details || {},
    ip_address: row.ip_address ?? null,
    request_id: row.request_id ?? null,
    created_at: row.created_at,
  };
}

/**
 * Append an immutable audit event and emit a structured log entry.
 * Never throws so auditing cannot break primary operations.
 */
export async function record({
  userId = null,
  deviceId = null,
  action,
  resourceType,
  resourceId = null,
  status = 'success',
  summary,
  details = {},
  ipAddress = null,
  requestId = null,
}) {
  const safeSummary = redactCiscoSecrets(summary || action);
  const safeDetails = sanitizeMeta(details || {});

  const logMeta = {
    action,
    resourceType,
    resourceId: resourceId ? String(resourceId) : null,
    userId: userId ? String(userId) : null,
    deviceId: deviceId ? String(deviceId) : null,
    status,
    requestId,
    ipAddress,
    details: safeDetails,
  };

  if (status === 'blocked' || status === 'failed') {
    logger.warn(safeSummary, logMeta);
  } else {
    logger.info(safeSummary, logMeta);
  }

  // Skip remote Supabase writes during unit tests when using placeholder test URL
  if (
    process.env.NODE_ENV === 'test' &&
    (!config.supabase.url || config.supabase.url.includes('test-project.supabase.co'))
  ) {
    return null;
  }

  try {
    const supabase = getSupabaseClient();
    const payload = {
      user_id: isValidUuid(userId) ? userId : null,
      device_id: isValidUuid(deviceId) ? deviceId : null,
      action,
      resource_type: resourceType,
      resource_id: resourceId ? String(resourceId) : null,
      status,
      summary: safeSummary,
      details: safeDetails,
      ip_address: ipAddress || null,
      request_id: requestId || null,
    };

    const { data, error } = await supabase
      .from('audit_logs')
      .insert(payload)
      .select('*')
      .single();

    if (error) {
      if (isMissingAuditTableError(error)) {
        if (!warnedMissingAuditTable) {
          warnedMissingAuditTable = true;
          logger.warn(
            'audit_logs table not initialized yet. Run backend/supabase/migration_package_b.sql in Supabase SQL Editor.'
          );
        }
        return null;
      }
      logger.warn('Failed to persist audit log entry', { error: error.message });
      return null;
    }

    return formatAuditLog(data);
  } catch (err) {
    logger.warn('Audit log persistence skipped', { error: err.message });
    return null;
  }
}

export async function findAllByUser(
  userId,
  { action, deviceId, status, limit = 50, offset = 0 } = {}
) {
  if (!isValidUuid(userId)) {
    return { logs: [], total: 0, tableReady: true };
  }

  const supabase = getSupabaseClient();
  const parsedLimit = Math.min(200, Math.max(1, parseInt(limit) || 50));
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  let query = supabase
    .from('audit_logs')
    .select('*', { count: 'exact' })
    .eq('user_id', userId);

  if (action) query = query.eq('action', action);
  if (status) query = query.eq('status', status);
  if (deviceId && isValidUuid(deviceId)) query = query.eq('device_id', deviceId);

  const { data, count, error } = await query
    .order('created_at', { ascending: false })
    .range(parsedOffset, parsedOffset + parsedLimit - 1);

  if (error) {
    if (isMissingAuditTableError(error)) {
      return { logs: [], total: 0, tableReady: false };
    }
    throw error;
  }

  return {
    logs: (data || []).map(formatAuditLog),
    total: count ?? 0,
    tableReady: true,
  };
}

export default {
  formatAuditLog,
  record,
  findAllByUser,
};
