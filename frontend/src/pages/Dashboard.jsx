import { useState, useMemo, useCallback, lazy, Suspense } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  ServerIcon,
  CogIcon,
  CheckCircleIcon,
  XCircleIcon,
  ClockIcon,
  LayoutDashboardIcon,
  RefreshCwIcon,
  ArchiveIcon,
} from 'lucide-react';
import DeviceIcon from '../components/DeviceIcon';
import ActionCenterStrip from '../components/dashboard/ActionCenterStrip';
import RecentRolloutsCard from '../components/dashboard/RecentRolloutsCard';
import { PageHeader, StatusBadge } from '../components/ui';
import { useResponsive } from '../hooks/useResponsive';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/languageContextValue';
import {
  useDevicesQuery,
  useDeviceStatsQuery,
  useConfigurationHistoryQuery,
  useBackupsQuery,
  useJobsQuery,
  useDriftAlertsQuery,
  useInvalidateNetworkQueries,
} from '../hooks/useApiQueries';

const BatchDeployDrawer = lazy(() => import('../components/jobs/BatchDeployDrawer'));

function Dashboard() {
  const navigate = useNavigate();
  const { getItemsPerPage, getSpacing } = useResponsive();
  const { can, isAdmin } = useAuth();
  const { t } = useLanguage();
  const { invalidateConfigurations, invalidateBackups, invalidateAuditLogs } =
    useInvalidateNetworkQueries();

  const canApprove = can('configs:approve');
  const maxDevices = getItemsPerPage('dashboard');
  const spacing = getSpacing();

  const [approvingId, setApprovingId] = useState(null);
  const [isTriggeringDriftScan, setIsTriggeringDriftScan] = useState(false);
  const [inspectedJob, setInspectedJob] = useState(null);
  const [inspectedQueueBackend, setInspectedQueueBackend] = useState(null);

  const devicesQuery = useDevicesQuery();
  const deviceStatsQuery = useDeviceStatsQuery();
  const historyQuery = useConfigurationHistoryQuery({ limit: 5 });
  const generatedConfigsQuery = useConfigurationHistoryQuery({ filter: 'generated' });
  const backupsQuery = useBackupsQuery({ limit: 100 });
  const jobsQuery = useJobsQuery({ limit: 8 });
  const driftAlertsQuery = useDriftAlertsQuery({ limit: 10 });

  const devices = useMemo(() => devicesQuery.data || [], [devicesQuery.data]);

  const stats = useMemo(() => {
    const deviceStats = deviceStatsQuery.data || {};
    const configurations = historyQuery.data?.configurations || [];
    const totalConfigs = historyQuery.data?.total || 0;
    const deployedCount = configurations.filter((c) => c.status === 'deployed').length;

    return {
      totalDevices: deviceStats.total_devices || devices.length,
      activeDevices:
        deviceStats.active_devices || devices.filter((d) => d.status === 'active').length,
      inactiveDevices:
        deviceStats.inactive_devices || devices.filter((d) => d.status === 'inactive').length,
      maintenanceDevices:
        deviceStats.maintenance_devices ||
        devices.filter((d) => d.status === 'maintenance').length,
      totalConfigurations: totalConfigs,
      deployedConfigurations: deployedCount,
      recentConfigurations: configurations,
      routers: deviceStats.routers || devices.filter((d) => d.type === 'router').length,
      switches: deviceStats.switches || devices.filter((d) => d.type === 'switch').length,
    };
  }, [deviceStatsQuery.data, devices, historyQuery.data]);

  const backupStats = useMemo(() => {
    const backups = backupsQuery.data?.backups || [];
    const totalBackups = backupsQuery.data?.total ?? backups.length;
    return {
      totalBackups,
      manualBackups: backups.filter((b) => b.backup_type === 'manual').length,
      restorePoints: backups.filter((b) => b.is_restore_point).length,
    };
  }, [backupsQuery.data]);

  const pendingApprovals = useMemo(() => {
    const list = generatedConfigsQuery.data?.configurations || [];
    return list.filter((c) => c.approval_status === 'pending');
  }, [generatedConfigsQuery.data]);

  const offlineDevices = useMemo(
    () => devices.filter((d) => d.status !== 'active'),
    [devices]
  );

  const driftAlerts = useMemo(
    () => driftAlertsQuery.data?.logs || [],
    [driftAlertsQuery.data]
  );

  const recentJobs = useMemo(
    () => jobsQuery.data?.jobs || [],
    [jobsQuery.data]
  );
  const queueBackend = jobsQuery.data?.queue?.backend || null;

  const initialLoad =
    devicesQuery.isLoading || historyQuery.isLoading || backupsQuery.isLoading;

  const loading =
    devicesQuery.isFetching ||
    deviceStatsQuery.isFetching ||
    historyQuery.isFetching ||
    generatedConfigsQuery.isFetching ||
    backupsQuery.isFetching ||
    jobsQuery.isFetching ||
    driftAlertsQuery.isFetching;

  const fetchDashboardData = useCallback(() => {
    return Promise.all([
      devicesQuery.refetch(),
      deviceStatsQuery.refetch(),
      historyQuery.refetch(),
      generatedConfigsQuery.refetch(),
      backupsQuery.refetch(),
      jobsQuery.refetch(),
      driftAlertsQuery.refetch(),
    ]);
  }, [
    devicesQuery,
    deviceStatsQuery,
    historyQuery,
    generatedConfigsQuery,
    backupsQuery,
    jobsQuery,
    driftAlertsQuery,
  ]);

  const handleApprovalDecision = useCallback(
    async (config, decision) => {
      setApprovingId(config.id);
      try {
        const response = await axios.post(`/configurations/${config.id}/${decision}`);
        if (response.data?.success) {
          toast.success(
            decision === 'approve'
              ? `Approved configuration for ${config.device_name}`
              : `Rejected configuration for ${config.device_name}`
          );
          await Promise.all([invalidateConfigurations(), invalidateAuditLogs()]);
        }
      } catch (error) {
        toast.error(error.response?.data?.message || `Failed to ${decision} configuration`);
      } finally {
        setApprovingId(null);
      }
    },
    [invalidateAuditLogs, invalidateConfigurations]
  );

  const handleTriggerDriftScan = useCallback(async () => {
    setIsTriggeringDriftScan(true);
    try {
      const response = await axios.post('/jobs/trigger-nightly-backup');
      toast.success(response.data?.message || 'Backup & drift scan job queued!');
      if (response.data?.job) {
        setInspectedJob(response.data.job);
        setInspectedQueueBackend(response.data?.queue?.backend || queueBackend);
      }
      jobsQuery.refetch();
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to queue backup & drift scan');
    } finally {
      setIsTriggeringDriftScan(false);
    }
  }, [jobsQuery, queueBackend]);

  const handleInspectJob = useCallback((job, backend = null) => {
    setInspectedJob(job);
    setInspectedQueueBackend(backend);
  }, []);

  const handleCloseJobDrawer = useCallback(() => {
    setInspectedJob(null);
  }, []);

  const handleJobUpdate = useCallback(
    (updatedJob) => {
      setInspectedJob(updatedJob);
      if (['completed', 'halted', 'failed', 'cancelled'].includes(updatedJob?.status)) {
        invalidateConfigurations();
        invalidateBackups();
        invalidateAuditLogs();
        jobsQuery.refetch();
        driftAlertsQuery.refetch();
      }
    },
    [driftAlertsQuery, invalidateAuditLogs, invalidateBackups, invalidateConfigurations, jobsQuery]
  );

  const getStatusIcon = (status) => {
    switch (status) {
      case 'deployed':
        return <CheckCircleIcon className="h-4 w-4 text-emerald-500 shrink-0" />;
      case 'failed':
        return <XCircleIcon className="h-4 w-4 text-rose-500 shrink-0" />;
      default:
        return <ClockIcon className="h-4 w-4 text-blue-500 shrink-0" />;
    }
  };

  if (initialLoad) {
    return (
      <div className="space-y-4">
        <div className="flex justify-between items-center">
          <div className="space-y-2">
            <div className="skeleton h-8 w-44" />
            <div className="skeleton-text-sm w-64" />
          </div>
          <div className="skeleton h-9 w-24" />
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((idx) => (
            <div key={idx} className="stat-card py-3 space-y-2">
              <div className="skeleton-text-sm w-24" />
              <div className="skeleton h-7 w-16" />
              <div className="skeleton-text-sm w-32" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="card p-4 space-y-2">
            <div className="skeleton h-5 w-40" />
            <div className="skeleton h-16 rounded-xl" />
          </div>
          <div className="card p-4 space-y-2">
            <div className="skeleton h-5 w-40" />
            <div className="skeleton h-16 rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <PageHeader
        title={t('dashboard.title')}
        subtitle={t('dashboard.subtitle')}
        icon={LayoutDashboardIcon}
        iconColor="blue"
        actions={
          <button
            type="button"
            onClick={fetchDashboardData}
            className="btn btn-secondary btn-sm"
            disabled={loading}
          >
            <RefreshCwIcon className={`h-4 w-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            {t('common.refresh')}
          </button>
        }
      />

      {/* Row 1 & 2: Operational KPIs + Actionable 4-Eyes / Drift / Offline Command Strip */}
      <ActionCenterStrip
        stats={stats}
        backupStats={backupStats}
        pendingApprovals={pendingApprovals}
        driftAlerts={driftAlerts}
        offlineDevices={offlineDevices}
        canApprove={canApprove}
        isAdmin={isAdmin}
        approvingId={approvingId}
        onApprovalDecision={handleApprovalDecision}
        isTriggeringDriftScan={isTriggeringDriftScan}
        onTriggerDriftScan={handleTriggerDriftScan}
      />

      {/* Row 3: Fleet Health Matrix (2 cols) + Live Batch Rollouts & Quick Actions (1 col) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <div className="lg:col-span-2 card">
          <div className="card-header py-2.5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              {t('dashboard.deviceHealth')}
            </h3>
            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 bg-emerald-500 rounded-full" /> {t('dashboard.activeLabel')}
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 bg-rose-500 rounded-full" /> {t('dashboard.inactiveLabel')}
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 bg-amber-500 rounded-full" /> {t('dashboard.maintenanceLabel')}
              </span>
            </div>
          </div>
          <div className="card-body py-3">
            {devices.length === 0 ? (
              <div className="empty-state">
                <ServerIcon className="empty-state-icon" />
                <p className="empty-state-title">{t('dashboard.noDevices')}</p>
                <p className="empty-state-description">{t('dashboard.noDevicesDesc')}</p>
              </div>
            ) : (
              <div
                className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 ${spacing.gap}`}
              >
                {devices.slice(0, maxDevices).map((device) => (
                  <button
                    type="button"
                    key={device.id}
                    onClick={() => navigate(`/devices?search=${encodeURIComponent(device.name)}`)}
                    title={`Inspect ${device.name} (${device.ip_address})`}
                    className={`relative w-full p-3 rounded-xl border text-center transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md active:scale-[0.98] focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                      device.status === 'active'
                        ? 'border-emerald-300/80 dark:border-emerald-800/80 bg-emerald-50/40 dark:bg-emerald-950/20'
                        : device.status === 'inactive'
                          ? 'border-rose-300/80 dark:border-rose-800/80 bg-rose-50/50 dark:bg-rose-950/25'
                          : device.status === 'maintenance'
                            ? 'border-amber-300/80 dark:border-amber-800/80 bg-amber-50/50 dark:bg-amber-950/25'
                            : 'border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex flex-col items-center text-center">
                      <DeviceIcon
                        deviceType={device.type}
                        layer={device.layer}
                        className={`h-8 w-8 mb-1.5 ${
                          device.status === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : device.status === 'inactive'
                              ? 'text-rose-600 dark:text-rose-400'
                              : device.status === 'maintenance'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-500'
                        }`}
                      />
                      <p className="text-xs font-semibold text-slate-900 dark:text-white truncate w-full">
                        {device.name}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate w-full tabular-nums">
                        {device.ip_address}
                      </p>
                      {device.protocol === 'restconf' && (
                        <span className="mt-1 px-1.5 py-0.2 rounded text-[9px] font-mono font-semibold bg-violet-100 dark:bg-violet-950/70 text-violet-700 dark:text-violet-300">
                          RESTCONF
                        </span>
                      )}
                    </div>
                    <div
                      className={`absolute top-2 right-2 w-2 h-2 rounded-full ${
                        device.status === 'active'
                          ? 'bg-emerald-500'
                          : device.status === 'inactive'
                            ? 'bg-rose-500'
                            : device.status === 'maintenance'
                              ? 'bg-amber-500'
                              : 'bg-slate-400'
                      }`}
                    />
                  </button>
                ))}
              </div>
            )}
            {devices.length > maxDevices && (
              <p className="mt-3 text-center text-xs text-blue-600 dark:text-blue-400 hover:underline">
                <Link to="/devices">View all {devices.length} devices →</Link>
              </p>
            )}
          </div>
        </div>

        {/* Right Column: Recent Batch Rollouts + Quick Actions */}
        <div className="space-y-4">
          <RecentRolloutsCard
            jobs={recentJobs}
            queueBackend={queueBackend}
            onInspectJob={handleInspectJob}
          />

          <div className="card">
            <div className="card-header py-2.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t('dashboard.quickActions')}
              </h3>
            </div>
            <div className="p-3 space-y-1.5">
              <Link
                to="/configurations"
                className="flex items-center gap-2 p-2.5 rounded-lg bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-950/70 border border-violet-200/70 dark:border-violet-900 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-sm active:scale-[0.98]"
              >
                <CogIcon className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                <span className="text-xs font-medium text-violet-900 dark:text-violet-200">
                  {t('dashboard.generateConfig')}
                </span>
              </Link>
              <Link
                to="/devices"
                className="flex items-center gap-2 p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 border border-blue-200/70 dark:border-blue-900 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-sm active:scale-[0.98]"
              >
                <ServerIcon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span className="text-xs font-medium text-blue-900 dark:text-blue-200">
                  {t('dashboard.manageDevices')}
                </span>
              </Link>
              <Link
                to="/backups"
                className="flex items-center gap-2 p-2.5 rounded-lg bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-950/70 border border-orange-200/70 dark:border-orange-900 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-sm active:scale-[0.98]"
              >
                <ArchiveIcon className="h-4 w-4 text-orange-600 dark:text-orange-400" />
                <span className="text-xs font-medium text-orange-900 dark:text-orange-200">
                  {t('dashboard.backupManagement')}
                </span>
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* Row 4: Recent Configurations */}
      <div className="card">
        <div className="card-header py-2.5 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            {t('dashboard.recentConfigurations')}
          </h3>
          <Link
            to="/configuration-history"
            className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
          >
            {t('dashboard.viewAll')}
          </Link>
        </div>
        <div className="card-body py-2.5">
          {stats.recentConfigurations.length === 0 ? (
            <div className="text-center py-4 text-slate-500 dark:text-slate-400 text-sm">
              {t('dashboard.noConfigs')}
            </div>
          ) : (
            <div className="space-y-1.5">
              {stats.recentConfigurations.slice(0, 4).map((config) => (
                <div
                  key={config.id}
                  className="flex items-center justify-between gap-2 p-2.5 bg-slate-50/80 dark:bg-slate-950/50 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/80 rounded-xl transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {getStatusIcon(config.status)}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {config.device_name}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          ({config.device_type})
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-md">
                        {config.prompt}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge status={config.status} size="sm" dot />
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {config.created_at ? new Date(config.created_at).toLocaleDateString() : ''}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Live Batch Rollout / Drift Scan Inspector Drawer */}
      {inspectedJob && (
        <Suspense fallback={null}>
          <BatchDeployDrawer
            isOpen={Boolean(inspectedJob)}
            onClose={handleCloseJobDrawer}
            initialJob={inspectedJob}
            queueBackend={inspectedQueueBackend}
            onJobUpdate={handleJobUpdate}
          />
        </Suspense>
      )}
    </div>
  );
}

export default Dashboard;
