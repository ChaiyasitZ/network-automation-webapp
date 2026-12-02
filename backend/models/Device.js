import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';
import { encryptSecret, decryptSecret } from '../utils/crypto.js';

export function normalizeLayer(type, layer) {
  if (type === 'switch') {
    return layer === 'layer-2' || layer === 'layer-3' ? layer : 'layer-2';
  }
  return null;
}

export function formatDevice(row) {
  if (!row) return null;
  return {
    id: row.id,
    _id: row.id,
    userId: row.user_id,
    name: row.name,
    type: row.type,
    layer: row.layer ?? undefined,
    ip_address: row.ip_address,
    ssh_port: row.ssh_port ?? 22,
    username: row.username,
    password: decryptSecret(row.password),
    enable_password: row.enable_password ? decryptSecret(row.enable_password) : undefined,
    description: row.description ?? '',
    location: row.location ?? '',
    model: row.model ?? '',
    vendor: row.vendor || 'cisco',
    status: row.status || 'inactive',
    ssh_status: row.ssh_status || 'disconnected',
    ssh_connected_at: row.ssh_connected_at ?? null,
    ssh_session_id: row.ssh_session_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function stripSecrets(device) {
  if (!device) return null;
  const { password: _pw, enable_password: _epw, ...safe } = device;
  return safe;
}

export async function findById(id) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('devices')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  return formatDevice(data);
}

export async function findOneByUser(id, userId) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('devices')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw error;
  return formatDevice(data);
}

export async function findAllByUser(userId, { status, type, limit = 50, offset = 0 } = {}) {
  if (!isValidUuid(userId)) return { devices: [], total: 0 };
  const supabase = getSupabaseClient();
  const parsedLimit = Math.max(1, parseInt(limit) || 50);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  let query = supabase
    .from('devices')
    .select('*', { count: 'exact' })
    .eq('user_id', userId);

  if (status) query = query.eq('status', status);
  if (type) query = query.eq('type', type);

  const { data, count, error } = await query
    .order('created_at', { ascending: false })
    .range(parsedOffset, parsedOffset + parsedLimit - 1);

  if (error) throw error;
  return {
    devices: (data || []).map(formatDevice),
    total: count ?? 0,
  };
}

export async function findAllSimpleByUser(userId) {
  if (!isValidUuid(userId)) return [];
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('devices')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data || []).map(formatDevice);
}

export async function findByIdsForUser(ids, userId) {
  if (!isValidUuid(userId) || !Array.isArray(ids)) return [];
  const validIds = ids.filter(isValidUuid);
  if (validIds.length === 0) return [];

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('devices')
    .select('*')
    .eq('user_id', userId)
    .in('id', validIds);

  if (error) throw error;
  return (data || []).map(formatDevice);
}

export async function findDuplicateIp(userId, ipAddress, excludeId = null) {
  if (!isValidUuid(userId) || !ipAddress) return null;
  const supabase = getSupabaseClient();
  let query = supabase
    .from('devices')
    .select('id, name, ip_address')
    .eq('user_id', userId)
    .eq('ip_address', ipAddress);

  if (excludeId && isValidUuid(excludeId)) {
    query = query.neq('id', excludeId);
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

export async function findDuplicateName(userId, name, excludeId = null) {
  if (!isValidUuid(userId) || !name) return null;
  const supabase = getSupabaseClient();
  let query = supabase
    .from('devices')
    .select('id, name, ip_address')
    .eq('user_id', userId)
    .eq('name', name);

  if (excludeId && isValidUuid(excludeId)) {
    query = query.neq('id', excludeId);
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

export async function create(data) {
  const supabase = getSupabaseClient();
  const payload = {
    user_id: data.userId,
    name: data.name,
    type: data.type,
    layer: normalizeLayer(data.type, data.layer),
    ip_address: data.ip_address,
    ssh_port: data.ssh_port ?? 22,
    username: data.username,
    password: encryptSecret(data.password),
    enable_password: data.enable_password ? encryptSecret(data.enable_password) : null,
    description: data.description ?? null,
    location: data.location ?? null,
    model: data.model ?? null,
    vendor: data.vendor || 'cisco',
    status: data.status || 'inactive',
    ssh_status: data.ssh_status || 'disconnected',
  };

  const { data: created, error } = await supabase
    .from('devices')
    .insert(payload)
    .select('*')
    .single();

  if (error) throw error;
  return formatDevice(created);
}

export async function updateByIdAndUser(id, userId, updates) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();

  const dbUpdates = {};
  const directFields = [
    'name',
    'type',
    'ip_address',
    'ssh_port',
    'username',
    'password',
    'enable_password',
    'description',
    'location',
    'model',
    'vendor',
    'status',
    'ssh_status',
    'ssh_connected_at',
    'ssh_session_id',
  ];

  for (const field of directFields) {
    if (updates[field] !== undefined) {
      if (field === 'password') {
        if (updates.password) {
          dbUpdates.password = encryptSecret(updates.password);
        }
      } else if (field === 'enable_password') {
        dbUpdates.enable_password = updates.enable_password
          ? encryptSecret(updates.enable_password)
          : null;
      } else {
        dbUpdates[field] = updates[field];
      }
    }
  }

  if (updates.type !== undefined) {
    dbUpdates.layer = normalizeLayer(updates.type, updates.layer);
  } else if (updates.layer !== undefined) {
    dbUpdates.layer = updates.layer || null;
  }

  const { data, error } = await supabase
    .from('devices')
    .update(dbUpdates)
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle();

  if (error) throw error;
  return formatDevice(data);
}

export async function deleteByIdAndUser(id, userId) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('devices')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id, name')
    .maybeSingle();

  if (error) throw error;
  return data;
}

export async function getSummaryStats(userId) {
  const emptyStats = {
    total_devices: 0,
    active_devices: 0,
    inactive_devices: 0,
    maintenance_devices: 0,
    error_devices: 0,
    routers: 0,
    switches: 0,
    firewalls: 0,
  };

  if (!isValidUuid(userId)) return emptyStats;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('devices')
    .select('status, type')
    .eq('user_id', userId);

  if (error) throw error;

  return (data || []).reduce((acc, d) => {
    acc.total_devices += 1;
    if (d.status === 'active') acc.active_devices += 1;
    else if (d.status === 'inactive') acc.inactive_devices += 1;
    else if (d.status === 'maintenance') acc.maintenance_devices += 1;
    else if (d.status === 'error') acc.error_devices += 1;

    if (d.type === 'router') acc.routers += 1;
    else if (d.type === 'switch') acc.switches += 1;
    else if (d.type === 'firewall') acc.firewalls += 1;
    return acc;
  }, emptyStats);
}

export default {
  normalizeLayer,
  formatDevice,
  stripSecrets,
  findById,
  findOneByUser,
  findAllByUser,
  findAllSimpleByUser,
  findByIdsForUser,
  findDuplicateIp,
  findDuplicateName,
  create,
  updateByIdAndUser,
  deleteByIdAndUser,
  getSummaryStats,
};
