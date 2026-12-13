import crypto from 'crypto';
import { getSupabaseClient, isValidUuid } from '../lib/supabase.js';

// In-memory store mirror for graceful fallback when migration_production_m4.sql
// has not been executed yet or in unit tests without live Supabase tables.
const memoryJobs = new Map();
const memoryItemsByJob = new Map();
let warnedMissingTables = false;

function isMissingJobTableError(error) {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    error.code === 'PGRST204' ||
    error.message?.includes('automation_jobs') ||
    error.message?.includes('automation_job_items') ||
    error.message?.includes('fetch failed')
  );
}

function warnMissingTablesOnce() {
  if (!warnedMissingTables) {
    warnedMissingTables = true;
    console.warn(
      '⚠️ automation_jobs tables unavailable in Supabase; using in-memory job store fallback. Run backend/supabase/migration_production_m4.sql.'
    );
  }
}

export function formatJob(row, items = undefined) {
  if (!row) return null;
  const formatted = {
    id: row.id,
    workspace_id: row.workspace_id || 'default',
    created_by: row.created_by ?? null,
    job_type: row.job_type,
    strategy: row.strategy || 'canary',
    canary_count: row.canary_count ?? 1,
    halt_on_error: row.halt_on_error !== false,
    status: row.status || 'queued',
    phase: row.phase || 'queued',
    total_items: row.total_items ?? 0,
    completed_items: row.completed_items ?? 0,
    failed_items: row.failed_items ?? 0,
    skipped_items: row.skipped_items ?? 0,
    options: row.options || {},
    summary: row.summary || null,
    error_message: row.error_message || null,
    started_at: row.started_at || null,
    finished_at: row.finished_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (items !== undefined) {
    formatted.items = items;
  }
  return formatted;
}

export function formatItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    job_id: row.job_id,
    workspace_id: row.workspace_id || 'default',
    configuration_id: row.configuration_id ?? null,
    device_id: row.device_id ?? null,
    device_name: row.device_name || null,
    device_ip: row.device_ip || null,
    phase: row.phase || 'rollout',
    sequence_order: row.sequence_order ?? 0,
    status: row.status || 'queued',
    result: row.result || null,
    error_message: row.error_message || null,
    started_at: row.started_at || null,
    finished_at: row.finished_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function storeInMemory(job, items) {
  memoryJobs.set(job.id, { ...job });
  memoryItemsByJob.set(
    job.id,
    items.map((item) => ({ ...item }))
  );
  // Keep in-memory mirror bounded (max 200 recent jobs)
  if (memoryJobs.size > 200) {
    const oldestKey = memoryJobs.keys().next().value;
    memoryJobs.delete(oldestKey);
    memoryItemsByJob.delete(oldestKey);
  }
}

export async function createJobWithItems(jobInput, itemsInput = []) {
  const nowIso = new Date().toISOString();
  const jobId = jobInput.id || crypto.randomUUID();

  const jobRow = {
    id: jobId,
    workspace_id: jobInput.workspace_id || 'default',
    created_by: isValidUuid(jobInput.created_by) ? jobInput.created_by : null,
    job_type: jobInput.job_type || 'batch_deploy',
    strategy: jobInput.strategy || 'canary',
    canary_count: Number(jobInput.canary_count ?? 1),
    halt_on_error: jobInput.halt_on_error !== false,
    status: jobInput.status || 'queued',
    phase: jobInput.phase || 'queued',
    total_items: itemsInput.length,
    completed_items: 0,
    failed_items: 0,
    skipped_items: 0,
    options: jobInput.options || {},
    summary: jobInput.summary || null,
    error_message: null,
    started_at: null,
    finished_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const itemRows = itemsInput.map((item, idx) => ({
    id: item.id || crypto.randomUUID(),
    job_id: jobId,
    workspace_id: jobRow.workspace_id,
    configuration_id: isValidUuid(item.configuration_id) ? item.configuration_id : null,
    device_id: isValidUuid(item.device_id) ? item.device_id : null,
    device_name: item.device_name || null,
    device_ip: item.device_ip || null,
    phase: item.phase || 'rollout',
    sequence_order: item.sequence_order ?? idx,
    status: item.status || 'queued',
    result: item.result || null,
    error_message: item.error_message || null,
    started_at: null,
    finished_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  }));

  // Always cache locally for fast SSE snapshots & fallback
  storeInMemory(jobRow, itemRows);

  if (process.env.NODE_ENV !== 'test') {
    try {
      const supabase = getSupabaseClient();
      const { error: jobErr } = await supabase.from('automation_jobs').insert(jobRow);
      if (jobErr) throw jobErr;

      if (itemRows.length > 0) {
        const { error: itemErr } = await supabase.from('automation_job_items').insert(itemRows);
        if (itemErr) throw itemErr;
      }
    } catch (err) {
      if (isMissingJobTableError(err)) {
        warnMissingTablesOnce();
      } else {
        console.warn(`⚠️ Failed persisting automation job ${jobId} to Supabase: ${err.message}`);
      }
    }
  }

  return formatJob(
    jobRow,
    itemRows.map((row) => formatItem(row))
  );
}

export async function findByIdAndWorkspace(jobId, workspaceId = 'default') {
  if (!isValidUuid(jobId)) return null;

  const memJob = memoryJobs.get(jobId);
  if (memJob && memJob.workspace_id === workspaceId) {
    const memItems = (memoryItemsByJob.get(jobId) || [])
      .slice()
      .sort((a, b) => a.sequence_order - b.sequence_order)
      .map(formatItem);
    return formatJob(memJob, memItems);
  }

  if (process.env.NODE_ENV === 'test') {
    return null;
  }

  try {
    const supabase = getSupabaseClient();
    const { data: job, error: jobErr } = await supabase
      .from('automation_jobs')
      .select('*')
      .eq('id', jobId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();

    if (jobErr) throw jobErr;
    if (!job) return null;

    const { data: items, error: itemsErr } = await supabase
      .from('automation_job_items')
      .select('*')
      .eq('job_id', jobId)
      .order('sequence_order', { ascending: true });

    if (itemsErr) throw itemsErr;

    storeInMemory(job, items || []);
    return formatJob(job, (items || []).map(formatItem));
  } catch (err) {
    if (isMissingJobTableError(err)) {
      warnMissingTablesOnce();
      return null;
    }
    throw err;
  }
}

export async function findAllByWorkspace(workspaceId = 'default', { limit = 30, jobType } = {}) {
  const parsedLimit = Math.max(1, Math.min(100, parseInt(limit, 10) || 30));

  if (process.env.NODE_ENV !== 'test') {
    try {
      const supabase = getSupabaseClient();
      let query = supabase
        .from('automation_jobs')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('created_at', { ascending: false })
        .limit(parsedLimit);

      if (jobType) {
        query = query.eq('job_type', jobType);
      }

      const { data, error } = await query;
      if (error) throw error;
      return (data || []).map((row) => formatJob(row));
    } catch (err) {
      if (!isMissingJobTableError(err)) {
        throw err;
      }
      warnMissingTablesOnce();
    }
  }

  return Array.from(memoryJobs.values())
    .filter((j) => j.workspace_id === workspaceId && (!jobType || j.job_type === jobType))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, parsedLimit)
    .map((j) => formatJob(j));
}

export async function updateJob(jobId, updates) {
  const nowIso = new Date().toISOString();
  const payload = { ...updates, updated_at: nowIso };

  const existing = memoryJobs.get(jobId);
  if (existing) {
    memoryJobs.set(jobId, { ...existing, ...payload });
  }

  if (process.env.NODE_ENV !== 'test' && isValidUuid(jobId)) {
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('automation_jobs')
        .update(payload)
        .eq('id', jobId)
        .select('*')
        .maybeSingle();

      if (error) throw error;
      if (data) {
        memoryJobs.set(jobId, { ...data });
        return formatJob(data);
      }
    } catch (err) {
      if (isMissingJobTableError(err)) {
        warnMissingTablesOnce();
      } else {
        console.warn(`⚠️ Failed updating automation job ${jobId}: ${err.message}`);
      }
    }
  }

  const updated = memoryJobs.get(jobId);
  return updated ? formatJob(updated) : null;
}

export async function updateItem(jobId, itemId, updates) {
  const nowIso = new Date().toISOString();
  const payload = { ...updates, updated_at: nowIso };

  const list = memoryItemsByJob.get(jobId);
  let updatedMem = null;
  if (list) {
    const idx = list.findIndex((item) => item.id === itemId);
    if (idx !== -1) {
      list[idx] = { ...list[idx], ...payload };
      updatedMem = list[idx];
    }
  }

  if (process.env.NODE_ENV !== 'test' && isValidUuid(itemId)) {
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('automation_job_items')
        .update(payload)
        .eq('id', itemId)
        .select('*')
        .maybeSingle();

      if (error) throw error;
      if (data) {
        if (list) {
          const idx = list.findIndex((item) => item.id === itemId);
          if (idx !== -1) list[idx] = { ...data };
        }
        return formatItem(data);
      }
    } catch (err) {
      if (isMissingJobTableError(err)) {
        warnMissingTablesOnce();
      } else {
        console.warn(`⚠️ Failed updating automation job item ${itemId}: ${err.message}`);
      }
    }
  }

  return updatedMem ? formatItem(updatedMem) : null;
}

export async function cancelQueuedItems(jobId, reason = 'Cancelled by user', targetStatus = 'cancelled') {
  const nowIso = new Date().toISOString();
  const list = memoryItemsByJob.get(jobId) || [];
  const affected = [];

  for (let i = 0; i < list.length; i++) {
    if (list[i].status === 'queued') {
      list[i] = {
        ...list[i],
        status: targetStatus,
        error_message: reason,
        finished_at: nowIso,
        updated_at: nowIso,
      };
      affected.push(formatItem(list[i]));
    }
  }

  if (process.env.NODE_ENV !== 'test' && isValidUuid(jobId)) {
    try {
      const supabase = getSupabaseClient();
      await supabase
        .from('automation_job_items')
        .update({
          status: targetStatus,
          error_message: reason,
          finished_at: nowIso,
          updated_at: nowIso,
        })
        .eq('job_id', jobId)
        .eq('status', 'queued');
    } catch (err) {
      if (isMissingJobTableError(err)) {
        warnMissingTablesOnce();
      } else {
        console.warn(`⚠️ Failed cancelling queued items for job ${jobId}: ${err.message}`);
      }
    }
  }

  return affected;
}

export function clearMemoryJobs() {
  memoryJobs.clear();
  memoryItemsByJob.clear();
}

export default {
  formatJob,
  formatItem,
  createJobWithItems,
  findByIdAndWorkspace,
  findAllByWorkspace,
  updateJob,
  updateItem,
  cancelQueuedItems,
  clearMemoryJobs,
};
