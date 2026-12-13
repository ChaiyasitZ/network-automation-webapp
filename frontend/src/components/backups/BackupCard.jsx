import { memo, useMemo } from 'react';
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
import ActionMenu from '../ui/ActionMenu';
import { useLanguage } from '../../i18n/languageContextValue';
import {
  formatDate,
  formatFileSize,
  getBackupTypeLabel,
} from './backupFormatters';

const renderBackupTypeIcon = (type) => {
  switch (type) {
    case 'manual':
      return <Archive className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />;
    case 'pre_change':
      return <ShieldIcon className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />;
    default:
      return <FolderIcon className="h-4 w-4 text-slate-600 dark:text-slate-400 shrink-0" />;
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
  const { t } = useLanguage();

  const overflowItems = useMemo(
    () => [
      {
        key: 'restore-point',
        label: t('actions.setRestorePoint'),
        icon: ShieldIcon,
        onClick: () => onSetRestorePoint(backup),
        hidden: !canCreateBackup || Boolean(backup.is_restore_point),
      },
      {
        key: 'delete',
        label: t('actions.deleteBackup'),
        icon: TrashIcon,
        onClick: () => onDelete(backup),
        variant: 'danger',
        dividerBefore: canCreateBackup && !backup.is_restore_point,
        hidden: !canDeleteBackup,
      },
    ],
    [backup, canCreateBackup, canDeleteBackup, onDelete, onSetRestorePoint, t]
  );

  return (
    <div className="h-full bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 hover:shadow-md hover:border-slate-300 dark:hover:border-slate-700 hover:-translate-y-0.5 transition-all duration-200 ease-out flex flex-col">
      {/* Card Header */}
      <div className="p-3.5">
        <div className="flex items-center justify-between mb-2 gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {renderBackupTypeIcon(backup.backup_type)}
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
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
              <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-violet-100 dark:bg-violet-950/70 text-violet-700 dark:text-violet-300 border border-violet-200/60 dark:border-violet-800/60">
                {renderConfigTypeLabel(backup.config_type)}
              </span>
            )}
            {backup.is_restore_point && (
              <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 border border-amber-200/60 dark:border-amber-800/60">
                <ShieldIcon className="h-3 w-3 inline mr-0.5" />RP
              </span>
            )}
          </div>
        </div>

        {/* Device & metadata */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span className="flex items-center gap-1">
            <ServerIcon className="h-3 w-3" />
            {backup.device_name}
          </span>
          <span className="tabular-nums font-mono">{formatFileSize(backup.file_size)}</span>
          <span className="tabular-nums">{formatDate(backup.createdAt || backup.created_at)}</span>
        </div>
      </div>

      {/* Card Footer — Calm Primary Actions + Destructive Overflow */}
      <div className="px-3.5 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 rounded-b-xl mt-auto">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onPreview(backup)}
            className="btn btn-secondary btn-sm"
            aria-label={`Preview ${backup.backup_name}`}
          >
            <EyeIcon className="h-3.5 w-3.5 mr-1.5" />
            {t('actions.previewBackup')}
          </button>

          <div className="flex items-center gap-1.5">
            {canRestoreBackup ? (
              <button
                type="button"
                onClick={() => onRestore(backup)}
                className="btn btn-outline-primary btn-sm"
              >
                <UploadIcon className="h-3.5 w-3.5 mr-1" />
                {t('actions.restoreBackup')}
              </button>
            ) : (
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                {t('actions.readOnly')}
              </span>
            )}

            <ActionMenu
              items={overflowItems}
              label={`${t('actions.moreActions')} - ${backup.backup_name}`}
            />
          </div>
        </div>
      </div>
    </div>
  );
});

export default BackupCard;
