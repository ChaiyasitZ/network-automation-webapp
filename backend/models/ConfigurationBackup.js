import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';

const METADATA_COLUMNS =
  'id, user_id, device_id, backup_name, description, backup_type, config_type, file_size, config_hash, created_by, is_restore_point, tags, created_at, updated_at';

const ALLOWED_SORT_FIELDS = new Set(['created_at', 'backup_name', 'file_size']);

export function formatBackup(row, { includeConfig = true } = {}) {
  if (!row) return null;
  const formatted = {
    id: row.id,
    _id: row.id,
    userId: row.user_id,
    device_id: row.device_id,
    backup_name: row.backup_name,
    description: row.description ?? '',
    backup_type: row.backup_type || 'manual',
    config_type: row.config_type || 'running-config',
    file_size: row.file_size ?? 0,
    config_hash: row.config_hash ?? null,
    created_by: row.created_by || 'system',
    is_restore_point: Boolean(row.is_restore_point),
    tags: Array.isArray(row.tags) ? row.tags : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    created_at: row.created_at,
  };

  if (includeConfig) {
    formatted.running_config = row.running_config ?? null;
    formatted.startup_config = row.startup_config ?? null;
  }

  return formatted;
}

export async function create(data) {
  if (!data.running_config && !data.startup_config) {
    throw new Error('Either running_config or startup_config must be provided');
  }

  const supabase = getSupabaseClient();
  const payload = {
    user_id: data.userId,
    device_id: data.device_id,
    backup_name: data.backup_name,
    description: data.description ?? null,
    running_config: data.running_config ?? null,
    startup_config: data.startup_config ?? null,
    backup_type: data.backup_type || 'manual',
    config_type: data.config_type || 'running-config',
    file_size: data.file_size ?? 0,
    config_hash: data.config_hash ?? null,
    created_by: data.created_by || 'system',
    is_restore_point: Boolean(data.is_restore_point),
    tags: Array.isArray(data.tags) ? data.tags : [],
  };

  let { data: created, error } = await supabase
    .from('configuration_backups')
    .insert(payload)
    .select('*')
    .single();

  if (error && error.code === '23514' && payload.backup_type !== 'manual') {
    console.warn(
      '⚠️ backup_type constraint only allows "manual"; retrying with backup_type="manual". Run backend/supabase/migration_package_b.sql.'
    );
    ({ data: created, error } = await supabase
      .from('configuration_backups')
      .insert({ ...payload, backup_type: 'manual' })
      .select('*')
      .single());
  }

  if (error) throw error;
  return formatBackup(created, { includeConfig: true });
}

export async function findById(id, { includeConfig = true } = {}) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  const columns = includeConfig ? '*' : METADATA_COLUMNS;

  const { data, error } = await supabase
    .from('configuration_backups')
    .select(columns)
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  return formatBackup(data, { includeConfig });
}

export async function findByDevice(deviceId, { limit = 20, offset = 0, includeConfig = false } = {}) {
  if (!isValidUuid(deviceId)) return [];
  const supabase = getSupabaseClient();
  const columns = includeConfig ? '*' : METADATA_COLUMNS;
  const parsedLimit = Math.max(1, parseInt(limit) || 20);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  const { data, error } = await supabase
    .from('configuration_backups')
    .select(columns)
    .eq('device_id', deviceId)
    .order('created_at', { ascending: false })
    .range(parsedOffset, parsedOffset + parsedLimit - 1);

  if (error) throw error;
  return (data || []).map(row => formatBackup(row, { includeConfig }));
}

export async function findByDeviceIds(
  deviceIds,
  {
    deviceId,
    backupType,
    limit = 50,
    offset = 0,
    sortBy = 'created_at',
    sortOrder = 'desc',
  } = {}
) {
  const validDeviceIds = (Array.isArray(deviceIds) ? deviceIds : []).filter(isValidUuid);
  if (validDeviceIds.length === 0) {
    return { backups: [], total: 0 };
  }

  const supabase = getSupabaseClient();
  const parsedLimit = Math.max(1, parseInt(limit) || 50);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);
  const sortField = ALLOWED_SORT_FIELDS.has(sortBy) ? sortBy : 'created_at';
  const ascending = String(sortOrder).toLowerCase() === 'asc';

  let query = supabase
    .from('configuration_backups')
    .select(METADATA_COLUMNS, { count: 'exact' });

  if (deviceId) {
    if (!validDeviceIds.includes(deviceId)) {
      return { backups: [], total: 0 };
    }
    query = query.eq('device_id', deviceId);
  } else {
    query = query.in('device_id', validDeviceIds);
  }

  if (backupType) {
    query = query.eq('backup_type', backupType);
  }

  const { data, count, error } = await query
    .order(sortField, { ascending })
    .range(parsedOffset, parsedOffset + parsedLimit - 1);

  if (error) throw error;
  return {
    backups: (data || []).map(row => formatBackup(row, { includeConfig: false })),
    total: count ?? 0,
  };
}

export async function findDuplicateHash(deviceId, configHash) {
  if (!isValidUuid(deviceId) || !configHash) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_backups')
    .select(METADATA_COLUMNS)
    .eq('device_id', deviceId)
    .eq('config_hash', configHash)
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return formatBackup(data, { includeConfig: false });
}

export async function updateById(id, updates) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_backups')
    .update(updates)
    .eq('id', id)
    .select(METADATA_COLUMNS)
    .maybeSingle();

  if (error) throw error;
  return formatBackup(data, { includeConfig: false });
}

export async function deleteById(id) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('configuration_backups')
    .delete()
    .eq('id', id)
    .select('id, backup_name')
    .maybeSingle();

  if (error) throw error;
  return data;
}

export default {
  formatBackup,
  create,
  findById,
  findByDevice,
  findByDeviceIds,
  findDuplicateHash,
  updateById,
  deleteById,
};
