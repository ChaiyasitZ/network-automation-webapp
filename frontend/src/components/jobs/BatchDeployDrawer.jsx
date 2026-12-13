import { useState, useEffect, useCallback, useRef } from 'react';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  XCircleIcon,
  CheckCircleIcon,
  AlertTriangle,
  ClockIcon,
  RotateCcw,
  Loader2,
  ShieldCheck,
  Ban,
  Layers,
  Radio,
} from 'lucide-react';

const TERMINAL_STATUSES = new Set(['completed', 'halted', 'failed', 'cancelled']);

function mergeItemIntoJob(prevJob, updatedItem) {
  if (!prevJob || !updatedItem) return prevJob;
  const items = Array.isArray(prevJob.items) ? [...prevJob.items] : [];
  const idx = items.findIndex((item) => item.id === updatedItem.id);
  if (idx >= 0) {
    items[idx] = { ...items[idx], ...updatedItem };
  } else {
    items.push(updatedItem);
  }
  return { ...prevJob, items };
}

function getItemStatusVisual(status) {
  switch (status) {
    case 'succeeded':
      return {
        icon: <CheckCircleIcon className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />,
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
        label: 'Succeeded',
      };
    case 'running':
      return {
        icon: <Loader2 className="h-4 w-4 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />,
        badgeClass: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
        label: 'Deploying',
      };
    case 'rolled_back':
      return {
        icon: <RotateCcw className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />,
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
        label: 'Rolled Back',
      };
    case 'failed':
      return {
        icon: <XCircleIcon className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />,
        badgeClass: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
        label: 'Failed',
      };
    case 'skipped':
      return {
        icon: <Ban className="h-4 w-4 text-gray-500 dark:text-gray-400 shrink-0" />,
        badgeClass: 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
        label: 'Skipped',
      };
    case 'cancelled':
      return {
        icon: <Ban className="h-4 w-4 text-orange-500 dark:text-orange-400 shrink-0" />,
        badgeClass: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',
        label: 'Cancelled',
      };
    default:
      return {
        icon: <ClockIcon className="h-4 w-4 text-gray-400 shrink-0" />,
        badgeClass: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300',
        label: 'Queued',
      };
  }
}

function getJobStatusBadge(status) {
  switch (status) {
    case 'completed':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300';
    case 'running':
      return 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300';
    case 'halted':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300';
    case 'failed':
      return 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300';
    case 'cancelled':
      return 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300';
    default:
      return 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300';
  }
}

function DeviceItemRow({ item }) {
  const vis = getItemStatusVisual(item.status);
  const deployMs = item.result?.deployment_time;
  const postCheck = item.result?.post_check_report;
  const autoRollback = item.result?.auto_rollback;

  return (
    <div className="p-3 rounded-lg bg-white dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {vis.icon}
          <span className="text-sm font-medium text-gray-900 dark:text-white truncate">
            {item.device_name || item.device_id}
          </span>
          {item.device_ip && (
            <span className="text-xs font-mono text-gray-500 dark:text-gray-400">
              {item.device_ip}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {deployMs != null && (
            <span className="text-[11px] font-mono text-gray-500 dark:text-gray-400 tabular-nums">
              {(deployMs / 1000).toFixed(2)}s
            </span>
          )}
          <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${vis.badgeClass}`}>
            {vis.label}
          </span>
        </div>
      </div>

      {(postCheck || autoRollback?.triggered) && (
        <div className="flex flex-wrap items-center gap-1.5 pl-6 text-[11px]">
          {postCheck && (
            <span
              className={`px-1.5 py-0.5 rounded font-medium ${
                postCheck.passed
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                  : 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300'
              }`}
            >
              {postCheck.passed
                ? 'Post-Check OK'
                : `Post-Check: ${postCheck.regressionCount || 1} regression(s)`}
            </span>
          )}
          {autoRollback?.triggered && (
            <span className="px-1.5 py-0.5 rounded font-medium bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
              Auto-Rollback ({autoRollback.method})
            </span>
          )}
        </div>
      )}

      {item.error_message && (
        <p className="pl-6 text-xs text-red-600 dark:text-red-400 break-words">
          {item.error_message}
        </p>
      )}
    </div>
  );
}

function BatchDeployDrawer({ isOpen, onClose, initialJob, queueBackend = null, onJobUpdate }) {
  const [job, setJob] = useState(initialJob || null);
  const [streamConnected, setStreamConnected] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const onJobUpdateRef = useRef(onJobUpdate);
  onJobUpdateRef.current = onJobUpdate;

  useEffect(() => {
    if (initialJob) {
      setJob(initialJob);
    }
  }, [initialJob]);

  const notifyParent = useCallback((nextJob) => {
    if (nextJob && typeof onJobUpdateRef.current === 'function') {
      onJobUpdateRef.current(nextJob);
    }
  }, []);

  // Connect to real-time SSE stream with automatic polling fallback
  useEffect(() => {
    const jobId = initialJob?.id;
    if (!isOpen || !jobId) return undefined;

    let cancelled = false;
    let pollTimer = null;
    const controller = new AbortController();

    const startPolling = () => {
      if (cancelled || pollTimer) return;
      pollTimer = setInterval(async () => {
        try {
          const res = await axios.get(`/jobs/${jobId}`);
          if (cancelled || !res.data?.job) return;
          setJob(res.data.job);
          notifyParent(res.data.job);
          if (TERMINAL_STATUSES.has(res.data.job.status)) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
        } catch {
          // Keep retrying gently while open
        }
      }, 2000);
    };

    const connectSse = async () => {
      const baseURL = (axios.defaults.baseURL || '/api').replace(/\/+$/, '');
      const authHeader = axios.defaults.headers?.common?.Authorization;

      try {
        const response = await fetch(`${baseURL}/jobs/${jobId}/stream`, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            ...(authHeader ? { Authorization: authHeader } : {}),
          },
          credentials: 'include',
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          startPolling();
          return;
        }

        setStreamConnected(true);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() || '';

          for (const block of blocks) {
            if (!block.trim() || block.trim().startsWith(':')) continue;
            let eventName = 'message';
            const dataLines = [];

            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }

            if (dataLines.length === 0) continue;
            try {
              const payload = JSON.parse(dataLines.join('\n'));
              setJob((prev) => {
                let next = prev;
                if (eventName === 'snapshot') {
                  next = payload;
                } else if (eventName === 'item_update') {
                  next = mergeItemIntoJob(prev, payload);
                } else if (eventName === 'job_update' || eventName === 'job_done') {
                  next = { ...(prev || {}), ...payload, items: payload.items || prev?.items || [] };
                }
                if (next) notifyParent(next);
                return next;
              });
            } catch {
              // Ignore partial/malformed SSE JSON
            }
          }
        }
      } catch (err) {
        if (!cancelled && err?.name !== 'AbortError') {
          startPolling();
        }
      } finally {
        if (!cancelled) {
          setStreamConnected(false);
        }
      }
    };

    connectSse();

    return () => {
      cancelled = true;
      controller.abort();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [isOpen, initialJob?.id, notifyParent]);

  const handleCancelJob = async () => {
    if (!job?.id || isCancelling) return;
    setIsCancelling(true);
    try {
      const res = await axios.post(`/jobs/${job.id}/cancel`);
      if (res.data?.job) {
        setJob(res.data.job);
        notifyParent(res.data.job);
      }
      toast.success(res.data?.message || 'Remaining queued devices cancelled');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to cancel batch job');
    } finally {
      setIsCancelling(false);
    }
  };

  const items = job?.items || [];
  const total = job?.total_items || items.length || 0;
  const succeeded = items.filter((i) => i.status === 'succeeded').length;
  const failed = items.filter((i) => i.status === 'failed' || i.status === 'rolled_back').length;
  const skipped = items.filter((i) => i.status === 'skipped' || i.status === 'cancelled').length;
  const finishedCount = succeeded + failed + skipped;
  const progressPct = total > 0 ? Math.min(100, Math.round((finishedCount / total) * 100)) : 0;

  const isActive = job && !TERMINAL_STATUSES.has(job.status);
  const isCanaryStrategy = job?.strategy === 'canary';
  const canaryItems = items.filter((i) => i.phase === 'canary');
  const rolloutItems = items.filter((i) => i.phase !== 'canary');

  return (
    <Dialog open={isOpen && Boolean(job)} onClose={onClose} className="relative z-50">
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-black/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
      />

      <div className="fixed inset-0 overflow-hidden">
        <div className="absolute inset-0 overflow-hidden">
          <div className="pointer-events-none fixed inset-y-0 right-0 flex max-w-full pl-8">
            <DialogPanel
              transition
              className="pointer-events-auto w-screen max-w-xl transform transition duration-250 ease-out data-[closed]:translate-x-full bg-gray-50 dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700 shadow-2xl flex flex-col"
            >
              {job && (
                <>
                  {/* Header */}
                  <div className="px-5 py-4 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <DialogTitle className="text-base font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                        <Layers className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                        <span>Batch Deployment Progress</span>
                      </DialogTitle>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span
                          className={`px-2 py-0.5 rounded-full font-medium capitalize ${getJobStatusBadge(job.status)}`}
                        >
                          {job.status}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-medium capitalize">
                          Strategy: {job.strategy}
                        </span>
                        {job.halt_on_error && (
                          <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 font-medium inline-flex items-center gap-1">
                            <ShieldCheck className="h-3 w-3" />
                            Halt on Error
                          </span>
                        )}
                        {streamConnected && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                            <Radio className="h-3 w-3 animate-pulse" />
                            Live SSE
                          </span>
                        )}
                        {queueBackend && (
                          <span className="text-[11px] text-gray-400 font-mono">{queueBackend}</span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onClose}
                      aria-label="Close batch deploy drawer"
                      className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                    >
                      <XCircleIcon className="h-6 w-6" />
                    </button>
                  </div>

                  {/* Body */}
                  <div className="flex-1 overflow-y-auto p-5 space-y-4 custom-scrollbar">
                    {/* Overall Progress */}
                    <div className="p-4 rounded-xl bg-white dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 space-y-3">
                      <div className="flex items-center justify-between text-xs font-medium">
                        <span className="text-gray-600 dark:text-gray-300">
                          Phase:{' '}
                          <strong className="uppercase text-gray-900 dark:text-white">
                            {job.phase || job.status}
                          </strong>
                        </span>
                        <span className="font-mono tabular-nums text-gray-700 dark:text-gray-200">
                          {finishedCount}/{total} ({progressPct}%)
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 rounded-full ${
                            job.status === 'halted' || job.status === 'failed'
                              ? 'bg-amber-500'
                              : job.status === 'cancelled'
                                ? 'bg-orange-500'
                                : 'bg-blue-600'
                          }`}
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                      <div className="grid grid-cols-4 gap-2 text-center text-xs tabular-nums">
                        <div className="p-2 rounded bg-emerald-50 dark:bg-emerald-900/20">
                          <div className="text-emerald-700 dark:text-emerald-300 font-bold text-sm">
                            {succeeded}
                          </div>
                          <div className="text-[11px] text-gray-500 dark:text-gray-400">Succeeded</div>
                        </div>
                        <div className="p-2 rounded bg-red-50 dark:bg-red-900/20">
                          <div className="text-red-700 dark:text-red-300 font-bold text-sm">
                            {failed}
                          </div>
                          <div className="text-[11px] text-gray-500 dark:text-gray-400">Failed</div>
                        </div>
                        <div className="p-2 rounded bg-gray-100 dark:bg-gray-800">
                          <div className="text-gray-700 dark:text-gray-300 font-bold text-sm">
                            {skipped}
                          </div>
                          <div className="text-[11px] text-gray-500 dark:text-gray-400">Skipped</div>
                        </div>
                        <div className="p-2 rounded bg-blue-50 dark:bg-blue-900/20">
                          <div className="text-blue-700 dark:text-blue-300 font-bold text-sm">
                            {Math.max(0, total - finishedCount)}
                          </div>
                          <div className="text-[11px] text-gray-500 dark:text-gray-400">Remaining</div>
                        </div>
                      </div>
                    </div>

                    {/* Halt Banner */}
                    {job.status === 'halted' && job.error_message && (
                      <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold">Rollout Automatically Halted</div>
                          <p className="mt-0.5">{job.error_message}</p>
                        </div>
                      </div>
                    )}

                    {/* Phase-Grouped Device Lists */}
                    {isCanaryStrategy ? (
                      <>
                        {canaryItems.length > 0 && (
                          <div className="space-y-2">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                              Phase 1 — Canary Validation ({canaryItems.length})
                            </h4>
                            <div className="space-y-2">
                              {canaryItems.map((item) => (
                                <DeviceItemRow key={item.id} item={item} />
                              ))}
                            </div>
                          </div>
                        )}
                        {rolloutItems.length > 0 && (
                          <div className="space-y-2">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                              Phase 2 — Full Rollout ({rolloutItems.length})
                            </h4>
                            <div className="space-y-2">
                              {rolloutItems.map((item) => (
                                <DeviceItemRow key={item.id} item={item} />
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="space-y-2">
                        <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-600 dark:text-gray-400">
                          Devices ({items.length})
                        </h4>
                        <div className="space-y-2">
                          {items.map((item) => (
                            <DeviceItemRow key={item.id} item={item} />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Footer */}
                  <div className="px-5 py-3.5 bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-gray-500 dark:text-gray-400">
                      {isActive
                        ? 'Job continues running in background if drawer is closed.'
                        : `Job ID: ${job.id?.slice(0, 8)}`}
                    </span>
                    <div className="flex items-center gap-2">
                      {isActive && (
                        <button
                          type="button"
                          onClick={handleCancelJob}
                          disabled={isCancelling}
                          className="btn btn-danger btn-sm"
                        >
                          {isCancelling ? 'Cancelling...' : 'Cancel Remaining'}
                        </button>
                      )}
                      <button type="button" onClick={onClose} className="btn btn-secondary btn-sm">
                        Close
                      </button>
                    </div>
                  </div>
                </>
              )}
            </DialogPanel>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

export default BatchDeployDrawer;
