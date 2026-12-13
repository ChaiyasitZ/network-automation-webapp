import { memo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ServerIcon,
  ShieldAlert,
  ClockIcon,
  ArchiveIcon,
  CheckCircle2,
  AlertTriangle,
  WifiOff,
  Check,
  X,
  Radar,
} from 'lucide-react';
import { StatusBadge } from '../ui';
import { useLanguage } from '../../i18n/languageContextValue';

/**
 * Actionable NOC Command Strip:
 * - Row 1: 4 Clickable Operational KPIs (Fleet Availability, Pending 4-Eyes, Drift Alerts, Backups)
 * - Row 2: 2-Column Actionable Attention Grid (Pending Approvals Queue + Drift & Offline Watchlist)
 */
const ActionCenterStrip = memo(function ActionCenterStrip({
  stats,
  backupStats,
  pendingApprovals = [],
  driftAlerts = [],
  offlineDevices = [],
  canApprove = false,
  isAdmin = false,
  approvingId = null,
  onApprovalDecision,
  isTriggeringDriftScan = false,
  onTriggerDriftScan,
}) {
  const navigate = useNavigate();
  const { t } = useLanguage();

  const attentionDeviceCount = offlineDevices.length;
  const hasWatchlistIssues = attentionDeviceCount > 0 || driftAlerts.length > 0;

  return (
    <div className="space-y-4">
      {/* Row 1: 4 Clickable Operational KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Link
          to="/devices"
          className="stat-card py-3 stagger-item group hover:border-blue-400/70 dark:hover:border-blue-500/60 transition-colors"
          style={{ '--stagger-index': 0 }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400 truncate">
                {t('dashboard.deviceStatus')}
              </p>
              <p className="text-xl font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                <span className="text-emerald-600 dark:text-emerald-400">{stats.activeDevices}</span>
                <span className="text-sm font-medium text-slate-400 dark:text-slate-500">
                  {' '}/ {stats.totalDevices}
                </span>
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                {attentionDeviceCount > 0 ? (
                  <span className="text-rose-600 dark:text-rose-400 font-medium">
                    {t('dashboard.devicesNeedingAttention', { count: attentionDeviceCount })}
                  </span>
                ) : (
                  <span>
                    {stats.routers} routers • {stats.switches} switches
                  </span>
                )}
              </p>
            </div>
            <div className="stat-icon-blue shrink-0">
              <ServerIcon className="h-5 w-5" />
            </div>
          </div>
        </Link>

        <Link
          to="/configuration-history?approval=pending"
          className={`stat-card py-3 stagger-item group transition-colors ${
            pendingApprovals.length > 0
              ? 'border-amber-300/90 dark:border-amber-700/80 hover:border-amber-400 dark:hover:border-amber-500'
              : 'hover:border-blue-400/70 dark:hover:border-blue-500/60'
          }`}
          style={{ '--stagger-index': 1 }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400 truncate">
                {t('dashboard.pendingApprovals')}
              </p>
              <p
                className={`text-xl font-bold tabular-nums mt-0.5 ${
                  pendingApprovals.length > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-900 dark:text-white'
                }`}
              >
                {pendingApprovals.length}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                {pendingApprovals.length > 0
                  ? t('dashboard.awaitingReview', { count: pendingApprovals.length })
                  : t('dashboard.queueClear')}
              </p>
            </div>
            <div className="stat-icon-amber shrink-0">
              <ClockIcon className="h-5 w-5" />
            </div>
          </div>
        </Link>

        <Link
          to="/audit-logs"
          className={`stat-card py-3 stagger-item group transition-colors ${
            driftAlerts.length > 0
              ? 'border-rose-300/90 dark:border-rose-800/80 hover:border-rose-400 dark:hover:border-rose-600'
              : 'hover:border-blue-400/70 dark:hover:border-blue-500/60'
          }`}
          style={{ '--stagger-index': 2 }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400 truncate">
                {t('dashboard.driftWarnings')}
              </p>
              <p
                className={`text-xl font-bold tabular-nums mt-0.5 ${
                  driftAlerts.length > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {driftAlerts.length}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                {driftAlerts.length > 0
                  ? t('dashboard.driftDetectedCount', { count: driftAlerts.length })
                  : t('dashboard.noDriftDetected')}
              </p>
            </div>
            <div className={driftAlerts.length > 0 ? 'stat-icon-red shrink-0' : 'stat-icon-green shrink-0'}>
              <ShieldAlert className="h-5 w-5" />
            </div>
          </div>
        </Link>

        <Link
          to="/backups"
          className="stat-card py-3 stagger-item group hover:border-blue-400/70 dark:hover:border-blue-500/60 transition-colors"
          style={{ '--stagger-index': 3 }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400 truncate">
                {t('dashboard.backups')}
              </p>
              <p className="text-xl font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                {backupStats.totalBackups}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 truncate">
                {t('dashboard.restorePointsCount', { count: backupStats.restorePoints })}
              </p>
            </div>
            <div className="stat-icon-orange shrink-0">
              <ArchiveIcon className="h-5 w-5" />
            </div>
          </div>
        </Link>
      </div>

      {/* Row 2: Actionable NOC Command Grid (4-Eyes Queue + Drift/Offline Watchlist) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Left: 4-Eyes Change Approval Queue */}
        <div className="card flex flex-col">
          <div className="card-header py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClockIcon className="h-4 w-4 text-amber-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t('dashboard.pendingApprovalsTitle')}
              </h3>
              {pendingApprovals.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300 tabular-nums">
                  {pendingApprovals.length}
                </span>
              )}
            </div>
            <Link
              to="/configuration-history?approval=pending"
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              {t('dashboard.reviewQueue')}
            </Link>
          </div>

          <div className="card-body py-3 flex-1">
            {pendingApprovals.length === 0 ? (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/70 dark:border-emerald-900/60">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    {t('dashboard.noPendingApprovals')}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    {t('dashboard.noPendingApprovalsDesc')}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {pendingApprovals.slice(0, 4).map((cfg) => {
                  const isBusy = approvingId === cfg.id;
                  return (
                    <div
                      key={cfg.id}
                      className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {cfg.device_name || 'Target Device'}
                          </span>
                          {cfg.ip_address && (
                            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                              {cfg.ip_address}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 truncate mt-0.5">
                          {cfg.prompt}
                        </p>
                      </div>

                      {canApprove ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onApprovalDecision?.(cfg, 'approve')}
                            aria-label={`Approve ${cfg.device_name}`}
                            className="btn btn-success btn-sm"
                          >
                            <Check className="h-3.5 w-3.5 mr-1" />
                            {t('actions.approve')}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onApprovalDecision?.(cfg, 'reject')}
                            aria-label={`Reject ${cfg.device_name}`}
                            className="btn btn-outline-danger btn-sm"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <StatusBadge status="pending" label="Pending" size="sm" dot />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Out-of-Band Drift & Offline Device Watchlist */}
        <div className="card flex flex-col">
          <div className="card-header py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle
                className={`h-4 w-4 ${hasWatchlistIssues ? 'text-rose-500' : 'text-emerald-500'}`}
              />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t('dashboard.driftWarningsTitle')}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              {isAdmin && onTriggerDriftScan && (
                <button
                  type="button"
                  onClick={onTriggerDriftScan}
                  disabled={isTriggeringDriftScan}
                  className="btn btn-secondary btn-sm"
                >
                  <Radar className={`h-3.5 w-3.5 mr-1 ${isTriggeringDriftScan ? 'animate-spin' : ''}`} />
                  {isTriggeringDriftScan ? t('dashboard.scanningDrift') : t('dashboard.runDriftScan')}
                </button>
              )}
              <Link
                to="/audit-logs"
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                {t('dashboard.viewAuditLogs')}
              </Link>
            </div>
          </div>

          <div className="card-body py-3 flex-1">
            {!hasWatchlistIssues ? (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/70 dark:border-emerald-900/60">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    {t('dashboard.allHealthyTitle')}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    {t('dashboard.allHealthyDesc')}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {/* Offline / Maintenance Devices */}
                {offlineDevices.slice(0, 3).map((device) => (
                  <button
                    key={`offline-${device.id}`}
                    type="button"
                    onClick={() => navigate(`/devices?search=${encodeURIComponent(device.name)}`)}
                    className="w-full flex items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-50/60 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-900/60 hover:border-rose-300 dark:hover:border-rose-700 text-left transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <WifiOff className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {device.name}
                          <span className="ml-1.5 font-mono font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                            {device.ip_address}
                          </span>
                        </p>
                        <p className="text-[11px] text-rose-700 dark:text-rose-300">
                          {device.status === 'maintenance'
                            ? t('dashboard.maintenanceLabel')
                            : t('dashboard.inactiveLabel')}
                        </p>
                      </div>
                    </div>
                    <StatusBadge status={device.status} size="sm" dot />
                  </button>
                ))}

                {/* Out-of-Band Config Drift Alerts */}
                {driftAlerts.slice(0, 3).map((alert) => (
                  <button
                    key={`drift-${alert.id}`}
                    type="button"
                    onClick={() => navigate('/audit-logs')}
                    className="w-full flex items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 hover:border-amber-300 dark:hover:border-amber-700 text-left transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {alert.device_name || alert.device_ip || 'Network Device'}
                        </p>
                        <p className="text-[11px] text-amber-800 dark:text-amber-300 truncate">
                          {alert.summary || 'Out-of-band configuration drift detected'}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                      {alert.created_at ? new Date(alert.created_at).toLocaleDateString() : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export default ActionCenterStrip;
