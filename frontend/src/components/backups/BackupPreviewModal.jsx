import { memo } from 'react';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react';
import toast from 'react-hot-toast';
import { DownloadIcon, EyeIcon, XCircleIcon } from 'lucide-react';
import VirtualizedCodeViewer from '../VirtualizedCodeViewer';
import { formatDate, formatFileSize, getBackupTypeLabel } from './backupFormatters';

const BackupPreviewModal = memo(function BackupPreviewModal({
  isOpen,
  onClose,
  previewLoading,
  previewData,
  activeTab,
  setActiveTab,
}) {
  const activeConfig = previewData
    ? (activeTab === 'running'
      ? previewData.content?.running_config
      : previewData.content?.startup_config)
    : '';

  const handleDownload = () => {
    if (!previewData) return;
    const filename = `${previewData.backup.backup_name}_${activeTab}_config.txt`;
    const blob = new Blob([activeConfig || ''], { type: 'text/plain' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
    toast.success(`Downloaded ${activeTab} configuration!`);
  };

  return (
    <Dialog open={isOpen} onClose={onClose} className="relative z-50">
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-black/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
      />
      <div className="fixed inset-0 flex items-center justify-center p-4 overflow-y-auto modal-scrollbar">
        <DialogPanel
          transition
          className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-left overflow-hidden shadow-xl max-w-6xl w-full max-h-[90vh] overflow-y-auto modal-scrollbar transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2"
        >
          <div className="px-4 pt-5 pb-4 sm:p-6 sm:pb-4">
            <div className="flex items-center justify-between mb-4">
              <DialogTitle as="h3" className="text-lg leading-6 font-medium text-gray-900 dark:text-white flex items-center">
                <EyeIcon className="h-5 w-5 text-blue-600 dark:text-blue-400 mr-2" />
                Configuration Preview
              </DialogTitle>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close preview"
                className="rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <XCircleIcon className="h-6 w-6" />
              </button>
            </div>

            {previewLoading ? (
              <div className="text-center py-12">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
                <p className="text-gray-600 dark:text-gray-400">Loading configuration preview...</p>
              </div>
            ) : previewData ? (
              <div className="space-y-6">
                {/* Backup Info */}
                <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg">
                  <h4 className="text-sm font-medium text-gray-900 dark:text-white mb-2">Backup Details</h4>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm text-gray-600 dark:text-gray-300 tabular-nums">
                    <div>
                      <span className="font-medium">Name:</span> {previewData.backup.backup_name}
                    </div>
                    <div>
                      <span className="font-medium">Device:</span> {previewData.backup.device_name}
                    </div>
                    <div>
                      <span className="font-medium">Type:</span> {getBackupTypeLabel(previewData.backup.backup_type)}
                    </div>
                    <div>
                      <span className="font-medium">Size:</span> {formatFileSize(previewData.backup.file_size)}
                    </div>
                    <div>
                      <span className="font-medium">Created:</span> {formatDate(previewData.backup.created_at)}
                    </div>
                    <div>
                      <span className="font-medium">Running lines:</span> {previewData.preview.running_config_lines}
                    </div>
                    <div>
                      <span className="font-medium">Startup lines:</span> {previewData.preview.startup_config_lines}
                    </div>
                  </div>
                </div>

                {/* Configuration Tabs */}
                <div className="border-b border-gray-200 dark:border-gray-700">
                  <nav className="-mb-px flex space-x-8">
                    <button
                      type="button"
                      onClick={() => setActiveTab('running')}
                      className={`py-2 px-1 border-b-2 font-medium text-sm ${
                        activeTab === 'running'
                          ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                          : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:border-gray-300 dark:hover:border-gray-600'
                      }`}
                    >
                      Running Configuration ({previewData.preview.running_config_lines} lines)
                    </button>
                    {previewData.content?.has_startup_config && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('startup')}
                        className={`py-2 px-1 border-b-2 font-medium text-sm ${
                          activeTab === 'startup'
                            ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                            : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:border-gray-300 dark:hover:border-gray-600'
                        }`}
                      >
                        Startup Configuration ({previewData.preview.startup_config_lines} lines)
                      </button>
                    )}
                  </nav>
                </div>

                {/* Virtualized Configuration Content */}
                <VirtualizedCodeViewer
                  text={activeConfig || ''}
                  maxHeight={384}
                  emptyMessage="No configuration content available"
                  copyLabel="Copy Config"
                />

                {/* Download Options */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-4 border-t border-gray-200 dark:border-gray-700">
                  <div className="text-sm text-gray-600 dark:text-gray-400">
                    Tip: You can download individual configs or use the Copy Config button above
                  </div>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="btn btn-secondary btn-md"
                  >
                    <DownloadIcon className="h-4 w-4 mr-2" />
                    Download {activeTab === 'running' ? 'Running' : 'Startup'} Config
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-center py-12">
                <XCircleIcon className="h-12 w-12 text-red-400 mx-auto mb-4" />
                <p className="text-gray-600 dark:text-gray-400">Failed to load configuration preview</p>
              </div>
            )}
          </div>

          <div className="px-4 py-3 sm:px-6 sm:flex sm:flex-row-reverse border-t border-gray-100 dark:border-gray-700">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-secondary btn-md w-full sm:w-auto sm:ml-3"
            >
              Close
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
});

export default BackupPreviewModal;
