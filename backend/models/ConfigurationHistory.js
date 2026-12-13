import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';
import { encryptBackupConfig, decryptBackupConfig } from '../utils/crypto.js';

let warnedMissingM1Columns = false;

function isMissingColumnError(error, keywords = []) {
  if (!error) return false;
  if (error.code === 'PGRST204' || error.code === '42703') return true;
  return keywords.some((kw) => error.message?.includes(kw));
}

function warnMissingM1Once() {
  if (!warnedMissingM1Columns) {
    warnedMissingM1Columns = true;
    console.warn(
      '⚠️ Milestone 1 columns (workspace_id / approval_*) missing on configuration_histories; using legacy fallback. Run backend/supabase/migration_production_m1.sql.'
    );
  }
}

const TIMESTAMP_FIELDS = ['created_at', 'updated_at', 'deployed_at', 'rolled_back_at'];

function toNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      return Number.isNaN(num) ? null : num;
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  const num = Number(value);
  return Number.isNaN(num) ? null : num;
}

function toIsoTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const ms = toNullableNumber(value);
  if (ms === null) return null;
  return new Date(ms).toISOString();
}

function formatTimestampsPayload(payload, { mode = 'iso' } = {}) {
  const copy = { ...payload };
  for (const field of TIMESTAMP_FIELDS) {
    if (copy[field] !== undefined && copy[field] !== null) {
      copy[field] = mode === 'bigint' ? toNullableNumber(copy[field]) : toIsoTimestamp(copy[field]);
    }
  }
  return copy;
}

function isTimestampTypeMismatchError(error) {
  if (!error) return false;
  return (
    error.code === '22P02' ||
    error.code === '42804' ||
    /invalid input syntax for type (?:bigint|timestamp)/i.test(error.message || '')
  );
}

export function formatConfig(row) {
  if (!row) return null;
  return {
    id: row.id,
    _id: row.id,
    workspaceId: row.workspace_id || 'default',
    userId: row.user_id ?? null,
    device_id: row.device_id,
    prompt: row.prompt,
    generated_config: row.generated_config ?? null,
    deployment_config: row.deployment_config ?? null,
    deployed_config:
      row.deployed_config !== null && row.deployed_config !== undefined
        ? decryptBackupConfig(row.deployed_config)
        : null,
    status: row.status || 'generated',
    approval_status: row.approval_status || 'not_required',
    approved_by: row.approved_by ?? null,
    approved_at: row.approved_at ?? null,
    approval_note: row.approval_note ?? null,
    ai_model: row.ai_model || 'gemini-4-hydrogen',
    config_type: row.config_type || 'cli',
    execution_time: row.execution_time ?? null,
    error_message: row.error_message ?? null,
    user_rating: row.user_rating ?? null,
    feedback_text: row.feedback_text ?? null,
    created_at: toNullableNumber(row.created_at),
    updated_at: toNullableNumber(row.updated_at),
    deployed_at: toNullableNumber(row.deployed_at),
    rolled_back_at: toNullableNumber(row.rolled_back_at),
    rolled_back_by: row.rolled_back_by ?? null,
    rollback_reason: row.rollback_reason ?? null,
    restored_from: row.restored_from ?? null,
    restored_from_config: row.restored_from_config ?? null,
    pre_change_backup_id: row.pre_change_backup_id ?? null,
    rollback_checkpoint: row.rollback_checkpoint ?? null,
    post_check_report: row.post_check_report ?? null,
    validated_before_deploy: Boolean(row.validated_before_deploy),
    deployment_time: row.deployment_time ?? null,
  };
}

export async function create(data) {
  const supabase = getSupabaseClient();
  const now = Date.now();
  let payload = {
    workspace_id: data.workspaceId || 'default',
    user_id: data.userId ?? null,
    device_id: data.device_id,
    prompt: data.prompt,
    generated_config: data.generated_config ?? null,
    deployment_config: data.deployment_config ?? null,
    deployed_config: data.deployed_config ? encryptBackupConfig(data.deployed_config) : null,
    status: data.status || 'generated',
    approval_status: data.approval_status || 'not_required',
    approved_by: data.approved_by ?? null,
    approved_at: data.approved_at ?? null,
    approval_note: data.approval_note ?? null,
    ai_model: data.ai_model || 'gemini-4-hydrogen',
    config_type: data.config_type || 'cli',
    execution_time: data.execution_time ?? null,
    error_message: data.error_message ?? null,
    user_rating: data.user_rating ?? null,
    feedback_text: data.feedback_text ?? null,
    created_at: toIsoTimestamp(data.created_at ?? now),
    updated_at: toIsoTimestamp(data.updated_at ?? now),
    deployed_at: toIsoTimestamp(data.deployed_at),
    rolled_back_at: toIsoTimestamp(data.rolled_back_at),
    rolled_back_by: data.rolled_back_by ?? null,
    rollback_reason: data.rollback_reason ?? null,
    restored_from: data.restored_from ?? null,
    restored_from_config: data.restored_from_config ?? null,
    pre_change_backup_id: data.pre_change_backup_id ?? null,
    rollback_checkpoint: data.rollback_checkpoint ?? null,
    post_check_report: data.post_check_report ?? null,
    validated_before_deploy: Boolean(data.validated_before_deploy),
    deployment_time: data.deployment_time ?? null,
  };

  let { data: created, error } = await supabase
    .from('configuration_histories')
    .insert(payload)
    .select('*')
    .single();

  if (
    error &&
    isMissingColumnError(error, [
      'workspace_id',
      'approval_status',
      'approved_by',
      'approved_at',
      'approval_note',
      'post_check_report',
    ])
  ) {
    warnMissingM1Once();
    const {
      workspace_id: _ws,
      approval_status: _as,
      approved_by: _ab,
      approved_at: _aa,
      approval_note: _an,
      post_check_report: _pcr,
      ...withoutM1
    } = payload;
    payload = withoutM1;
    ({ data: created, error } = await supabase
      .from('configuration_histories')
      .insert(payload)
      .select('*')
      .single());
  }

  if (error && isMissingColumnError(error, ['pre_change_backup_id', 'rollback_checkpoint'])) {
    console.warn(
      '⚠️ Package B columns missing on configuration_histories; retrying insert without pre_change_backup_id/rollback_checkpoint. Run backend/supabase/migration_package_b.sql.'
    );
    const { pre_change_backup_id: _pb, rollback_checkpoint: _rc, ...legacyPayload } = payload;
    ({ data: created, error } = await supabase
      .from('configuration_histories')
      .insert(legacyPayload)
      .select('*')
      .single());
  }

  if (error && isTimestampTypeMismatchError(error)) {
    payload = formatTimestampsPayload(payload, { mode: 'bigint' });
    ({ data: created, error } = await supabase
      .from('configuration_histories')
      .insert(payload)
      .select('*')
      .single());
  }

  if (error) throw error;
  return formatConfig(created);
}

export async function findById(id) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_histories')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  return formatConfig(data);
}

export async function findOneByWorkspace(id, workspaceId = 'default', { status } = {}) {
  if (!isValidUuid(id) || !workspaceId) return null;
  const supabase = getSupabaseClient();

  const buildQuery = (withWorkspace) => {
    let q = supabase.from('configuration_histories').select('*').eq('id', id);
    if (withWorkspace) q = q.eq('workspace_id', workspaceId);
    if (status) q = q.eq('status', status);
    return q.maybeSingle();
  };

  let { data, error } = await buildQuery(true);
  if (error && isMissingColumnError(error, ['workspace_id'])) {
    warnMissingM1Once();
    ({ data, error } = await buildQuery(false));
  }

  if (error) throw error;
  return formatConfig(data);
}

export async function findOneByUser(id, userId, { status } = {}) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();
  let query = supabase
    .from('configuration_histories')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId);

  if (status) {
    query = query.eq('status', status);
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return formatConfig(data);
}

export async function findByDeviceInWorkspace(
  deviceId,
  workspaceId = 'default',
  { limit = 20, offset = 0 } = {}
) {
  if (!isValidUuid(deviceId) || !workspaceId) return [];
  const supabase = getSupabaseClient();
  const parsedLimit = Math.max(1, parseInt(limit) || 20);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  let { data, error } = await supabase
    .from('configuration_histories')
    .select('*')
    .eq('device_id', deviceId)
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .range(parsedOffset, parsedOffset + parsedLimit - 1);

  if (error && isMissingColumnError(error, ['workspace_id'])) {
    warnMissingM1Once();
    ({ data, error } = await supabase
      .from('configuration_histories')
      .select('*')
      .eq('device_id', deviceId)
      .order('created_at', { ascending: false })
      .range(parsedOffset, parsedOffset + parsedLimit - 1));
  }

  if (error) throw error;
  return (data || []).map(formatConfig);
}

export async function findByDevice(deviceId, userId, { limit = 20, offset = 0 } = {}) {
  if (!isValidUuid(deviceId) || !isValidUuid(userId)) return [];
  const supabase = getSupabaseClient();
  const parsedLimit = Math.max(1, parseInt(limit) || 20);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  const { data, error } = await supabase
    .from('configuration_histories')
    .select('*')
    .eq('device_id', deviceId)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .range(parsedOffset, parsedOffset + parsedLimit - 1);

  if (error) throw error;
  return (data || []).map(formatConfig);
}

export async function findAllByWorkspace(
  workspaceId = 'default',
  { status, approvalStatus, limit = 50, offset = 0 } = {}
) {
  if (!workspaceId) return { configurations: [], total: 0 };
  const supabase = getSupabaseClient();
  const parsedLimit = Math.max(1, parseInt(limit) || 50);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  const buildQuery = (withM1Cols) => {
    let q = supabase.from('configuration_histories').select('*', { count: 'exact' });
    if (withM1Cols) q = q.eq('workspace_id', workspaceId);
    if (status) q = q.eq('status', status);
    if (withM1Cols && approvalStatus) q = q.eq('approval_status', approvalStatus);
    return q
      .order('created_at', { ascending: false })
      .range(parsedOffset, parsedOffset + parsedLimit - 1);
  };

  let { data, count, error } = await buildQuery(true);
  if (error && isMissingColumnError(error, ['workspace_id', 'approval_status'])) {
    warnMissingM1Once();
    ({ data, count, error } = await buildQuery(false));
  }

  if (error) throw error;
  return {
    configurations: (data || []).map(formatConfig),
    total: count ?? 0,
  };
}

export async function findAllByUser(userId, { status, limit = 50, offset = 0 } = {}) {
  if (!isValidUuid(userId)) return { configurations: [], total: 0 };
  const supabase = getSupabaseClient();
  const parsedLimit = Math.max(1, parseInt(limit) || 50);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  let query = supabase
    .from('configuration_histories')
    .select('*', { count: 'exact' })
    .eq('user_id', userId);

  if (status) {
    query = query.eq('status', status);
  }

  const { data, count, error } = await query
    .order('created_at', { ascending: false })
    .range(parsedOffset, parsedOffset + parsedLimit - 1);

  if (error) throw error;
  return {
    configurations: (data || []).map(formatConfig),
    total: count ?? 0,
  };
}

export async function findLatestDeployedByDevice(
  deviceId,
  { workspaceId, userId, excludeId } = {}
) {
  if (!isValidUuid(deviceId)) return null;
  const supabase = getSupabaseClient();

  const buildQuery = (withWorkspace) => {
    let q = supabase
      .from('configuration_histories')
      .select('*')
      .eq('device_id', deviceId)
      .eq('status', 'deployed');

    if (withWorkspace && workspaceId) {
      q = q.eq('workspace_id', workspaceId);
    } else if (!workspaceId && userId && isValidUuid(userId)) {
      q = q.eq('user_id', userId);
    }
    if (excludeId && isValidUuid(excludeId)) {
      q = q.neq('id', excludeId);
    }

    return q
      .order('deployed_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(1);
  };

  let { data, error } = await buildQuery(Boolean(workspaceId));
  if (error && workspaceId && isMissingColumnError(error, ['workspace_id'])) {
    warnMissingM1Once();
    ({ data, error } = await buildQuery(false));
  }

  if (error) throw error;
  return data && data.length > 0 ? formatConfig(data[0]) : null;
}

export async function findStatsByDeviceIds(deviceIds) {
  const statsMap = new Map();
  if (!Array.isArray(deviceIds)) return statsMap;
  const validIds = deviceIds.filter(isValidUuid);
  if (validIds.length === 0) return statsMap;

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_histories')
    .select('device_id, status, created_at')
    .in('device_id', validIds);

  if (error) throw error;

  for (const row of data || []) {
    const existing = statsMap.get(row.device_id) || {
      total_configs: 0,
      deployed_configs: 0,
      last_config_date: null,
    };

    existing.total_configs += 1;
    if (row.status === 'deployed') {
      existing.deployed_configs += 1;
    }

    const createdAt = toNullableNumber(row.created_at);
    if (createdAt !== null && (existing.last_config_date === null || createdAt > existing.last_config_date)) {
      existing.last_config_date = createdAt;
    }

    statsMap.set(row.device_id, existing);
  }

  return statsMap;
}

export async function findAnalyticsSinceByWorkspace(workspaceId = 'default', dateThreshold) {
  if (!workspaceId) return [];
  const supabase = getSupabaseClient();
  const isoThreshold = toIsoTimestamp(dateThreshold) || new Date(0).toISOString();
  const numThreshold = toNullableNumber(dateThreshold) || 0;

  let { data, error } = await supabase
    .from('configuration_histories')
    .select('device_id, status, execution_time')
    .eq('workspace_id', workspaceId)
    .gte('created_at', isoThreshold);

  if (error && isTimestampTypeMismatchError(error)) {
    ({ data, error } = await supabase
      .from('configuration_histories')
      .select('device_id, status, execution_time')
      .eq('workspace_id', workspaceId)
      .gte('created_at', numThreshold));
  }

  if (error && isMissingColumnError(error, ['workspace_id'])) {
    warnMissingM1Once();
    ({ data, error } = await supabase
      .from('configuration_histories')
      .select('device_id, status, execution_time')
      .gte('created_at', isoThreshold));
    if (error && isTimestampTypeMismatchError(error)) {
      ({ data, error } = await supabase
        .from('configuration_histories')
        .select('device_id, status, execution_time')
        .gte('created_at', numThreshold));
    }
  }

  if (error) throw error;
  return data || [];
}

export async function findAnalyticsSince(userId, dateThreshold) {
  if (!isValidUuid(userId)) return [];
  const supabase = getSupabaseClient();
  const isoThreshold = toIsoTimestamp(dateThreshold) || new Date(0).toISOString();
  const numThreshold = toNullableNumber(dateThreshold) || 0;

  let { data, error } = await supabase
    .from('configuration_histories')
    .select('device_id, status, execution_time')
    .eq('user_id', userId)
    .gte('created_at', isoThreshold);

  if (error && isTimestampTypeMismatchError(error)) {
    ({ data, error } = await supabase
      .from('configuration_histories')
      .select('device_id, status, execution_time')
      .eq('user_id', userId)
      .gte('created_at', numThreshold));
  }

  if (error) throw error;
  return data || [];
}

function encryptHistoryFields(updates) {
  if (!updates || typeof updates !== 'object') return updates;
  const copy = { ...updates };
  if (copy.deployed_config) {
    copy.deployed_config = encryptBackupConfig(copy.deployed_config);
  }
  return copy;
}

export async function updateById(id, updates) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  let payload = formatTimestampsPayload(
    { ...encryptHistoryFields(updates), updated_at: Date.now() },
    { mode: 'iso' }
  );

  let { data, error } = await supabase
    .from('configuration_histories')
    .update(payload)
    .eq('id', id)
    .select('*')
    .maybeSingle();

  if (
    error &&
    isMissingColumnError(error, [
      'approval_status',
      'approved_by',
      'approved_at',
      'approval_note',
      'workspace_id',
      'post_check_report',
    ])
  ) {
    warnMissingM1Once();
    const {
      workspace_id: _ws,
      approval_status: _as,
      approved_by: _ab,
      approved_at: _aa,
      approval_note: _an,
      post_check_report: _pcr,
      ...withoutM1
    } = payload;
    payload = withoutM1;
    ({ data, error } = await supabase
      .from('configuration_histories')
      .update(payload)
      .eq('id', id)
      .select('*')
      .maybeSingle());
  }

  if (error && isMissingColumnError(error, ['pre_change_backup_id', 'rollback_checkpoint'])) {
    console.warn(
      '⚠️ Package B columns missing on configuration_histories; retrying update without pre_change_backup_id/rollback_checkpoint. Run backend/supabase/migration_package_b.sql.'
    );
    const { pre_change_backup_id: _pb, rollback_checkpoint: _rc, ...legacyPayload } = payload;
    ({ data, error } = await supabase
      .from('configuration_histories')
      .update(legacyPayload)
      .eq('id', id)
      .select('*')
      .maybeSingle());
  }

  if (error && isTimestampTypeMismatchError(error)) {
    payload = formatTimestampsPayload(payload, { mode: 'bigint' });
    ({ data, error } = await supabase
      .from('configuration_histories')
      .update(payload)
      .eq('id', id)
      .select('*')
      .maybeSingle());
  }

  if (error) throw error;
  return formatConfig(data);
}

export async function updateByIdAndWorkspace(id, workspaceId = 'default', updates) {
  if (!isValidUuid(id) || !workspaceId) return null;
  const supabase = getSupabaseClient();
  let payload = formatTimestampsPayload(
    { ...encryptHistoryFields(updates), updated_at: Date.now() },
    { mode: 'iso' }
  );

  let { data, error } = await supabase
    .from('configuration_histories')
    .update(payload)
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .select('*')
    .maybeSingle();

  if (error && isMissingColumnError(error, ['workspace_id', 'post_check_report'])) {
    warnMissingM1Once();
    const { workspace_id: _ws, post_check_report: _pcr, ...fallbackPayload } = payload;
    payload = fallbackPayload;
    ({ data, error } = await supabase
      .from('configuration_histories')
      .update(payload)
      .eq('id', id)
      .select('*')
      .maybeSingle());
  }

  if (error && isTimestampTypeMismatchError(error)) {
    payload = formatTimestampsPayload(payload, { mode: 'bigint' });
    ({ data, error } = await supabase
      .from('configuration_histories')
      .update(payload)
      .eq('id', id)
      .select('*')
      .maybeSingle());
  }

  if (error) throw error;
  return formatConfig(data);
}

export async function updateByIdAndUser(id, userId, updates) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_histories')
    .update({ ...encryptHistoryFields(updates), updated_at: Date.now() })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle();

  if (error) throw error;
  return formatConfig(data);
}

export async function deleteByIdAndWorkspace(id, workspaceId = 'default') {
  if (!isValidUuid(id) || !workspaceId) return null;
  const supabase = getSupabaseClient();

  let { data, error } = await supabase
    .from('configuration_histories')
    .delete()
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .select('id, device_id')
    .maybeSingle();

  if (error && isMissingColumnError(error, ['workspace_id'])) {
    warnMissingM1Once();
    ({ data, error } = await supabase
      .from('configuration_histories')
      .delete()
      .eq('id', id)
      .select('id, device_id')
      .maybeSingle());
  }

  if (error) throw error;
  return data;
}

export async function deleteByIdAndUser(id, userId) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_histories')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id, device_id')
    .maybeSingle();

  if (error) throw error;
  return data;
}

export default {
  formatConfig,
  create,
  findById,
  findOneByWorkspace,
  findOneByUser,
  findByDeviceInWorkspace,
  findByDevice,
  findAllByWorkspace,
  findAllByUser,
  findLatestDeployedByDevice,
  findStatsByDeviceIds,
  findAnalyticsSinceByWorkspace,
  findAnalyticsSince,
  updateById,
  updateByIdAndWorkspace,
  updateByIdAndUser,
  deleteByIdAndWorkspace,
  deleteByIdAndUser,
};
