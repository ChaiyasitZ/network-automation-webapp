import { memo } from 'react';
import {
  Archive,
  EyeIcon,
  FolderIcon,
  ServerIcon,
  ShieldIcon,
  TrashIcon,
  UploadIcon,
} from 'lucide-react';
import StatusBadge from '../ui/StatusBadge';
import {
  formatDate,
  formatFileSize,
  getBackupTypeLabel,
} from './backupFormatters';

const renderBackupTypeIcon = (type) => {
  switch (type) {
    case 'manual':
      return <Archive className="h-4 w-4 text-blue-600 dark:text-blue-400" />;
    case 'pre_change':
      return <ShieldIcon className="h-4 w-4 text-amber-600 dark:text-amber-400" />;
    default:
      return <FolderIcon className="h-4 w-4 text-gray-600 dark:text-gray-400" />;
  }
};

const renderConfigTypeLabel = (configType) => {
  if (configType === 'running-config') return 'Running';
  if (configType === 'startup-config') return 'Startup';
  return 'Both';
};

const BackupCard = memo(function BackupCard({
  backup,
  canCreateBackup = true,
  canRestoreBackup = true,
  canDeleteBackup = true,
  onRestore,
  onPreview,
  onSetRestorePoint,
  onDelete,
}) {
  return (
    <div className="h-full bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 ease-out flex flex-col">
      {/* Card Header */}
      <div className="p-3">
        <div className="flex items-center justify-between mb-2 gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {renderBackupTypeIcon(backup.backup_type)}
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white truncate">
              {backup.backup_name}
            </h3>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <StatusBadge
              status={backup.backup_type}
              label={getBackupTypeLabel(backup.backup_type)}
              size="sm"
            />
            {backup.config_type && (
              <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300">
                {renderConfigTypeLabel(backup.config_type)}
              </span>
            )}
            {backup.is_restore_point && (
              <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-orange-100 dark:bg-orange-900/50 text-orange-700 dark:text-orange-300">
                <ShieldIcon className="h-3 w-3 inline mr-0.5" />RP
              </span>
            )}
          </div>
        </div>

        {/* Device & metadata */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
          <span className="flex items-center gap-1">
            <ServerIcon className="h-3 w-3" />
            {backup.device_name}
          </span>
          <span className="tabular-nums">{formatFileSize(backup.file_size)}</span>
          <span className="tabular-nums">{formatDate(backup.createdAt || backup.created_at)}</span>
        </div>
      </div>

      {/* Card Footer */}
      <div className="px-3 py-2 border-t border-gray-100 dark:border-gray-700 mt-auto">
        <div className="flex items-center justify-between">
          {canRestoreBackup ? (
            <button
              type="button"
              onClick={() => onRestore(backup)}
              className="btn btn-primary btn-sm"
            >
              <UploadIcon className="h-3 w-3 mr-1" />Restore
            </button>
          ) : (
            <span className="text-[11px] text-gray-400 dark:text-gray-500">Read-only</span>
          )}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onPreview(backup)}
              className="btn btn-secondary btn-sm"
              title="Preview"
              aria-label="Preview backup"
            >
              <EyeIcon className="h-3.5 w-3.5" />
            </button>
            {canCreateBackup && !backup.is_restore_point && (
              <button
                type="button"
                onClick={() => onSetRestorePoint(backup)}
                className="btn btn-secondary btn-sm"
                title="Set Restore Point"
                aria-label="Set restore point"
              >
                <ShieldIcon className="h-3.5 w-3.5" />
              </button>
            )}
            {canDeleteBackup && (
              <button
                type="button"
                onClick={() => onDelete(backup)}
                className="btn btn-danger btn-sm"
                title="Delete"
                aria-label="Delete backup"
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export default BackupCard;
