import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';
import { encryptSecret, decryptSecret } from '../utils/crypto.js';

let warnedMissingWorkspaceColumn = false;

function isMissingWorkspaceColumnError(error) {
  if (!error) return false;
  return (
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    error.message?.includes('workspace_id')
  );
}

function warnMissingWorkspaceOnce() {
  if (!warnedMissingWorkspaceColumn) {
    warnedMissingWorkspaceColumn = true;
    console.warn(
      '⚠️ workspace_id column missing on devices; falling back to legacy query. Run backend/supabase/migration_production_m1.sql.'
    );
  }
}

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
    workspaceId: row.workspace_id || 'default',
    userId: row.user_id ?? null,
    name: row.name,
    type: row.type,
    layer: row.layer ?? undefined,
    ip_address: row.ip_address,
    ssh_port: row.ssh_port ?? 22,
    protocol: row.protocol || 'ssh',
    api_port: row.api_port ?? 443,
    username: row.username,
    password: decryptSecret(row.password),
    enable_password: row.enable_password ? decryptSecret(row.enable_password) : undefined,
    allow_legacy_ssh: Boolean(row.allow_legacy_ssh),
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

export async function findOneByWorkspace(id, workspaceId = 'default') {
  if (!isValidUuid(id) || !workspaceId) return null;
  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('devices')
    .select('*')
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, error } = await supabase
      .from('devices')
      .select('*')
      .eq('id', id)
      .maybeSingle());
  }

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

export async function findAllByWorkspace(
  workspaceId = 'default',
  { status, type, limit = 50, offset = 0 } = {}
) {
  if (!workspaceId) return { devices: [], total: 0 };
  const supabase = getSupabaseClient();
  const parsedLimit = Math.max(1, parseInt(limit) || 50);
  const parsedOffset = Math.max(0, parseInt(offset) || 0);

  const buildQuery = (withWorkspace) => {
    let q = supabase.from('devices').select('*', { count: 'exact' });
    if (withWorkspace) q = q.eq('workspace_id', workspaceId);
    if (status) q = q.eq('status', status);
    if (type) q = q.eq('type', type);
    return q
      .order('created_at', { ascending: false })
      .range(parsedOffset, parsedOffset + parsedLimit - 1);
  };

  let { data, count, error } = await buildQuery(true);
  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, count, error } = await buildQuery(false));
  }

  if (error) throw error;
  return {
    devices: (data || []).map(formatDevice),
    total: count ?? 0,
  };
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

export async function findAllSimpleByWorkspace(workspaceId = 'default') {
  if (!workspaceId) return [];
  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('devices')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false });

  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, error } = await supabase
      .from('devices')
      .select('*')
      .order('created_at', { ascending: false }));
  }

  if (error) throw error;
  return (data || []).map(formatDevice);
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

export async function findByIdsForWorkspace(ids, workspaceId = 'default') {
  if (!workspaceId || !Array.isArray(ids)) return [];
  const validIds = ids.filter(isValidUuid);
  if (validIds.length === 0) return [];

  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('devices')
    .select('*')
    .eq('workspace_id', workspaceId)
    .in('id', validIds);

  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, error } = await supabase
      .from('devices')
      .select('*')
      .in('id', validIds));
  }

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

export async function findDuplicateIpInWorkspace(
  workspaceId = 'default',
  ipAddress,
  excludeId = null
) {
  if (!workspaceId || !ipAddress) return null;
  const supabase = getSupabaseClient();

  const buildQuery = (withWorkspace) => {
    let q = supabase
      .from('devices')
      .select('id, name, ip_address')
      .eq('ip_address', ipAddress);
    if (withWorkspace) q = q.eq('workspace_id', workspaceId);
    if (excludeId && isValidUuid(excludeId)) q = q.neq('id', excludeId);
    return q.maybeSingle();
  };

  let { data, error } = await buildQuery(true);
  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, error } = await buildQuery(false));
  }

  if (error) throw error;
  return data;
}

export async function findDuplicateNameInWorkspace(
  workspaceId = 'default',
  name,
  excludeId = null
) {
  if (!workspaceId || !name) return null;
  const supabase = getSupabaseClient();

  const buildQuery = (withWorkspace) => {
    let q = supabase
      .from('devices')
      .select('id, name, ip_address')
      .eq('name', name);
    if (withWorkspace) q = q.eq('workspace_id', workspaceId);
    if (excludeId && isValidUuid(excludeId)) q = q.neq('id', excludeId);
    return q.maybeSingle();
  };

  let { data, error } = await buildQuery(true);
  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, error } = await buildQuery(false));
  }

  if (error) throw error;
  return data;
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
    workspace_id: data.workspaceId || 'default',
    user_id: data.userId ?? null,
    name: data.name,
    type: data.type,
    layer: normalizeLayer(data.type, data.layer),
    ip_address: data.ip_address,
    ssh_port: data.ssh_port ?? 22,
    protocol: data.protocol || 'ssh',
    api_port: data.api_port ?? 443,
    username: data.username,
    password: encryptSecret(data.password),
    enable_password: data.enable_password ? encryptSecret(data.enable_password) : null,
    allow_legacy_ssh: Boolean(data.allow_legacy_ssh),
    description: data.description ?? null,
    location: data.location ?? null,
    model: data.model ?? null,
    vendor: data.vendor || 'cisco',
    status: data.status || 'inactive',
    ssh_status: data.ssh_status || 'disconnected',
  };

  let { data: created, error } = await supabase
    .from('devices')
    .insert(payload)
    .select('*')
    .single();

  if (
    error &&
    (isMissingWorkspaceColumnError(error) ||
      error.message?.includes('allow_legacy_ssh') ||
      error.message?.includes('protocol') ||
      error.message?.includes('api_port'))
  ) {
    let fallbackPayload = { ...payload };
    if (isMissingWorkspaceColumnError(error)) {
      warnMissingWorkspaceOnce();
      delete fallbackPayload.workspace_id;
    }
    if (error.message?.includes('allow_legacy_ssh') || error.code === 'PGRST204' || error.code === '42703') {
      delete fallbackPayload.allow_legacy_ssh;
      delete fallbackPayload.protocol;
      delete fallbackPayload.api_port;
    }
    ({ data: created, error } = await supabase
      .from('devices')
      .insert(fallbackPayload)
      .select('*')
      .single());
  }

  if (error) throw error;
  return formatDevice(created);
}

function buildDeviceUpdates(updates) {
  const dbUpdates = {};
  const directFields = [
    'name',
    'type',
    'ip_address',
    'ssh_port',
    'protocol',
    'api_port',
    'username',
    'password',
    'enable_password',
    'allow_legacy_ssh',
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
      } else if (field === 'allow_legacy_ssh') {
        dbUpdates.allow_legacy_ssh = Boolean(updates.allow_legacy_ssh);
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

  return dbUpdates;
}

export async function updateByIdAndWorkspace(id, workspaceId = 'default', updates) {
  if (!isValidUuid(id) || !workspaceId) return null;
  const supabase = getSupabaseClient();
  const dbUpdates = buildDeviceUpdates(updates);

  let { data, error } = await supabase
    .from('devices')
    .update(dbUpdates)
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .select('*')
    .maybeSingle();

  if (
    error &&
    (isMissingWorkspaceColumnError(error) ||
      error.message?.includes('allow_legacy_ssh') ||
      error.message?.includes('protocol') ||
      error.message?.includes('api_port'))
  ) {
    const safeUpdates = { ...dbUpdates };
    const missingWs = isMissingWorkspaceColumnError(error);
    if (missingWs) warnMissingWorkspaceOnce();
    if (
      error.message?.includes('allow_legacy_ssh') ||
      error.message?.includes('protocol') ||
      error.message?.includes('api_port') ||
      error.code === 'PGRST204' ||
      error.code === '42703'
    ) {
      delete safeUpdates.allow_legacy_ssh;
      delete safeUpdates.protocol;
      delete safeUpdates.api_port;
    }
    let query = supabase.from('devices').update(safeUpdates).eq('id', id);
    if (!missingWs) query = query.eq('workspace_id', workspaceId);
    ({ data, error } = await query.select('*').maybeSingle());
  }

  if (error) throw error;
  return formatDevice(data);
}

export async function updateByIdAndUser(id, userId, updates) {
  if (!isValidUuid(id) || !isValidUuid(userId)) return null;
  const supabase = getSupabaseClient();
  const dbUpdates = buildDeviceUpdates(updates);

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

export async function deleteByIdAndWorkspace(id, workspaceId = 'default') {
  if (!isValidUuid(id) || !workspaceId) return null;
  const supabase = getSupabaseClient();

  let { data, error } = await supabase
    .from('devices')
    .delete()
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .select('id, name')
    .maybeSingle();

  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, error } = await supabase
      .from('devices')
      .delete()
      .eq('id', id)
      .select('id, name')
      .maybeSingle());
  }

  if (error) throw error;
  return data;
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

function summarizeDeviceRows(rows) {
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

  return (rows || []).reduce((acc, d) => {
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

export async function getSummaryStatsByWorkspace(workspaceId = 'default') {
  if (!workspaceId) return summarizeDeviceRows([]);
  const supabase = getSupabaseClient();

  let { data, error } = await supabase
    .from('devices')
    .select('status, type')
    .eq('workspace_id', workspaceId);

  if (error && isMissingWorkspaceColumnError(error)) {
    warnMissingWorkspaceOnce();
    ({ data, error } = await supabase.from('devices').select('status, type'));
  }

  if (error) throw error;
  return summarizeDeviceRows(data);
}

export async function getSummaryStats(userId) {
  if (!isValidUuid(userId)) return summarizeDeviceRows([]);
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('devices')
    .select('status, type')
    .eq('user_id', userId);

  if (error) throw error;
  return summarizeDeviceRows(data);
}

export default {
  normalizeLayer,
  formatDevice,
  stripSecrets,
  findById,
  findOneByWorkspace,
  findOneByUser,
  findAllByWorkspace,
  findAllByUser,
  findAllSimpleByWorkspace,
  findAllSimpleByUser,
  findByIdsForWorkspace,
  findByIdsForUser,
  findDuplicateIpInWorkspace,
  findDuplicateNameInWorkspace,
  findDuplicateIp,
  findDuplicateName,
  create,
  updateByIdAndWorkspace,
  updateByIdAndUser,
  deleteByIdAndWorkspace,
  deleteByIdAndUser,
  getSummaryStatsByWorkspace,
  getSummaryStats,
};
