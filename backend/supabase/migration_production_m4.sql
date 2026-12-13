-- ============================================================================
-- Production Migration — Milestone 4: Async Job Queue, Canary Rollout & Schedules
-- Run once in Supabase Dashboard -> SQL Editor
-- ============================================================================

-- 1. Automation Jobs table (batch_deploy, scheduled_backup, drift_check, retention_cleanup)
CREATE TABLE IF NOT EXISTS public.automation_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id TEXT NOT NULL DEFAULT 'default',
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  job_type TEXT NOT NULL CHECK (job_type IN ('batch_deploy', 'scheduled_backup', 'drift_check', 'retention_cleanup')),
  strategy TEXT NOT NULL DEFAULT 'canary' CHECK (strategy IN ('canary', 'rolling', 'parallel')),
  canary_count INTEGER NOT NULL DEFAULT 1,
  halt_on_error BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'halted', 'failed', 'cancelled')),
  phase TEXT NOT NULL DEFAULT 'queued',
  total_items INTEGER NOT NULL DEFAULT 0,
  completed_items INTEGER NOT NULL DEFAULT 0,
  failed_items INTEGER NOT NULL DEFAULT 0,
  skipped_items INTEGER NOT NULL DEFAULT 0,
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary JSONB,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_automation_jobs_workspace_created
  ON public.automation_jobs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_jobs_status
  ON public.automation_jobs (status);

-- 2. Automation Job Items table (per-device execution state & result)
CREATE TABLE IF NOT EXISTS public.automation_job_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.automation_jobs(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  configuration_id UUID REFERENCES public.configuration_histories(id) ON DELETE SET NULL,
  device_id UUID REFERENCES public.devices(id) ON DELETE SET NULL,
  device_name TEXT,
  device_ip TEXT,
  phase TEXT NOT NULL DEFAULT 'rollout' CHECK (phase IN ('canary', 'rollout')),
  sequence_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'rolled_back', 'skipped', 'cancelled')),
  result JSONB,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_automation_job_items_job_seq
  ON public.automation_job_items (job_id, sequence_order ASC);
CREATE INDEX IF NOT EXISTS idx_automation_job_items_device
  ON public.automation_job_items (device_id);

-- 3. Updated-at triggers
DROP TRIGGER IF EXISTS trg_automation_jobs_updated_at ON public.automation_jobs;
CREATE TRIGGER trg_automation_jobs_updated_at
  BEFORE UPDATE ON public.automation_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_automation_job_items_updated_at ON public.automation_job_items;
CREATE TRIGGER trg_automation_job_items_updated_at
  BEFORE UPDATE ON public.automation_job_items
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 4. Enable Row Level Security
ALTER TABLE public.automation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automation_job_items ENABLE ROW LEVEL SECURITY;
