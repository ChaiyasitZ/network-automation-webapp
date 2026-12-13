import { memo } from 'react';
import {
  Layers,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ExternalLink,
} from 'lucide-react';
import { useLanguage } from '../../i18n/languageContextValue';

function getJobBadgeStyle(status) {
  switch (status) {
    case 'completed':
      return 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300';
    case 'running':
    case 'queued':
      return 'bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300';
    case 'halted':
    case 'cancelled':
      return 'bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300';
    default:
      return 'bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300';
  }
}

function getJobStatusIcon(status) {
  switch (status) {
    case 'completed':
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />;
    case 'running':
    case 'queued':
      return <Loader2 className="h-3.5 w-3.5 text-blue-500 animate-spin shrink-0" />;
    case 'halted':
    case 'cancelled':
      return <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />;
    default:
      return <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />;
  }
}

/**
 * Live Recent Batch Rollouts Widget:
 * Shows Canary, Rolling, Parallel, and Scheduled Backup jobs with progress & 1-click SSE Drawer inspection.
 */
const RecentRolloutsCard = memo(function RecentRolloutsCard({
  jobs = [],
  queueBackend = null,
  onInspectJob,
}) {
  const { t } = useLanguage();

  return (
    <div className="card">
      <div className="card-header py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-violet-500" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            {t('dashboard.recentRolloutsTitle')}
          </h3>
        </div>
        {queueBackend && (
          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
            {queueBackend}
          </span>
        )}
      </div>

      <div className="card-body py-3">
        {jobs.length === 0 ? (
          <div className="py-4 text-center">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {t('dashboard.noRolloutsYet')}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              {t('dashboard.noRolloutsDesc')}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {jobs.slice(0, 5).map((job) => {
              const total = job.total_items ?? job.items?.length ?? 0;
              const succeeded = job.succeeded_items ?? 0;
              const failed = (job.failed_items ?? 0) + (job.rolled_back_items ?? 0);
              const pct = total > 0 ? Math.min(100, Math.round(((succeeded + failed) / total) * 100)) : 100;
              const title =
                job.job_type === 'scheduled_backup'
                  ? 'Nightly Backup & Drift'
                  : `${(job.strategy || 'batch').replace('_', ' ')} Rollout`;

              return (
                <div
                  key={job.id}
                  className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {getJobStatusIcon(job.status)}
                      <span className="text-xs font-semibold text-slate-900 dark:text-white truncate capitalize">
                        {title}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full capitalize ${getJobBadgeStyle(job.status)}`}
                      >
                        {job.status}
                      </span>
                      <button
                        type="button"
                        onClick={() => onInspectJob?.(job, queueBackend)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        <span>{t('dashboard.inspectJob')}</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {total > 0 && (
                    <div className="space-y-1">
                      <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            failed > 0 ? 'bg-amber-500' : 'bg-emerald-500'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <span>
                          {succeeded}/{total} succeeded{failed > 0 ? ` • ${failed} failed` : ''}
                        </span>
                        <span>
                          {job.created_at ? new Date(job.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});

export default RecentRolloutsCard;
