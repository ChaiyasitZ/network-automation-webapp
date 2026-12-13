import { useMemo, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { 
  ServerIcon, 
  CogIcon, 
  CheckCircleIcon, 
  XCircleIcon,
  ClockIcon,
  ActivityIcon,
  LayoutDashboardIcon,
  RefreshCwIcon,
  ArchiveIcon
} from 'lucide-react';
import DeviceIcon from '../components/DeviceIcon';
import { PageHeader, StatusBadge } from '../components/ui';
import { useResponsive } from '../hooks/useResponsive';
import { useLanguage } from '../i18n/languageContextValue';
import {
  useDevicesQuery,
  useDeviceStatsQuery,
  useConfigurationHistoryQuery,
  useBackupsQuery,
} from '../hooks/useApiQueries';

function Dashboard() {
  const navigate = useNavigate();
  const { getItemsPerPage, getSpacing } = useResponsive();
  const { t } = useLanguage();
  const maxDevices = getItemsPerPage('dashboard');
  const spacing = getSpacing();

  const devicesQuery = useDevicesQuery();
  const deviceStatsQuery = useDeviceStatsQuery();
  const historyQuery = useConfigurationHistoryQuery({ limit: 5 });
  const backupsQuery = useBackupsQuery({ limit: 100 });

  const devices = useMemo(() => devicesQuery.data || [], [devicesQuery.data]);

  const stats = useMemo(() => {
    const deviceStats = deviceStatsQuery.data || {};
    const configurations = historyQuery.data?.configurations || [];
    const totalConfigs = historyQuery.data?.total || 0;
    const deployedCount = configurations.filter(c => c.status === 'deployed').length;

    return {
      totalDevices: deviceStats.total_devices || devices.length,
      activeDevices: deviceStats.active_devices || devices.filter(d => d.status === 'active').length,
      inactiveDevices: deviceStats.inactive_devices || devices.filter(d => d.status === 'inactive').length,
      maintenanceDevices: deviceStats.maintenance_devices || devices.filter(d => d.status === 'maintenance').length,
      totalConfigurations: totalConfigs,
      deployedConfigurations: deployedCount,
      recentConfigurations: configurations,
      routers: deviceStats.routers || devices.filter(d => d.type === 'router').length,
      switches: deviceStats.switches || devices.filter(d => d.type === 'switch').length
    };
  }, [deviceStatsQuery.data, devices, historyQuery.data]);

  const backupStats = useMemo(() => {
    const backups = backupsQuery.data?.backups || [];
    const totalBackups = backupsQuery.data?.total ?? backups.length;
    return {
      totalBackups,
      manualBackups: backups.filter(b => b.backup_type === 'manual').length,
      restorePoints: backups.filter(b => b.is_restore_point).length
    };
  }, [backupsQuery.data]);

  const initialLoad =
    devicesQuery.isLoading ||
    historyQuery.isLoading ||
    backupsQuery.isLoading;

  const loading =
    devicesQuery.isFetching ||
    deviceStatsQuery.isFetching ||
    historyQuery.isFetching ||
    backupsQuery.isFetching;

  const fetchDashboardData = useCallback(() => {
    return Promise.all([
      devicesQuery.refetch(),
      deviceStatsQuery.refetch(),
      historyQuery.refetch(),
      backupsQuery.refetch(),
    ]);
  }, [devicesQuery, deviceStatsQuery, historyQuery, backupsQuery]);

  const getStatusIcon = (status) => {
    switch (status) {
      case 'deployed':
        return <CheckCircleIcon className="h-4 w-4 text-green-600" />;
      case 'failed':
        return <XCircleIcon className="h-4 w-4 text-red-600" />;
      default:
        return <ClockIcon className="h-4 w-4 text-blue-600" />;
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
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 card p-4 space-y-3">
            <div className="skeleton h-5 w-32" />
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
              {[1, 2, 3, 4].map((idx) => (
                <div key={idx} className="skeleton h-24 rounded-xl" />
              ))}
            </div>
          </div>
          <div className="card p-4 space-y-2">
            <div className="skeleton h-5 w-28" />
            <div className="skeleton h-10 rounded-lg" />
            <div className="skeleton h-10 rounded-lg" />
            <div className="skeleton h-10 rounded-lg" />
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

      {/* Stats Cards - Row 1: Core Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="stat-card py-3 stagger-item" style={{ '--stagger-index': 0 }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">{t('dashboard.totalDevices')}</p>
              <p className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">{stats.totalDevices}</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">{stats.routers} routers • {stats.switches} switches</p>
            </div>
            <div className="stat-icon-blue">
              <ServerIcon className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="stat-card py-3 stagger-item" style={{ '--stagger-index': 1 }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">{t('dashboard.deviceStatus')}</p>
              <p className="text-xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{stats.activeDevices} Active</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                {stats.inactiveDevices > 0 ? `${stats.inactiveDevices} inactive` : t('dashboard.allOnline')}
              </p>
            </div>
            <div className="stat-icon-green">
              <ActivityIcon className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="stat-card py-3 stagger-item" style={{ '--stagger-index': 2 }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">{t('dashboard.configurations')}</p>
              <p className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">{stats.totalConfigurations}</p>
            </div>
            <div className="stat-icon-purple">
              <CogIcon className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="stat-card py-3 stagger-item" style={{ '--stagger-index': 3 }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">{t('dashboard.backups')}</p>
              <p className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">{backupStats.totalBackups}</p>
              <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">{backupStats.restorePoints} restore points</p>
            </div>
            <div className="stat-icon-orange">
              <ArchiveIcon className="h-5 w-5" />
            </div>
          </div>
        </div>
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Device Health - Left Side (2 columns) */}
        <div className="lg:col-span-2 card">
          <div className="card-header py-2.5 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{t('dashboard.deviceHealth')}</h3>
            <div className="flex items-center gap-3 text-xs text-gray-600 dark:text-gray-400">
              <span className="flex items-center gap-1"><span className="w-2 h-2 bg-green-500 rounded-full"></span> Active</span>
              <span className="flex items-center gap-1"><span className="w-2 h-2 bg-red-500 rounded-full"></span> Inactive</span>
              <span className="flex items-center gap-1"><span className="w-2 h-2 bg-amber-500 rounded-full"></span> Maintenance</span>
            </div>
          </div>
          <div className="card-body py-3">
            {devices.length === 0 ? (
              <div className="empty-state">
                <ServerIcon className="empty-state-icon" />
                <p className="empty-state-title">No devices found</p>
                <p className="empty-state-description">
                  Add devices to start monitoring your network
                </p>
              </div>
            ) : (
              <div className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 ${spacing.gap}`}>
                {devices.slice(0, maxDevices).map((device) => (
                  <button
                    type="button"
                    key={device.id}
                    onClick={() => navigate(`/devices?search=${encodeURIComponent(device.name)}`)}
                    title={`Inspect ${device.name} (${device.ip_address})`}
                    className={`relative w-full p-3 rounded-xl border-2 text-center transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md active:scale-[0.98] focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                      device.status === 'active' ? 'border-green-300 dark:border-green-700 bg-green-50/50 dark:bg-green-900/20' :
                      device.status === 'inactive' ? 'border-red-300 dark:border-red-700 bg-red-50/50 dark:bg-red-900/20' :
                      device.status === 'maintenance' ? 'border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-900/20' :
                      'border-gray-300 dark:border-gray-600 bg-gray-50/50 dark:bg-gray-800/50'
                    }`}
                  >
                    <div className="flex flex-col items-center text-center">
                      <DeviceIcon 
                        deviceType={device.type} 
                        layer={device.layer}
                        className={`h-8 w-8 mb-2 ${
                          device.status === 'active' ? 'text-green-600' :
                          device.status === 'inactive' ? 'text-red-600' :
                          device.status === 'maintenance' ? 'text-amber-600' :
                          'text-gray-600'
                        }`}
                      />
                      <p className="text-xs font-semibold text-gray-900 dark:text-white truncate w-full">{device.name}</p>
                      <p className="text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate w-full tabular-nums">{device.ip_address}</p>
                    </div>
                    <div className={`absolute top-2 right-2 w-2 h-2 rounded-full ${
                      device.status === 'active' ? 'bg-green-500' :
                      device.status === 'inactive' ? 'bg-red-500' :
                      device.status === 'maintenance' ? 'bg-amber-500' :
                      'bg-gray-400'
                    }`}></div>
                  </button>
                ))}
              </div>
            )}
            {devices.length > maxDevices && (
              <p className="mt-2 text-center text-xs text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300">
                <Link to="/devices">View all {devices.length} devices →</Link>
              </p>
            )}
          </div>
        </div>

        {/* Quick Actions - Right Side (1 column) */}
        <div className="card">
          <div className="card-header py-2.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{t('dashboard.quickActions')}</h3>
          </div>
          <div className="p-3 space-y-1.5">
            <Link to="/devices" className="flex items-center gap-2 p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 border border-blue-200/70 dark:border-blue-900 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-sm active:scale-[0.98]">
              <ServerIcon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span className="text-xs font-medium text-blue-900 dark:text-blue-200">{t('dashboard.manageDevices')}</span>
            </Link>
            <Link to="/configurations" className="flex items-center gap-2 p-2.5 rounded-lg bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-950/70 border border-violet-200/70 dark:border-violet-900 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-sm active:scale-[0.98]">
              <CogIcon className="h-4 w-4 text-violet-600 dark:text-violet-400" />
              <span className="text-xs font-medium text-violet-900 dark:text-violet-200">{t('dashboard.generateConfig')}</span>
            </Link>
            <Link to="/backups" className="flex items-center gap-2 p-2.5 rounded-lg bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-950/70 border border-orange-200/70 dark:border-orange-900 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-sm active:scale-[0.98]">
              <ArchiveIcon className="h-4 w-4 text-orange-600 dark:text-orange-400" />
              <span className="text-xs font-medium text-orange-900 dark:text-orange-200">{t('dashboard.backupManagement')}</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Recent Configurations */}
      <div className="card">
        <div className="card-header py-2.5 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{t('dashboard.recentConfigurations')}</h3>
          <Link to="/configuration-history" className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300">{t('dashboard.viewAll')}</Link>
        </div>
        <div className="card-body py-2">
          {stats.recentConfigurations.length === 0 ? (
            <div className="text-center py-4 text-gray-500 text-sm">No configurations yet</div>
          ) : (
            <div className="space-y-1">
              {stats.recentConfigurations.slice(0, 3).map((config) => (
                <div key={config.id} className="flex items-center justify-between p-2 bg-gray-50/80 dark:bg-gray-800/50 hover:bg-gray-100/80 dark:hover:bg-gray-700/50 rounded-lg">
                  <div className="flex items-center gap-2">
                    {getStatusIcon(config.status)}
                    <div>
                      <span className="text-xs font-semibold text-gray-900 dark:text-white">{config.device_name}</span>
                      <span className="text-xs text-gray-500 dark:text-gray-400 ml-1">({config.device_type})</span>
                      <p className="text-xs text-gray-500 dark:text-gray-400 truncate max-w-sm">{config.prompt.substring(0, 50)}...</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={config.status} size="sm" />
                    <span className="text-xs text-gray-400">
                      {config.created_at ? new Date(config.created_at).toLocaleDateString() : ''}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default Dashboard; 