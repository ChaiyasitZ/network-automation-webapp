import { memo } from 'react';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react';
import { Archive, TagIcon, XCircleIcon } from 'lucide-react';

const BackupCreateModal = memo(function BackupCreateModal({
  isOpen,
  onClose,
  onSubmit,
  backupForm,
  setBackupForm,
  devices,
  creating,
  onAddTag,
  onUpdateTag,
  onRemoveTag,
}) {
  return (
    <Dialog open={isOpen} onClose={onClose} className="relative z-50">
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
      />
      <div className="fixed inset-0 flex items-center justify-center p-4 overflow-y-auto modal-scrollbar">
        <DialogPanel
          transition
          className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto modal-scrollbar transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2"
        >
          <form onSubmit={onSubmit}>
            <div className="px-6 py-5 border-b border-gray-100 dark:border-gray-700">
              <DialogTitle as="h3" className="text-xl font-semibold text-gray-900 dark:text-white">
                Create New Backup
              </DialogTitle>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                Create a configuration backup for a network device
              </p>
            </div>

            <div className="px-6 py-4 space-y-4">
              <div>
                <label htmlFor="backup-device" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Device *
                </label>
                <select
                  id="backup-device"
                  required
                  className="input mt-1"
                  value={backupForm.device_id}
                  onChange={(e) => setBackupForm({ ...backupForm, device_id: e.target.value })}
                >
                  <option value="">Select a device...</option>
                  {(devices || []).map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.name} ({device.type}) - {device.ip_address}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="backup-name" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Backup Name *
                </label>
                <input
                  id="backup-name"
                  type="text"
                  required
                  className="input mt-1"
                  placeholder="e.g., Pre-maintenance backup"
                  value={backupForm.backup_name}
                  onChange={(e) => setBackupForm({ ...backupForm, backup_name: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="backup-description" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Description
                </label>
                <textarea
                  id="backup-description"
                  className="input mt-1"
                  rows="2"
                  placeholder="Optional description for this backup..."
                  value={backupForm.description}
                  onChange={(e) => setBackupForm({ ...backupForm, description: e.target.value })}
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="backup-type" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                    Backup Type
                  </label>
                  <select
                    id="backup-type"
                    className="input mt-1"
                    value={backupForm.backup_type}
                    onChange={(e) => setBackupForm({ ...backupForm, backup_type: e.target.value })}
                  >
                    <option value="manual">Manual</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="backup-config-type" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                    Configuration Type
                  </label>
                  <select
                    id="backup-config-type"
                    className="input mt-1"
                    value={backupForm.config_type}
                    onChange={(e) => setBackupForm({ ...backupForm, config_type: e.target.value })}
                  >
                    <option value="running-config">Running Config Only</option>
                    <option value="startup-config">Startup Config Only</option>
                    <option value="both">Both Running &amp; Startup</option>
                  </select>
                </div>
              </div>

              {/* Info Box */}
              <div className="p-4 bg-blue-50 dark:bg-blue-900/30 rounded-lg border border-blue-200 dark:border-blue-700">
                <div className="text-sm text-blue-800 dark:text-blue-300 grid grid-cols-2 gap-4">
                  <div>
                    <div className="font-medium mb-2">Backup Types:</div>
                    <div className="space-y-1 text-xs">
                      <p><Archive className="h-3 w-3 inline mr-1" /><strong>Manual:</strong> On-demand backup</p>
                    </div>
                  </div>
                  <div>
                    <div className="font-medium mb-2">Config Types:</div>
                    <div className="space-y-1 text-xs">
                      <p><strong>Running:</strong> Current active config</p>
                      <p><strong>Startup:</strong> Saved config (boot)</p>
                      <p><strong>Both:</strong> Backup both configs</p>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Tags</label>
                <div className="mt-1 space-y-2">
                  {backupForm.tags.map((tag, index) => (
                    <div key={index} className="flex space-x-2">
                      <input
                        type="text"
                        value={tag}
                        onChange={(e) => onUpdateTag(index, e.target.value)}
                        placeholder="Enter tag"
                        className="input flex-1"
                      />
                      <button
                        type="button"
                        onClick={() => onRemoveTag(index)}
                        className="btn btn-outline-danger btn-sm"
                        aria-label="Remove tag"
                      >
                        <XCircleIcon className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={onAddTag}
                    className="btn btn-secondary btn-sm"
                  >
                    <TagIcon className="h-4 w-4 mr-2" />
                    Add Tag
                  </button>
                </div>
              </div>
            </div>

            <div className="px-6 py-5 bg-gray-50 dark:bg-gray-900 border-t border-gray-100 dark:border-gray-700 flex justify-end space-x-3 rounded-b-2xl">
              <button
                type="button"
                onClick={onClose}
                className="btn btn-secondary btn-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || !backupForm.device_id || !backupForm.backup_name}
                className="btn btn-primary btn-md"
              >
                {creating ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Creating...
                  </>
                ) : (
                  <>
                    <Archive className="h-4 w-4 mr-2" />
                    Create Backup
                  </>
                )}
              </button>
            </div>
          </form>
        </DialogPanel>
      </div>
    </Dialog>
  );
});

export default BackupCreateModal;
