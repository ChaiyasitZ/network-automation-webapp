import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';
import { config } from '../config/config.js';

const DEFAULT_PREFERENCES = {
  theme: 'system',
  language: 'en',
  notifications: true,
};

const ALLOWED_THEMES = new Set(['light', 'dark', 'system']);
const ALLOWED_LANGUAGES = new Set(['en', 'th']);

export const VALID_ROLES = ['viewer', 'operator', 'approver', 'admin'];
const VALID_ROLE_SET = new Set(VALID_ROLES);

let warnedMissingWorkspaceColumn = false;

function isMissingColumnError(error, colName) {
  if (!error) return false;
  return (
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    (colName && error.message?.includes(colName))
  );
}

/**
 * Normalize legacy role ('user') and enforce valid RBAC role values.
 */
export function normalizeRole(role) {
  if (!role) return 'viewer';
  const normalized = String(role).toLowerCase().trim();
  if (normalized === 'user') return 'operator';
  return VALID_ROLE_SET.has(normalized) ? normalized : 'viewer';
}

/**
 * Verify whether an email address belongs to an allowed corporate domain.
 * When ALLOWED_EMAIL_DOMAINS is empty, all domains are permitted.
 */
export function isEmailDomainAllowed(email, allowedDomains = config.auth.allowedEmailDomains) {
  if (!Array.isArray(allowedDomains) || allowedDomains.length === 0) {
    return true;
  }
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return false;
  }
  const domain = email.split('@').pop().toLowerCase().trim();
  return allowedDomains.includes(domain);
}

/**
 * Check if email is configured in BOOTSTRAP_ADMIN_EMAILS.
 */
export function isBootstrapAdminEmail(email, bootstrapAdmins = config.auth.bootstrapAdminEmails) {
  if (!email || !Array.isArray(bootstrapAdmins) || bootstrapAdmins.length === 0) {
    return false;
  }
  return bootstrapAdmins.includes(String(email).toLowerCase().trim());
}

/**
 * Determine initial role for a newly created user.
 */
export function resolveInitialRole(email) {
  if (isBootstrapAdminEmail(email)) {
    return 'admin';
  }
  return normalizeRole(config.auth.defaultNewUserRole);
}

export function formatUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    _id: row.id,
    workspaceId: row.workspace_id || config.auth.defaultWorkspaceId || 'default',
    googleId: row.google_id,
    email: row.email,
    name: row.name,
    picture: row.picture ?? null,
    role: normalizeRole(row.role),
    isActive: row.is_active !== false,
    preferences: { ...DEFAULT_PREFERENCES, ...(row.preferences || {}) },
    lastLogin: row.last_login,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toSafeObject(user) {
  if (!user) return null;
  const formatted = user.id && user.googleId !== undefined ? user : formatUser(user);
  return {
    id: formatted.id,
    workspaceId: formatted.workspaceId || config.auth.defaultWorkspaceId || 'default',
    googleId: formatted.googleId,
    email: formatted.email,
    name: formatted.name,
    picture: formatted.picture,
    role: normalizeRole(formatted.role),
    isActive: formatted.isActive,
    preferences: formatted.preferences,
    lastLogin: formatted.lastLogin,
    createdAt: formatted.createdAt,
  };
}

export async function findById(id) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  return formatUser(data);
}

export async function findByGoogleId(googleId) {
  if (!googleId) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('google_id', String(googleId))
    .maybeSingle();

  if (error) throw error;
  return formatUser(data);
}

export async function findByEmail(email) {
  if (!email) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('email', String(email).toLowerCase().trim())
    .maybeSingle();

  if (error) throw error;
  return formatUser(data);
}

async function insertUserWithFallback(supabase, insertPayload) {
  let { data, error } = await supabase
    .from('users')
    .insert(insertPayload)
    .select('*')
    .single();

  if (error && isMissingColumnError(error, 'workspace_id')) {
    if (!warnedMissingWorkspaceColumn) {
      warnedMissingWorkspaceColumn = true;
      console.warn(
        '⚠️ workspace_id column missing on users; retrying insert without workspace_id. Run backend/supabase/migration_production_m1.sql.'
      );
    }
    const { workspace_id: _ws, ...legacyPayload } = insertPayload;
    ({ data, error } = await supabase
      .from('users')
      .insert(legacyPayload)
      .select('*')
      .single());
  }

  // Fallback for pre-M1 databases where users_role_check only permits ('user', 'admin')
  if (error && error.code === '23514' && insertPayload.role !== 'admin') {
    console.warn(
      '⚠️ users.role constraint does not allow M1 roles yet; retrying insert with role="user". Run backend/supabase/migration_production_m1.sql.'
    );
    const { workspace_id: _ws, ...rest } = insertPayload;
    const fallbackPayload = isMissingColumnError(error, 'workspace_id')
      ? { ...rest, role: 'user' }
      : { ...insertPayload, role: 'user' };
    ({ data, error } = await supabase
      .from('users')
      .insert(fallbackPayload)
      .select('*')
      .single());
  }

  if (error) throw error;
  return formatUser(data);
}

export async function findOrCreateFromGoogle(profile) {
  const supabase = getSupabaseClient();
  const googleId = String(profile.id);
  const email = (profile.emails?.[0]?.value || `${googleId}@google.com`).toLowerCase().trim();
  const name = profile.displayName || profile.name?.givenName || 'User';
  const picture = profile.photos?.[0]?.value || null;
  const nowIso = new Date().toISOString();

  if (!isEmailDomainAllowed(email)) {
    const err = new Error(`Email domain is not allowed for ${email}`);
    err.code = 'EMAIL_DOMAIN_NOT_ALLOWED';
    throw err;
  }

  let existing = await findByGoogleId(googleId);
  if (!existing) {
    existing = await findByEmail(email);
  }

  if (existing) {
    const updates = {
      google_id: googleId,
      email,
      name,
      picture,
      last_login: nowIso,
    };

    if (isBootstrapAdminEmail(email) && existing.role !== 'admin') {
      updates.role = 'admin';
    }

    const { data, error } = await supabase
      .from('users')
      .update(updates)
      .eq('id', existing.id)
      .select('*')
      .single();

    if (error) throw error;
    return formatUser(data);
  }

  return insertUserWithFallback(supabase, {
    workspace_id: config.auth.defaultWorkspaceId || 'default',
    google_id: googleId,
    email,
    name,
    picture,
    role: resolveInitialRole(email),
    is_active: true,
    last_login: nowIso,
    preferences: DEFAULT_PREFERENCES,
  });
}

export async function findOrCreateFromSupabaseJwt(decoded) {
  if (!decoded) return null;
  const supabase = getSupabaseClient();
  const sub = decoded.sub ? String(decoded.sub) : '';
  const email = (decoded.email || (sub ? `${sub}@supabase.local` : '')).toLowerCase().trim();
  const metadata = decoded.user_metadata || {};
  const googleId = metadata.provider_id || sub || email;
  const name = metadata.full_name || metadata.name || email.split('@')[0] || 'User';
  const picture = metadata.avatar_url || metadata.picture || null;

  if (email && !isEmailDomainAllowed(email)) {
    const err = new Error(`Email domain is not allowed for ${email}`);
    err.code = 'EMAIL_DOMAIN_NOT_ALLOWED';
    throw err;
  }

  let existing = null;
  if (email) {
    existing = await findByEmail(email);
  }
  if (!existing && googleId) {
    existing = await findByGoogleId(googleId);
  }
  if (existing) {
    return existing;
  }

  if (!email) {
    return null;
  }

  return insertUserWithFallback(supabase, {
    workspace_id: config.auth.defaultWorkspaceId || 'default',
    google_id: String(googleId),
    email,
    name,
    picture,
    role: resolveInitialRole(email),
    is_active: true,
    last_login: new Date().toISOString(),
    preferences: DEFAULT_PREFERENCES,
  });
}

export async function findAllByWorkspace(workspaceId = config.auth.defaultWorkspaceId || 'default') {
  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: true });

  if (error && isMissingColumnError(error, 'workspace_id')) {
    ({ data, error } = await supabase
      .from('users')
      .select('*')
      .order('created_at', { ascending: true }));
  }

  if (error) throw error;
  return (data || []).map(formatUser);
}

export async function findOneByWorkspace(id, workspaceId = config.auth.defaultWorkspaceId || 'default') {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error && isMissingColumnError(error, 'workspace_id')) {
    ({ data, error } = await supabase
      .from('users')
      .select('*')
      .eq('id', id)
      .maybeSingle());
  }

  if (error) throw error;
  return formatUser(data);
}

export async function countActiveAdmins(workspaceId = config.auth.defaultWorkspaceId || 'default') {
  const supabase = getSupabaseClient();
  let { count, error } = await supabase
    .from('users')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .eq('role', 'admin')
    .eq('is_active', true);

  if (error && isMissingColumnError(error, 'workspace_id')) {
    ({ count, error } = await supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin')
      .eq('is_active', true));
  }

  if (error) throw error;
  return count ?? 0;
}

export async function updateRole(id, workspaceId, role) {
  if (!isValidUuid(id)) return null;
  const normalized = String(role || '').toLowerCase().trim();
  if (!VALID_ROLE_SET.has(normalized)) {
    throw new Error(`Invalid role "${role}". Allowed roles: ${VALID_ROLES.join(', ')}`);
  }

  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('users')
    .update({ role: normalized })
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .select('*')
    .maybeSingle();

  if (error && isMissingColumnError(error, 'workspace_id')) {
    ({ data, error } = await supabase
      .from('users')
      .update({ role: normalized })
      .eq('id', id)
      .select('*')
      .maybeSingle());
  }

  if (error) throw error;
  return formatUser(data);
}

export async function updateActiveStatus(id, workspaceId, isActive) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('users')
    .update({ is_active: Boolean(isActive) })
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .select('*')
    .maybeSingle();

  if (error && isMissingColumnError(error, 'workspace_id')) {
    ({ data, error } = await supabase
      .from('users')
      .update({ is_active: Boolean(isActive) })
      .eq('id', id)
      .select('*')
      .maybeSingle());
  }

  if (error) throw error;
  return formatUser(data);
}

export async function deleteByIdAndWorkspace(id, workspaceId) {
  if (!isValidUuid(id)) return null;
  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('users')
    .delete()
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .select('id, email, name, role')
    .maybeSingle();

  if (error && isMissingColumnError(error, 'workspace_id')) {
    ({ data, error } = await supabase
      .from('users')
      .delete()
      .eq('id', id)
      .select('id, email, name, role')
      .maybeSingle());
  }

  if (error) throw error;
  return data;
}

export async function updatePreferences(userId, partialPrefs = {}) {
  if (!isValidUuid(userId)) return null;
  const current = await findById(userId);
  if (!current) return null;

  const nextPrefs = { ...DEFAULT_PREFERENCES, ...(current.preferences || {}) };
  if (partialPrefs.theme !== undefined) {
    if (!ALLOWED_THEMES.has(partialPrefs.theme)) {
      throw new Error('Invalid theme preference');
    }
    nextPrefs.theme = partialPrefs.theme;
  }
  if (partialPrefs.language !== undefined) {
    if (!ALLOWED_LANGUAGES.has(partialPrefs.language)) {
      throw new Error('Invalid language preference');
    }
    nextPrefs.language = partialPrefs.language;
  }
  if (typeof partialPrefs.notifications === 'boolean') {
    nextPrefs.notifications = partialPrefs.notifications;
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('users')
    .update({ preferences: nextPrefs })
    .eq('id', userId)
    .select('*')
    .maybeSingle();

  if (error) throw error;
  return formatUser(data);
}

export default {
  VALID_ROLES,
  normalizeRole,
  isEmailDomainAllowed,
  isBootstrapAdminEmail,
  resolveInitialRole,
  formatUser,
  toSafeObject,
  findById,
  findByGoogleId,
  findByEmail,
  findOrCreateFromGoogle,
  findOrCreateFromSupabaseJwt,
  findAllByWorkspace,
  findOneByWorkspace,
  countActiveAdmins,
  updateRole,
  updateActiveStatus,
  deleteByIdAndWorkspace,
  updatePreferences,
};
