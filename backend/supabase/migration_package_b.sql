-- Package B Incremental Migration for Existing Supabase Databases
-- Safe Change Management: Pre-change Auto-Backups, Rollback Tracking, and Audit Logs
-- Run this script once in Supabase Dashboard -> SQL Editor

-- 1. Expand configuration_backups.backup_type to allow 'pre_change' and 'auto'
ALTER TABLE public.configuration_backups
  DROP CONSTRAINT IF EXISTS configuration_backups_backup_type_check;

ALTER TABLE public.configuration_backups
  ADD CONSTRAINT configuration_backups_backup_type_check
  CHECK (backup_type IN ('manual', 'pre_change', 'auto'));

-- 2. Track pre-change snapshot and device rollback checkpoint in configuration_histories
ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS pre_change_backup_id UUID REFERENCES public.configuration_backups(id) ON DELETE SET NULL;

ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS rollback_checkpoint TEXT;

-- 3. Create immutable audit_logs table for change traceability
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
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

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON public.audit_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_device_created ON public.audit_logs (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created ON public.audit_logs (action, created_at DESC);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
