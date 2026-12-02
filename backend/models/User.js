import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';

const DEFAULT_PREFERENCES = {
  theme: 'system',
  language: 'en',
  notifications: true,
};

const ALLOWED_THEMES = new Set(['light', 'dark', 'system']);
const ALLOWED_LANGUAGES = new Set(['en', 'th']);

export function formatUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    _id: row.id,
    googleId: row.google_id,
    email: row.email,
    name: row.name,
    picture: row.picture ?? null,
    role: row.role || 'user',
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
    googleId: formatted.googleId,
    email: formatted.email,
    name: formatted.name,
    picture: formatted.picture,
    role: formatted.role,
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

export async function findOrCreateFromGoogle(profile) {
  const supabase = getSupabaseClient();
  const googleId = String(profile.id);
  const email = (profile.emails?.[0]?.value || `${googleId}@google.com`).toLowerCase().trim();
  const name = profile.displayName || profile.name?.givenName || 'User';
  const picture = profile.photos?.[0]?.value || null;
  const nowIso = new Date().toISOString();

  let existing = await findByGoogleId(googleId);
  if (!existing) {
    existing = await findByEmail(email);
  }

  if (existing) {
    const { data, error } = await supabase
      .from('users')
      .update({
        google_id: googleId,
        email,
        name,
        picture,
        last_login: nowIso,
      })
      .eq('id', existing.id)
      .select('*')
      .single();

    if (error) throw error;
    return formatUser(data);
  }

  const { data, error } = await supabase
    .from('users')
    .insert({
      google_id: googleId,
      email,
      name,
      picture,
      role: 'user',
      is_active: true,
      last_login: nowIso,
      preferences: DEFAULT_PREFERENCES,
    })
    .select('*')
    .single();

  if (error) throw error;
  return formatUser(data);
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

  const { data, error } = await supabase
    .from('users')
    .insert({
      google_id: String(googleId),
      email,
      name,
      picture,
      role: 'user',
      is_active: true,
      last_login: new Date().toISOString(),
      preferences: DEFAULT_PREFERENCES,
    })
    .select('*')
    .single();

  if (error) throw error;
  return formatUser(data);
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
  formatUser,
  toSafeObject,
  findById,
  findByGoogleId,
  findByEmail,
  findOrCreateFromGoogle,
  findOrCreateFromSupabaseJwt,
  updatePreferences,
};
