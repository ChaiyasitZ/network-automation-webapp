import { memo, useMemo } from 'react';
import { PencilIcon, TrashIcon, PlugZap, Unplug, Activity } from 'lucide-react';
import DeviceIcon from '../DeviceIcon';
import StatusBadge from '../ui/StatusBadge';
import ActionMenu from '../ui/ActionMenu';
import { useLanguage } from '../../i18n/languageContextValue';

const DeviceCardRow = memo(function DeviceCardRow({
  device,
  isTesting,
  isConnecting,
  canUseSsh = true,
  canWriteDevices = true,
  onTestConnection,
  onSshConnect,
  onSshDisconnect,
  onEdit,
  onDelete,
}) {
  const { t } = useLanguage();
  const isRestconf = device.protocol === 'restconf';

  const overflowItems = useMemo(
    () => [
      {
        key: 'edit',
        label: t('actions.editDevice'),
        icon: PencilIcon,
        onClick: () => onEdit(device),
        hidden: !canWriteDevices,
      },
      {
        key: 'delete',
        label: t('actions.deleteDevice'),
        icon: TrashIcon,
        onClick: () => onDelete(device),
        variant: 'danger',
        dividerBefore: true,
        hidden: !canWriteDevices,
      },
    ],
    [canWriteDevices, device, onDelete, onEdit, t]
  );

  return (
    <div className="card card-hover">
      <div className="card-body py-2.5 px-3.5">
        {/* Responsive Row Layout */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Left: Device Info */}
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex-shrink-0 p-1.5 rounded-lg border ${
                device.status === 'active'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200/70 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400'
                  : device.status === 'inactive'
                    ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200/70 dark:border-rose-800/60 text-rose-600 dark:text-rose-400'
                    : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200/70 dark:border-amber-800/60 text-amber-600 dark:text-amber-400'
              }`}
            >
              <DeviceIcon
                deviceType={device.type}
                layer={device.layer}
                className="h-9 w-9"
              />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {device.name}
                </span>
                <span className="text-[11px] font-medium px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 rounded text-slate-600 dark:text-slate-300 border border-slate-200/60 dark:border-slate-700/60">
                  {device.type}
                  {device.type === 'switch' &&
                    device.layer &&
                    ` (${device.layer === 'layer-2' ? 'L2' : 'L3'})`}
                </span>
                <span className="text-xs font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                  {device.ip_address}
                </span>
                {device.location && (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    • {device.location}
                  </span>
                )}
                {isRestconf && (
                  <span
                    className="text-[11px] px-1.5 py-0.5 rounded bg-violet-100 dark:bg-violet-950/70 text-violet-700 dark:text-violet-300 border border-violet-200/70 dark:border-violet-800/60 font-medium font-mono"
                    title={`RFC 8040 RESTCONF over HTTPS port ${device.api_port || 443}`}
                  >
                    RESTCONF:{device.api_port || 443}
                  </span>
                )}
                {device.allow_legacy_ssh && (
                  <span
                    className="text-[11px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/60 font-medium"
                    title="Legacy SSH algorithms enabled for this device"
                  >
                    Legacy SSH
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right: Status + Calm Primary Actions + Overflow Menu */}
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={device.status} size="sm" dot />
            {device.ssh_status === 'connected' && (
              <StatusBadge status="connected" label="SSH Connected" size="sm" dot />
            )}

            {(canUseSsh || canWriteDevices) && (
              <div className="hidden sm:block w-px h-5 bg-slate-200 dark:bg-slate-700" />
            )}

            {canUseSsh && (
              <>
                <button
                  type="button"
                  onClick={() => onTestConnection(device)}
                  disabled={isTesting}
                  className={isRestconf ? 'btn btn-outline-primary btn-sm' : 'btn btn-secondary btn-sm'}
                  aria-label={`Test ${(device.protocol || 'ssh').toUpperCase()} connection`}
                >
                  <Activity className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                  {isTesting
                    ? t('devices.testing')
                    : isRestconf
                      ? t('devices.testRestconf')
                      : t('devices.testSsh')}
                </button>
                {!isRestconf && (
                  device.ssh_status === 'connected' ? (
                    <button
                      type="button"
                      onClick={() => onSshDisconnect(device)}
                      disabled={isConnecting}
                      className="btn btn-warning btn-sm"
                      aria-label="Disconnect SSH"
                    >
                      <Unplug className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                      {t('devices.disconnect')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSshConnect(device)}
                      disabled={isConnecting}
                      className="btn btn-success btn-sm"
                      aria-label="Connect SSH"
                    >
                      <PlugZap className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                      {t('devices.connect')}
                    </button>
                  )
                )}
              </>
            )}

            {canWriteDevices && (
              <ActionMenu
                items={overflowItems}
                label={`${t('actions.moreActions')} - ${device.name}`}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export default DeviceCardRow;
