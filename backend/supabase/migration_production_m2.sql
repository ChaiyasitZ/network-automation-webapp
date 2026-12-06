-- Production Hardening — Milestone 2 Incremental Migration
-- Per-device opt-in for Legacy SSH algorithms (modern SSH algorithms enforced by default)
-- Run this script once in Supabase Dashboard -> SQL Editor

ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS allow_legacy_ssh BOOLEAN NOT NULL DEFAULT FALSE;
