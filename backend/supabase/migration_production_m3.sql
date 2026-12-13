-- Production Hardening — Milestone 3 Incremental Migration
-- Operational State Pre/Post-Check Reports stored alongside deployments
-- Run this script once in Supabase Dashboard -> SQL Editor

ALTER TABLE public.configuration_histories
  ADD COLUMN IF NOT EXISTS post_check_report JSONB;
