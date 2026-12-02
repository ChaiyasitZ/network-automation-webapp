import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';

function toNullableNumber(value) {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isNaN(num) ? null : num;
}

export function formatConfig(row) {
  if (!row) return null;
  return {
    id: row.id,
    _id: row.id,
    userId: row.user_id,
    device_id: row.device_id,
    prompt: row.prompt,
    generated_config: row.generated_config ?? null,
    deployment_config: row.deployment_config ?? null,
    deployed_config: row.deployed_config ?? null,
    status: row.status || 'generated',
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
    validated_before_deploy: Boolean(row.validated_before_deploy),
    deployment_time: row.deployment_time ?? null,
  };
}

export async function create(data) {
  const supabase = getSupabaseClient();
  const now = Date.now();
  const payload = {
    user_id: data.userId,
    device_id: data.device_id,
    prompt: data.prompt,
    generated_config: data.generated_config ?? null,
    deployment_config: data.deployment_config ?? null,
    deployed_config: data.deployed_config ?? null,
    status: data.status || 'generated',
    ai_model: data.ai_model || 'gemini-4-hydrogen',
    config_type: data.config_type || 'cli',
    execution_time: data.execution_time ?? null,
    error_message: data.error_message ?? null,
    user_rating: data.user_rating ?? null,
    feedback_text: data.feedback_text ?? null,
    created_at: data.created_at ?? now,
    updated_at: data.updated_at ?? now,
    deployed_at: data.deployed_at ?? null,
    rolled_back_at: data.rolled_back_at ?? null,
    rolled_back_by: data.rolled_back_by ?? null,
    rollback_reason: data.rollback_reason ?? null,
    restored_from: data.restored_from ?? null,
    restored_from_config: data.restored_from_config ?? null,
    pre_change_backup_id: data.pre_change_backup_id ?? null,
    rollback_checkpoint: data.rollback_checkpoint ?? null,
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
    (error.code === 'PGRST204' ||
      error.code === '42703' ||
      error.message?.includes('pre_change_backup_id') ||
      error.message?.includes('rollback_checkpoint'))
  ) {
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

export async function findLatestDeployedByDevice(deviceId, { userId, excludeId } = {}) {
  if (!isValidUuid(deviceId)) return null;
  const supabase = getSupabaseClient();

  let query = supabase
    .from('configuration_histories')
    .select('*')
    .eq('device_id', deviceId)
    .eq('status', 'deployed');

  if (userId && isValidUuid(userId)) {
    query = query.eq('user_id', userId);
  }
  if (excludeId && isValidUuid(excludeId)) {
    query = query.neq('id', excludeId);
  }

  const { data, error } = await query
    .order('deployed_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(1);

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

export async function findAnalyticsSince(userId, dateThreshold) {
  if (!isValidUuid(userId)) return [];
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_histories')
    .select('device_id, status, execution_time')
    .eq('user_id', userId)
    .gte('created_at', Number(dateThreshold));

  if (error) throw error;
  return data || [];
}

export async function updateById(id, updates) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  const payload = { ...updates, updated_at: Date.now() };

  let { data, error } = await supabase
    .from('configuration_histories')
    .update(payload)
    .eq('id', id)
    .select('*')
    .maybeSingle();

  if (
    error &&
    (error.code === 'PGRST204' ||
      error.code === '42703' ||
      error.message?.includes('pre_change_backup_id') ||
      error.message?.includes('rollback_checkpoint'))
  ) {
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

  if (error) throw error;
  return formatConfig(data);
}

export async function updateByIdAndUser(id, userId, updates) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_histories')
    .update({ ...updates, updated_at: Date.now() })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle();

  if (error) throw error;
  return formatConfig(data);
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
  findOneByUser,
  findByDevice,
  findAllByUser,
  findLatestDeployedByDevice,
  findStatsByDeviceIds,
  findAnalyticsSince,
  updateById,
  updateByIdAndUser,
  deleteByIdAndUser,
};
