import { memo } from 'react';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react';
import { AlertTriangleIcon, UploadIcon, XCircleIcon } from 'lucide-react';
import { formatDate, formatFileSize } from './backupFormatters';

const BackupRestoreModal = memo(function BackupRestoreModal({
  isOpen,
  onClose,
  selectedBackup,
  restoreForm,
  setRestoreForm,
  restoring,
  onConfirmRestore,
}) {
  return (
    <Dialog open={isOpen && Boolean(selectedBackup)} onClose={onClose} className="relative z-50">
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-black/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
      />
      <div className="fixed inset-0 flex items-center justify-center p-4 overflow-y-auto modal-scrollbar">
        <DialogPanel
          transition
          className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-left overflow-hidden shadow-xl max-w-lg w-full transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2"
        >
          {selectedBackup && (
            <>
              <div className="px-4 pt-5 pb-4 sm:p-6 sm:pb-4">
                <div className="flex items-center justify-between mb-4">
                  <DialogTitle as="h3" className="text-lg leading-6 font-medium text-gray-900 dark:text-white">
                    Restore Configuration
                  </DialogTitle>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close restore modal"
                    className="rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <XCircleIcon className="h-6 w-6" />
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-700 rounded-lg p-4">
                    <div className="flex items-start">
                      <AlertTriangleIcon className="h-5 w-5 text-yellow-600 dark:text-yellow-400 mr-2 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-sm font-medium text-yellow-800 dark:text-yellow-300">Warning</p>
                        <p className="text-sm text-yellow-700 dark:text-yellow-400 mt-1">
                          This will replace the current configuration on the device. Make sure you have a recent backup if needed.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg">
                    <h4 className="text-sm font-medium text-gray-900 dark:text-white mb-2">Backup Details</h4>
                    <div className="space-y-1 text-sm text-gray-600 dark:text-gray-300 tabular-nums">
                      <p><strong>Name:</strong> {selectedBackup.backup_name}</p>
                      <p><strong>Device:</strong> {selectedBackup.device_name} ({selectedBackup.device_type})</p>
                      <p><strong>Created:</strong> {formatDate(selectedBackup.createdAt || selectedBackup.created_at)}</p>
                      <p><strong>Size:</strong> {formatFileSize(selectedBackup.file_size)}</p>
                    </div>
                  </div>

                  <form id="restore-backup-form" onSubmit={onConfirmRestore} className="space-y-4">
                    <div>
                      <label htmlFor="restore-type" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                        Restore Type
                      </label>
                      <select
                        id="restore-type"
                        value={restoreForm.restore_type}
                        onChange={(e) => setRestoreForm({ ...restoreForm, restore_type: e.target.value })}
                        className="input"
                      >
                        <option value="running">Running Configuration Only</option>
                        <option value="startup">Startup Configuration Only</option>
                        <option value="both">Both Running and Startup</option>
                      </select>
                    </div>

                    <div className="flex items-center">
                      <input
                        type="checkbox"
                        id="create_checkpoint"
                        checked={restoreForm.create_checkpoint}
                        onChange={(e) => setRestoreForm({ ...restoreForm, create_checkpoint: e.target.checked })}
                        className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 dark:border-gray-600 rounded"
                      />
                      <label htmlFor="create_checkpoint" className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                        Create checkpoint before restore (recommended)
                      </label>
                    </div>

                    <div className="text-xs text-gray-500 dark:text-gray-400 bg-blue-50 dark:bg-blue-900/30 p-3 rounded-lg">
                      <p>A checkpoint will automatically backup the current configuration before applying the restore.</p>
                    </div>
                  </form>
                </div>
              </div>

              <div className="px-4 py-3 sm:px-6 sm:flex sm:flex-row-reverse border-t border-gray-100 dark:border-gray-700">
                <button
                  type="submit"
                  form="restore-backup-form"
                  disabled={restoring}
                  className="btn btn-warning btn-md w-full sm:w-auto sm:ml-3"
                >
                  {restoring ? (
                    <>
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                      Restoring...
                    </>
                  ) : (
                    <>
                      <UploadIcon className="h-4 w-4 mr-2" />
                      Restore Configuration
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-secondary btn-md w-full sm:w-auto mt-3 sm:mt-0 sm:ml-3"
                >
                  Cancel
                </button>
              </div>
            </>
          )}
        </DialogPanel>
      </div>
    </Dialog>
  );
});

export default BackupRestoreModal;
