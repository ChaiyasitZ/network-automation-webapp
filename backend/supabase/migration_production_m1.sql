-- Production Hardening — Milestone 1 Incremental Migration
-- Team Workspaces, RBAC Roles, Non-Destructive User FKs, Refresh Sessions,
-- Change Approval Tracking, and Append-Only Audit Logs
-- Run this script once in Supabase Dashboard -> SQL Editor

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Expand users.role to ('viewer', 'operator', 'approver', 'admin') and add workspace_id
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';

ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_role_check;

UPDATE public.users
  SET role = 'operator'
  WHERE role = 'user' OR role IS NULL;

ALTER TABLE public.users
  ALTER COLUMN role SET DEFAULT 'viewer';

ALTER TABLE public.users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('viewer', 'operator', 'approver', 'admin'));

CREATE INDEX IF NOT EXISTS idx_users_workspace_id ON public.users (workspace_id);
CREATE INDEX IF NOT EXISTS idx_users_workspace_role ON public.users (workspace_id, role);

-- 2. Add workspace_id to devices, convert user_id FK to ON DELETE SET NULL,
--    and move unique constraints from per-user to per-workspace
ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';

ALTER TABLE public.devices
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.devices
  DROP CONSTRAINT IF EXISTS devices_user_id_fkey;

ALTER TABLE public.devices
  ADD CONSTRAINT devices_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE public.devices
  DROP CONSTRAINT IF EXISTS uq_devices_user_ip;

ALTER TABLE public.devices
  DROP CONSTRAINT IF EXISTS uq_devices_user_name;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_devices_workspace_ip'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT uq_devices_workspace_ip UNIQUE (workspace_id, ip_address);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_devices_workspace_name'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT uq_devices_workspace_name UNIQUE (workspace_id, name);
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_devices_workspace_id ON public.devices (workspace_id);
CREATE INDEX IF NOT EXISTS idx_devices_workspace_status ON public.devices (workspace_id, status);

-- 3. Add workspace_id to configuration_backups and convert user_id FK to ON DELETE SET NULL
ALTER TABLE public.configuration_backups
  ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';

ALTER TABLE public.configuration_backups
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.configuration_backups
  DROP CONSTRAINT IF EXISTS configuration_backups_user_id_fkey;

ALTER TABLE public.configuration_backups
  ADD CONSTRAINT configuration_backups_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_backups_workspace_created
  ON public.configuration_backups (workspace_id, created_at DESC);

-- 4. Add workspace_id & change approval columns to configuration_histories,
--    and convert user_id FK to ON DELETE SET NULL
ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';

ALTER TABLE public.configuration_histories
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.configuration_histories
  DROP CONSTRAINT IF EXISTS configuration_histories_user_id_fkey;

ALTER TABLE public.configuration_histories
  ADD CONSTRAINT configuration_histories_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'not_required';

ALTER TABLE public.configuration_histories
  DROP CONSTRAINT IF EXISTS configuration_histories_approval_status_check;

ALTER TABLE public.configuration_histories
  ADD CONSTRAINT configuration_histories_approval_status_check
  CHECK (approval_status IN ('not_required', 'pending', 'approved', 'rejected'));

ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS approval_note TEXT;

CREATE INDEX IF NOT EXISTS idx_history_workspace_created
  ON public.configuration_histories (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_history_workspace_status_created
  ON public.configuration_histories (workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_history_workspace_approval
  ON public.configuration_histories (workspace_id, approval_status, created_at DESC);

-- 5. Add workspace_id to audit_logs and enforce append-only immutability trigger
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'default';

CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace_created
  ON public.audit_logs (workspace_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE operations are not permitted';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- 6. Create refresh_sessions table for HttpOnly refresh token rotation and revocation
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

ALTER TABLE public.refresh_sessions ENABLE ROW LEVEL SECURITY;
