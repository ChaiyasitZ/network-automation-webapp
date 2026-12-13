import { memo, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Menu, MenuButton, MenuItems, MenuItem } from '@headlessui/react';
import {
  Search,
  Sun,
  Moon,
  Languages,
  Clock,
  Layers,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../i18n/languageContextValue';
import { useConfigurationHistoryQuery, useJobsQuery } from '../hooks/useApiQueries';
import ZoomControls from './ZoomControls';

function getJobDotColor(status) {
  switch (status) {
    case 'running':
    case 'queued':
      return 'text-blue-500';
    case 'completed':
      return 'text-emerald-500';
    case 'halted':
    case 'cancelled':
      return 'text-amber-500';
    default:
      return 'text-rose-500';
  }
}

function getJobIcon(status) {
  switch (status) {
    case 'running':
    case 'queued':
      return <Loader2 className="h-3.5 w-3.5 text-blue-500 animate-spin shrink-0" />;
    case 'completed':
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />;
    case 'halted':
    case 'cancelled':
      return <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />;
    default:
      return <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />;
  }
}

const TopOperationalBar = memo(function TopOperationalBar({
  connectionStatus = { backend: 'checking', database: 'checking', version: null },
  onOpenCommandPalette,
  onInspectJob,
}) {
  const navigate = useNavigate();
  const { isDark, toggleTheme } = useTheme();
  const { language, toggleLanguage, t } = useLanguage();

  // Reuses TanStack Query cache for pending approvals & recent rollout jobs
  const generatedConfigsQuery = useConfigurationHistoryQuery({ filter: 'generated' });
  const jobsQuery = useJobsQuery({ limit: 8, refetchInterval: 30_000 });

  const pendingApprovalsCount = useMemo(() => {
    const configs = generatedConfigsQuery.data?.configurations || [];
    return configs.filter((c) => c.approval_status === 'pending').length;
  }, [generatedConfigsQuery.data]);

  const recentJobs = useMemo(() => jobsQuery.data?.jobs || [], [jobsQuery.data]);
  const queueBackend = jobsQuery.data?.queue?.backend || null;

  const activeJobsCount = useMemo(
    () => recentJobs.filter((job) => job.status === 'running' || job.status === 'queued').length,
    [recentJobs]
  );

  const overallStatus =
    connectionStatus.backend === 'connected' && connectionStatus.database === 'connected'
      ? 'connected'
      : connectionStatus.backend === 'checking' || connectionStatus.database === 'checking'
        ? 'checking'
        : 'error';

  const statusDotClass =
    overallStatus === 'connected'
      ? 'bg-emerald-500'
      : overallStatus === 'checking'
        ? 'bg-amber-400 status-pulse'
        : 'bg-rose-500';

  const statusText =
    overallStatus === 'connected'
      ? t('topbar.apiOnline')
      : overallStatus === 'error'
        ? t('topbar.apiOffline')
        : t('topbar.checkingApi');

  return (
    <header
      aria-label={t('topbar.operationalStatus')}
      className="hidden lg:flex sticky top-0 z-30 h-14 px-6 items-center justify-between gap-4 bg-white/85 dark:bg-slate-900/85 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 transition-colors duration-200"
    >
      {/* Left: Global Command Palette Trigger */}
      <button
        type="button"
        onClick={onOpenCommandPalette}
        aria-label="Open command palette"
        className="w-full max-w-sm flex items-center justify-between px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="truncate">{t('topbar.searchPlaceholder')}</span>
        </span>
        <kbd className="ml-2 shrink-0 px-1.5 py-0.5 text-[10px] font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded text-slate-500 dark:text-slate-400">
          Ctrl K
        </kbd>
      </button>

      {/* Right: Operational Status Pills + Global Utilities */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Pending 4-Eyes Approvals Pill */}
        {pendingApprovalsCount > 0 && (
          <button
            type="button"
            onClick={() => navigate('/configuration-history?approval=pending')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/80 hover:bg-amber-200/80 dark:hover:bg-amber-900/60 transition-colors tabular-nums"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>{t('topbar.pendingApprovals', { count: pendingApprovalsCount })}</span>
          </button>
        )}

        {/* Active / Recent Batch Rollout Jobs Menu */}
        {(activeJobsCount > 0 || recentJobs.length > 0) && (
          <Menu as="div" className="relative inline-block text-left">
            <MenuButton
              type="button"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                activeJobsCount > 0
                  ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/80 hover:bg-blue-100 dark:hover:bg-blue-900/50'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              {activeJobsCount > 0 ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
              ) : (
                <Layers className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {activeJobsCount > 0
                  ? t('topbar.activeJobs', { count: activeJobsCount })
                  : `${t('topbar.jobs')} (${recentJobs.length})`}
              </span>
            </MenuButton>

            <MenuItems
              transition
              anchor="bottom end"
              className="z-50 mt-2 w-80 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl ring-1 ring-black/5 dark:ring-white/5 p-2 focus:outline-none origin-top-right transition duration-150 ease-out data-[closed]:scale-95 data-[closed]:opacity-0"
            >
              <div className="px-2.5 py-1.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {t('topbar.recentJobs')}
                </span>
                {queueBackend && (
                  <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                    {queueBackend}
                  </span>
                )}
              </div>

              <div className="mt-1 space-y-0.5 max-h-72 overflow-y-auto custom-scrollbar">
                {recentJobs.slice(0, 6).map((job) => {
                  const total = job.total_items ?? job.items?.length ?? 0;
                  const succeeded = job.succeeded_items ?? 0;
                  return (
                    <MenuItem key={job.id}>
                      {({ focus }) => (
                        <button
                          type="button"
                          onClick={() => onInspectJob?.(job, queueBackend)}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors ${
                            focus
                              ? 'bg-slate-100 dark:bg-slate-800'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {getJobIcon(job.status)}
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate capitalize">
                                {(job.strategy || job.job_type || 'batch').replace('_', ' ')} Rollout
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                                {total > 0 ? `${succeeded}/${total} succeeded` : job.phase || job.status}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`text-[11px] font-medium capitalize shrink-0 ${getJobDotColor(job.status)}`}
                          >
                            {job.status}
                          </span>
                        </button>
                      )}
                    </MenuItem>
                  );
                })}
              </div>
            </MenuItems>
          </Menu>
        )}

        {/* API Status Pill */}
        <div
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/80 text-xs text-slate-700 dark:text-slate-300"
          title={`Backend: ${connectionStatus.backend} | Database: ${connectionStatus.database}`}
        >
          <span className={`h-2 w-2 rounded-full shrink-0 ${statusDotClass}`} />
          <span className="font-medium">{statusText}</span>
          {connectionStatus.version && (
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              v{connectionStatus.version}
            </span>
          )}
        </div>

        <div className="h-5 w-px bg-slate-200 dark:bg-slate-800 mx-0.5" />

        {/* Global UI Zoom Controls */}
        <ZoomControls />

        {/* Language Toggle (EN / TH) */}
        <button
          type="button"
          onClick={toggleLanguage}
          aria-label={t('nav.switchLanguage')}
          title={t('nav.switchLanguage')}
          className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors"
        >
          <Languages className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
          <span>{language.toUpperCase()}</span>
        </button>

        {/* Theme Toggle (Dark NOC / Light) */}
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={isDark ? t('nav.switchToLight') : t('nav.switchToDark')}
          title={isDark ? t('nav.switchToLight') : t('nav.switchToDark')}
          className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors"
        >
          {isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-blue-600" />}
        </button>
      </div>
    </header>
  );
});

export default TopOperationalBar;
