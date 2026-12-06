-- Network Automation Webapp — Supabase (PostgreSQL) Schema
-- Run this script once in the Supabase Dashboard -> SQL Editor

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Trigger function to automatically maintain updated_at columns
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- Trigger function to enforce append-only audit_logs
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE operations are not permitted';
END;
$$;

-- 1. Users table
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id TEXT NOT NULL DEFAULT 'default',
  google_id TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  picture TEXT,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'operator', 'approver', 'admin')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  preferences JSONB NOT NULL DEFAULT '{"theme":"system","language":"en","notifications":true}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON public.users (email);
CREATE INDEX IF NOT EXISTS idx_users_last_login ON public.users (last_login DESC);
CREATE INDEX IF NOT EXISTS idx_users_workspace_id ON public.users (workspace_id);
CREATE INDEX IF NOT EXISTS idx_users_workspace_role ON public.users (workspace_id, role);

-- 2. Refresh Sessions table (HttpOnly refresh token rotation & revocation)
CREATE TABLE IF NOT EXISTS public.refresh_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refresh_sessions_user ON public.refresh_sessions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refresh_sessions_token_hash ON public.refresh_sessions (token_hash);
CREATE INDEX IF NOT EXISTS idx_refresh_sessions_expires ON public.refresh_sessions (expires_at);

-- 3. Devices table (team-owned via workspace_id; user_id tracks creator and survives user deletion)
CREATE TABLE IF NOT EXISTS public.devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id TEXT NOT NULL DEFAULT 'default',
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('router', 'switch', 'nexus', 'ios-xe')),
  layer TEXT CHECK (layer IS NULL OR layer IN ('layer-2', 'layer-3')),
  ip_address TEXT NOT NULL,
  ssh_port INTEGER NOT NULL DEFAULT 22 CHECK (ssh_port >= 1 AND ssh_port <= 65535),
  username TEXT NOT NULL,
  password TEXT NOT NULL,
  enable_password TEXT,
  allow_legacy_ssh BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT,
  location TEXT,
  model TEXT,
  vendor TEXT NOT NULL DEFAULT 'cisco' CHECK (vendor IN ('cisco', 'juniper', 'huawei', 'arista', 'other')),
  status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('active', 'inactive', 'maintenance', 'error')),
  ssh_status TEXT NOT NULL DEFAULT 'disconnected' CHECK (ssh_status IN ('connected', 'disconnected', 'connecting', 'error')),
  ssh_connected_at TIMESTAMPTZ,
  ssh_session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_devices_workspace_ip UNIQUE (workspace_id, ip_address),
  CONSTRAINT uq_devices_workspace_name UNIQUE (workspace_id, name)
);

CREATE INDEX IF NOT EXISTS idx_devices_workspace_id ON public.devices (workspace_id);
CREATE INDEX IF NOT EXISTS idx_devices_workspace_status ON public.devices (workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_devices_user_id ON public.devices (user_id);
CREATE INDEX IF NOT EXISTS idx_devices_status ON public.devices (status);
CREATE INDEX IF NOT EXISTS idx_devices_type ON public.devices (type);
CREATE INDEX IF NOT EXISTS idx_devices_vendor ON public.devices (vendor);

-- 4. Configuration Backups table (must be created before configuration_histories due to restored_from FK)
CREATE TABLE IF NOT EXISTS public.configuration_backups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id TEXT NOT NULL DEFAULT 'default',
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  device_id UUID NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  backup_name TEXT NOT NULL,
  description TEXT,
  running_config TEXT,
  startup_config TEXT,
  backup_type TEXT NOT NULL DEFAULT 'manual' CHECK (backup_type IN ('manual', 'pre_change', 'auto')),
  config_type TEXT NOT NULL DEFAULT 'running-config' CHECK (config_type IN ('running-config', 'startup-config', 'both')),
  file_size INTEGER CHECK (file_size >= 0),
  config_hash TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  is_restore_point BOOLEAN NOT NULL DEFAULT FALSE,
  tags TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_backups_device_name UNIQUE (device_id, backup_name),
  CONSTRAINT chk_backups_config_present CHECK (running_config IS NOT NULL OR startup_config IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_backups_workspace_created ON public.configuration_backups (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_backups_user_id ON public.configuration_backups (user_id);
CREATE INDEX IF NOT EXISTS idx_backups_device_created ON public.configuration_backups (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_backups_config_hash ON public.configuration_backups (config_hash);
CREATE INDEX IF NOT EXISTS idx_backups_type_created ON public.configuration_backups (backup_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_backups_restore_point ON public.configuration_backups (is_restore_point);

-- 5. Configuration Histories table
CREATE TABLE IF NOT EXISTS public.configuration_histories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id TEXT NOT NULL DEFAULT 'default',
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  device_id UUID NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  generated_config TEXT,
  deployment_config TEXT,
  deployed_config TEXT,
  status TEXT NOT NULL DEFAULT 'generated' CHECK (status IN ('generated', 'deployed', 'failed', 'rolled_back')),
  approval_status TEXT NOT NULL DEFAULT 'not_required' CHECK (approval_status IN ('not_required', 'pending', 'approved', 'rejected')),
  approved_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  approval_note TEXT,
  ai_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  config_type TEXT NOT NULL DEFAULT 'cli' CHECK (config_type IN ('cli')),
  execution_time INTEGER CHECK (execution_time >= 0),
  error_message TEXT,
  user_rating INTEGER CHECK (user_rating >= 1 AND user_rating <= 5),
  feedback_text TEXT,
  created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,
  updated_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,
  deployed_at BIGINT,
  rolled_back_at BIGINT,
  rolled_back_by UUID REFERENCES public.configuration_histories(id) ON DELETE SET NULL,
  rollback_reason TEXT,
  restored_from UUID REFERENCES public.configuration_backups(id) ON DELETE SET NULL,
  restored_from_config UUID REFERENCES public.configuration_histories(id) ON DELETE SET NULL,
  pre_change_backup_id UUID REFERENCES public.configuration_backups(id) ON DELETE SET NULL,
  rollback_checkpoint TEXT,
  validated_before_deploy BOOLEAN NOT NULL DEFAULT FALSE,
  deployment_time INTEGER CHECK (deployment_time >= 0)
);

CREATE INDEX IF NOT EXISTS idx_history_workspace_created ON public.configuration_histories (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_workspace_status_created ON public.configuration_histories (workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_workspace_approval ON public.configuration_histories (workspace_id, approval_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_device_created ON public.configuration_histories (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_status_created ON public.configuration_histories (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_device_status_created ON public.configuration_histories (device_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_user_created ON public.configuration_histories (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_user_status_created ON public.configuration_histories (user_id, status, created_at DESC);

-- 6. Audit Logs table (append-only)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id TEXT NOT NULL DEFAULT 'default',
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  device_id UUID REFERENCES public.devices(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'failed', 'blocked', 'warning')),
  summary TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace_created ON public.audit_logs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON public.audit_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_device_created ON public.audit_logs (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created ON public.audit_logs (action, created_at DESC);

-- Triggers for updated_at on TIMESTAMPTZ tables
DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_devices_updated_at ON public.devices;
CREATE TRIGGER trg_devices_updated_at
  BEFORE UPDATE ON public.devices
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_backups_updated_at ON public.configuration_backups;
CREATE TRIGGER trg_backups_updated_at
  BEFORE UPDATE ON public.configuration_backups
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Trigger enforcing append-only audit_logs (blocks UPDATE and DELETE)
DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- Enable Row Level Security on all tables
-- Backend uses SUPABASE_SECRET_KEY (bypasses RLS); publishable key cannot read SSH credentials.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refresh_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.configuration_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.configuration_histories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
