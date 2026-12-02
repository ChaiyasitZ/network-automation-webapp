import { describe, test, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isValidUuid } from '../lib/supabase.js';
import User from '../models/User.js';
import Device from '../models/Device.js';
import { config } from '../config/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Supabase Integration & Schema Helpers', () => {
  test('isValidUuid should accept valid UUIDs and reject invalid IDs', () => {
    expect(isValidUuid('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isValidUuid('29fc4ebd-5dd4-4ec9-a923-303b17002423')).toBe(true);
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(isValidUuid('507f1f77bcf86cd799439011')).toBe(false);
    expect(isValidUuid('')).toBe(false);
    expect(isValidUuid(null)).toBe(false);
  });

  test('config.supabase should expose url, keys, and jwksUrl', () => {
    expect(config.supabase).toBeDefined();
    expect(typeof config.supabase.url).toBe('string');
    expect(typeof config.supabase.publishableKey).toBe('string');
    expect(typeof config.supabase.secretKey).toBe('string');
    expect(config.supabase.jwksUrl).toContain('/auth/v1/.well-known/jwks.json');
  });

  test('User.toSafeObject should format user record cleanly', () => {
    const safe = User.toSafeObject({
      id: '550e8400-e29b-41d4-a716-446655440000',
      google_id: 'google-123',
      email: 'user@example.com',
      name: 'Test User',
      picture: 'https://example.com/pic.png',
      role: 'user',
      is_active: true,
      preferences: { theme: 'dark', language: 'th', notifications: true },
      last_login: '2026-01-01T00:00:00Z',
      created_at: '2026-01-01T00:00:00Z',
    });

    expect(safe.id).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(safe.googleId).toBe('google-123');
    expect(safe.email).toBe('user@example.com');
    expect(safe.preferences.theme).toBe('dark');
  });

  test('Device.stripSecrets should remove password and enable_password', () => {
    const stripped = Device.stripSecrets({
      id: '550e8400-e29b-41d4-a716-446655440000',
      _id: '550e8400-e29b-41d4-a716-446655440000',
      name: 'R1',
      type: 'router',
      ip_address: '192.168.1.1',
      username: 'admin',
      password: 'secret-password',
      enable_password: 'secret-enable',
    });

    expect(stripped.name).toBe('R1');
    expect(stripped.password).toBeUndefined();
    expect(stripped.enable_password).toBeUndefined();
  });

  test('schema.sql should define all 4 tables with RLS enabled', () => {
    const schemaPath = path.resolve(__dirname, '../supabase/schema.sql');
    expect(fs.existsSync(schemaPath)).toBe(true);

    const sql = fs.readFileSync(schemaPath, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.users');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.devices');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.configuration_backups');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.configuration_histories');
    expect(sql).toContain('ALTER TABLE public.users ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE public.configuration_backups ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE public.configuration_histories ENABLE ROW LEVEL SECURITY');
  });
});
