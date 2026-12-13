-- ============================================================================
-- Production Migration — Milestone 5: Multi-Protocol Devices & TIMESTAMPTZ Standardization
-- Run once in Supabase Dashboard -> SQL Editor (idempotent)
-- ============================================================================

-- 1. Add protocol & api_port columns to public.devices (SSH / RESTCONF / NETCONF)
ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS protocol TEXT NOT NULL DEFAULT 'ssh',
  ADD COLUMN IF NOT EXISTS api_port INTEGER NOT NULL DEFAULT 443;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_devices_protocol'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT chk_devices_protocol CHECK (protocol IN ('ssh', 'restconf', 'netconf'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_devices_api_port'
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT chk_devices_api_port CHECK (api_port >= 1 AND api_port <= 65535);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_devices_protocol ON public.devices (protocol);

-- 2. Allow 'yang-json' in configuration_histories.config_type for RESTCONF configs
ALTER TABLE public.configuration_histories
  DROP CONSTRAINT IF EXISTS configuration_histories_config_type_check;
ALTER TABLE public.configuration_histories
  ADD CONSTRAINT configuration_histories_config_type_check
  CHECK (config_type IN ('cli', 'yang-json'));

-- 3. Standardize configuration_histories timestamp columns from BIGINT epoch-ms to TIMESTAMPTZ
-- Safely checks data_type before altering so this migration is 100% idempotent.
DO $$
DECLARE
  col_type TEXT;
BEGIN
  -- created_at
  SELECT data_type INTO col_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'configuration_histories' AND column_name = 'created_at';

  IF col_type = 'bigint' THEN
    ALTER TABLE public.configuration_histories ALTER COLUMN created_at DROP DEFAULT;
    ALTER TABLE public.configuration_histories
      ALTER COLUMN created_at TYPE TIMESTAMPTZ
      USING to_timestamp(created_at / 1000.0);
    ALTER TABLE public.configuration_histories ALTER COLUMN created_at SET DEFAULT NOW();
  END IF;

  -- updated_at
  SELECT data_type INTO col_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'configuration_histories' AND column_name = 'updated_at';

  IF col_type = 'bigint' THEN
    ALTER TABLE public.configuration_histories ALTER COLUMN updated_at DROP DEFAULT;
    ALTER TABLE public.configuration_histories
      ALTER COLUMN updated_at TYPE TIMESTAMPTZ
      USING to_timestamp(updated_at / 1000.0);
    ALTER TABLE public.configuration_histories ALTER COLUMN updated_at SET DEFAULT NOW();
  END IF;

  -- deployed_at
  SELECT data_type INTO col_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'configuration_histories' AND column_name = 'deployed_at';

  IF col_type = 'bigint' THEN
    ALTER TABLE public.configuration_histories
      ALTER COLUMN deployed_at TYPE TIMESTAMPTZ
      USING CASE WHEN deployed_at IS NULL THEN NULL ELSE to_timestamp(deployed_at / 1000.0) END;
  END IF;

  -- rolled_back_at
  SELECT data_type INTO col_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'configuration_histories' AND column_name = 'rolled_back_at';

  IF col_type = 'bigint' THEN
    ALTER TABLE public.configuration_histories
      ALTER COLUMN rolled_back_at TYPE TIMESTAMPTZ
      USING CASE WHEN rolled_back_at IS NULL THEN NULL ELSE to_timestamp(rolled_back_at / 1000.0) END;
  END IF;
END $$;

-- 4. Keep updated_at automatically refreshed on configuration_histories updates
DROP TRIGGER IF EXISTS trg_histories_updated_at ON public.configuration_histories;
CREATE TRIGGER trg_histories_updated_at
  BEFORE UPDATE ON public.configuration_histories
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();
