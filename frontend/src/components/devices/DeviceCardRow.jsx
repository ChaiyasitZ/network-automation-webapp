import { memo } from 'react';
import { PencilIcon, TrashIcon } from 'lucide-react';
import DeviceIcon from '../DeviceIcon';
import StatusBadge from '../ui/StatusBadge';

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
  return (
    <div className="card card-hover">
      <div className="card-body py-2 px-3">
        {/* Responsive Row Layout */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left: Device Info */}
          <div className="flex items-center space-x-2 min-w-0">
            <div
              className={`flex-shrink-0 p-1.5 rounded ${
                device.status === 'active'
                  ? 'bg-green-50 dark:bg-green-900/30 text-green-600 dark:text-green-400'
                  : device.status === 'inactive'
                    ? 'bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400'
                    : 'bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400'
              }`}
            >
              <DeviceIcon
                deviceType={device.type}
                layer={device.layer}
                className="h-10 w-10"
              />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold text-gray-900 dark:text-white">
                  {device.name}
                </span>
                <span className="text-xs px-1.5 py-0.5 bg-gray-100 dark:bg-gray-700 rounded text-gray-500 dark:text-gray-400">
                  {device.type}
                  {device.type === 'switch' &&
                    device.layer &&
                    ` (${device.layer === 'layer-2' ? 'L2' : 'L3'})`}
                </span>
                <span className="text-xs font-mono text-gray-500 dark:text-gray-400 tabular-nums">
                  {device.ip_address}
                </span>
                {device.location && (
                  <span className="text-xs text-gray-400">• {device.location}</span>
                )}
                {device.protocol === 'restconf' && (
                  <span
                    className="text-[11px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-medium"
                    title={`RFC 8040 RESTCONF over HTTPS port ${device.api_port || 443}`}
                  >
                    RESTCONF:{device.api_port || 443}
                  </span>
                )}
                {device.allow_legacy_ssh && (
                  <span
                    className="text-[11px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 font-medium"
                    title="Legacy SSH algorithms enabled for this device"
                  >
                    Legacy SSH
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right: Status + Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={device.status} size="sm" dot />
            {device.ssh_status === 'connected' && (
              <StatusBadge status="connected" label="SSH Connected" size="sm" dot />
            )}

            {(canUseSsh || canWriteDevices) && (
              <div className="hidden sm:block w-px h-5 bg-gray-200 dark:bg-gray-700" />
            )}

            {canUseSsh && (
              <>
                <button
                  onClick={() => onTestConnection(device)}
                  disabled={isTesting}
                  className="btn btn-outline-primary btn-sm"
                  aria-label={`Test ${(device.protocol || 'ssh').toUpperCase()} connection`}
                >
                  {isTesting
                    ? 'Testing...'
                    : device.protocol === 'restconf'
                      ? 'Test RESTCONF'
                      : 'Test SSH'}
                </button>
                {device.protocol !== 'restconf' && (
                  device.ssh_status === 'connected' ? (
                    <button
                      onClick={() => onSshDisconnect(device)}
                      disabled={isConnecting}
                      className="btn btn-warning btn-sm"
                      aria-label="Disconnect SSH"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      onClick={() => onSshConnect(device)}
                      disabled={isConnecting}
                      className="btn btn-success btn-sm"
                      aria-label="Connect SSH"
                    >
                      Connect
                    </button>
                  )
                )}
              </>
            )}
            {canWriteDevices && (
              <>
                <button
                  onClick={() => onEdit(device)}
                  className="btn btn-ghost btn-sm"
                  aria-label="Edit device"
                  title="Edit device"
                >
                  <PencilIcon className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => onDelete(device)}
                  className="btn btn-outline-danger btn-sm"
                  aria-label="Delete device"
                  title="Delete device"
                >
                  <TrashIcon className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export default DeviceCardRow;
