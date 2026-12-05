import { memo, useState, useEffect, useMemo } from 'react';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react';
import axios from 'axios';
import { ArrowLeftRight, GitCompare, XCircleIcon } from 'lucide-react';
import VirtualizedCodeViewer from '../VirtualizedCodeViewer';
import SideBySideDiffViewer from '../SideBySideDiffViewer';
import { computeLineDiff } from '../../utils/diffUtils';

const BackupCompareModal = memo(function BackupCompareModal({
  isOpen,
  onClose,
  backups = [],
}) {
  const [leftId, setLeftId] = useState('');
  const [rightId, setRightId] = useState('');
  const [configScope, setConfigScope] = useState('running');
  const [viewMode, setViewMode] = useState('split');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [leftData, setLeftData] = useState(null);
  const [rightData, setRightData] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    if (backups.length >= 2) {
      setLeftId((prev) =>
        prev && backups.some((b) => String(b.id) === String(prev))
          ? prev
          : String(backups[1].id)
      );
      setRightId((prev) =>
        prev && backups.some((b) => String(b.id) === String(prev))
          ? prev
          : String(backups[0].id)
      );
    } else if (backups.length === 1) {
      setLeftId(String(backups[0].id));
      setRightId('');
    }
  }, [isOpen, backups]);

  useEffect(() => {
    if (!isOpen || !leftId || !rightId || leftId === rightId) {
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([
      axios.get(`/backups/${leftId}/preview`),
      axios.get(`/backups/${rightId}/preview`),
    ])
      .then(([leftRes, rightRes]) => {
        if (cancelled) return;
        setLeftData(leftRes.data);
        setRightData(rightRes.data);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.response?.data?.message || err.message || 'Failed to load backup previews');
        setLeftData(null);
        setRightData(null);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, leftId, rightId]);

  const leftConfig = useMemo(() => {
    if (!leftData?.content) return '';
    return configScope === 'startup'
      ? leftData.content.startup_config || ''
      : leftData.content.running_config || '';
  }, [leftData, configScope]);

  const rightConfig = useMemo(() => {
    if (!rightData?.content) return '';
    return configScope === 'startup'
      ? rightData.content.startup_config || ''
      : rightData.content.running_config || '';
  }, [rightData, configScope]);

  const diffResult = useMemo(
    () => computeLineDiff(leftConfig, rightConfig),
    [leftConfig, rightConfig]
  );

  const leftTitle = leftData?.backup
    ? `${leftData.backup.backup_name} (${leftData.backup.device_name})`
    : 'Baseline Backup';
  const rightTitle = rightData?.backup
    ? `${rightData.backup.backup_name} (${rightData.backup.device_name})`
    : 'Target Backup';

  const handleSwap = () => {
    setLeftId(rightId);
    setRightId(leftId);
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
          className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-2xl max-w-6xl w-full max-h-[90vh] flex flex-col overflow-hidden transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2"
        >
          {/* Header */}
          <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
            <DialogTitle as="h3" className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <GitCompare className="h-5 w-5 text-orange-500" />
              Compare Backups
            </DialogTitle>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close compare modal"
              className="rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <XCircleIcon className="h-6 w-6" />
            </button>
          </div>

          {/* Controls */}
          <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-700 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 items-end">
              <div>
                <label htmlFor="compare-left" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                  Baseline (Left)
                </label>
                <select
                  id="compare-left"
                  value={leftId}
                  onChange={(e) => setLeftId(e.target.value)}
                  className="input text-sm"
                >
                  <option value="">Select baseline backup...</option>
                  {backups.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.backup_name} — {b.device_name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleSwap}
                disabled={!leftId || !rightId}
                title="Swap Baseline and Target"
                aria-label="Swap Baseline and Target"
                className="btn btn-secondary btn-md self-center md:self-end"
              >
                <ArrowLeftRight className="h-4 w-4" />
              </button>

              <div>
                <label htmlFor="compare-right" className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                  Target (Right)
                </label>
                <select
                  id="compare-right"
                  value={rightId}
                  onChange={(e) => setRightId(e.target.value)}
                  className="input text-sm"
                >
                  <option value="">Select target backup...</option>
                  {backups.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.backup_name} — {b.device_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="inline-flex rounded-lg bg-gray-200 dark:bg-gray-800 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setConfigScope('running')}
                  className={`px-3 py-1 rounded-md font-medium transition-colors ${
                    configScope === 'running'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Running Config
                </button>
                <button
                  type="button"
                  onClick={() => setConfigScope('startup')}
                  className={`px-3 py-1 rounded-md font-medium transition-colors ${
                    configScope === 'startup'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Startup Config
                </button>
              </div>

              <div className="inline-flex rounded-lg bg-gray-200 dark:bg-gray-800 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('split')}
                  className={`px-3 py-1 rounded-md font-medium transition-colors ${
                    viewMode === 'split'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Split
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('unified')}
                  className={`px-3 py-1 rounded-md font-medium transition-colors ${
                    viewMode === 'unified'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Unified
                </button>
              </div>
            </div>
          </div>

          {/* Diff Body */}
          <div className="p-6 overflow-y-auto modal-scrollbar flex-1">
            {backups.length < 2 ? (
              <div className="text-center py-10 text-sm text-gray-500 dark:text-gray-400">
                At least 2 backups are required to compare configurations.
              </div>
            ) : !leftId || !rightId || leftId === rightId ? (
              <div className="text-center py-10 text-sm text-gray-500 dark:text-gray-400">
                Select two different backups to inspect line-by-line differences.
              </div>
            ) : loading ? (
              <div className="text-center py-12">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto mb-3" />
                <p className="text-sm text-gray-500 dark:text-gray-400">Loading backup configurations...</p>
              </div>
            ) : error ? (
              <div className="p-4 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-700 rounded-lg text-sm text-red-700 dark:text-red-300">
                {error}
              </div>
            ) : viewMode === 'split' ? (
              <SideBySideDiffViewer
                rows={diffResult.rows}
                leftTitle={leftTitle}
                rightTitle={rightTitle}
                maxHeight={420}
                emptyMessage="Both backups have identical configurations for this scope."
              />
            ) : (
              <VirtualizedCodeViewer
                diffLines={diffResult.diffLines}
                maxHeight={420}
                emptyMessage="Both backups have identical configurations for this scope."
                showLineNumbers={true}
                copyLabel="Copy Diff"
              />
            )}
          </div>

          {/* Footer */}
          <div className="px-6 py-3 bg-gray-50 dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 flex justify-end">
            <button type="button" onClick={onClose} className="btn btn-secondary btn-md">
              Close
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
});

export default BackupCompareModal;
