import { memo, useMemo, useState } from 'react';
import {
  GitCompare,
  XCircleIcon,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircleIcon,
} from 'lucide-react';
import VirtualizedCodeViewer from '../VirtualizedCodeViewer';
import SideBySideDiffViewer from '../SideBySideDiffViewer';
import { buildSideBySideRowsFromDiffLines } from '../../utils/diffUtils';

const DryRunDiffPanel = memo(function DryRunDiffPanel({ dryRunResult, onDismiss }) {
  const [viewMode, setViewMode] = useState('unified');

  const sideBySideRows = useMemo(
    () => buildSideBySideRowsFromDiffLines(dryRunResult?.diff?.lines || []),
    [dryRunResult]
  );

  if (!dryRunResult) return null;

  const baselineTitle =
    dryRunResult.baselineSource === 'live-ssh'
      ? 'Baseline: Live SSH'
      : dryRunResult.baselineSource === 'latest-backup'
        ? 'Baseline: Latest Backup'
        : 'Baseline: None';

  return (
    <div className="bg-gray-50 dark:bg-gray-800/70 rounded-lg p-4 border border-gray-200 dark:border-gray-700 space-y-3 animate-panel-reveal">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitCompare className="h-4 w-4 text-purple-600 dark:text-purple-400" />
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
            Dry-Run & Diff Preview
          </h4>
          <span className="badge badge-info text-xs">{baselineTitle}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <div className="inline-flex rounded-md bg-gray-200 dark:bg-gray-700 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('unified')}
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                viewMode === 'unified'
                  ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Unified
            </button>
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`px-2 py-0.5 rounded font-medium transition-colors ${
                viewMode === 'split'
                  ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Split
            </button>
          </div>
          <span className="px-2 py-0.5 rounded bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300 font-mono">
            +{dryRunResult.diff?.summary?.additions ?? 0}
          </span>
          <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300 font-mono">
            -{dryRunResult.diff?.summary?.removals ?? 0}
          </span>
          <span className="px-2 py-0.5 rounded bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300 font-mono">
            ={dryRunResult.diff?.summary?.unchanged ?? 0}
          </span>
          <button
            type="button"
            onClick={onDismiss}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 ml-1"
            title="Dismiss Dry-Run Preview"
            aria-label="Dismiss Dry-Run Preview"
          >
            <XCircleIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Safety Policy Result */}
      {dryRunResult.safety && (
        <div
          className={`rounded-md p-3 text-xs border ${
            dryRunResult.safety.allowed
              ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-800 dark:text-green-300'
              : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
            {dryRunResult.safety.allowed ? (
              <>
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>Safety Policy Passed</span>
              </>
            ) : (
              <>
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Safety Policy Blocked Dangerous Commands</span>
              </>
            )}
          </div>
          {dryRunResult.safety.violations?.length > 0 && (
            <ul className="mt-1.5 list-disc list-inside space-y-0.5">
              {dryRunResult.safety.violations.map((v, idx) => (
                <li key={idx}>{v.reason || v.line || v}</li>
              ))}
            </ul>
          )}
          {dryRunResult.safety.warnings?.length > 0 && (
            <div className="mt-2 pt-2 border-t border-yellow-200 dark:border-yellow-800/60 text-yellow-800 dark:text-yellow-300">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>Warnings:</span>
              </div>
              <ul className="mt-1 list-disc list-inside space-y-0.5">
                {dryRunResult.safety.warnings.map((w, idx) => (
                  <li key={idx}>{w.reason || w.line || w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Interface Verification Result */}
      {dryRunResult.interfaces?.checked && (
        <div
          className={`rounded-md p-3 text-xs border ${
            dryRunResult.interfaces.blocked
              ? 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-300'
              : 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-800 dark:text-green-300'
          }`}
        >
          {dryRunResult.interfaces.blocked ? (
            <div>
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Interface Mismatch Detected</span>
              </div>
              <ul className="mt-1 list-disc list-inside space-y-0.5">
                {(dryRunResult.interfaces.mismatches || []).map((m, idx) => (
                  <li key={idx}>
                    <span className="font-mono">{m.configInterface}</span>:{' '}
                    {m.suggestion ? `did you mean ${m.suggestion}?` : m.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 font-medium">
              <CheckCircleIcon className="h-4 w-4 shrink-0" />
              <span>
                Interfaces verified ({dryRunResult.interfaces.matched?.length ?? 0} matched against
                device)
              </span>
            </div>
          )}
        </div>
      )}

      {/* Rollback Readiness */}
      {dryRunResult.rollbackReadiness?.note && (
        <div className="text-xs text-gray-600 dark:text-gray-400 bg-white dark:bg-gray-900/50 rounded px-3 py-2 border border-gray-200 dark:border-gray-700">
          <span className="font-medium text-gray-800 dark:text-gray-200">
            Rollback Readiness ({dryRunResult.rollbackReadiness.recommendedMethod}):
          </span>{' '}
          {dryRunResult.rollbackReadiness.note}
        </div>
      )}

      {/* Diff Lines (Unified or Side-by-Side) */}
      <div key={viewMode} className="animate-fade-in">
        {viewMode === 'split' ? (
          <SideBySideDiffViewer
            rows={sideBySideRows}
            leftTitle={baselineTitle}
            rightTitle="Proposed CLI"
            maxHeight={280}
            emptyMessage="No configuration differences detected."
          />
        ) : (
          <VirtualizedCodeViewer
            diffLines={dryRunResult.diff?.lines || []}
            maxHeight={280}
            emptyMessage="No configuration differences detected."
            showLineNumbers={true}
            copyLabel="Copy Diff"
          />
        )}
      </div>
    </div>
  );
});

export default DryRunDiffPanel;
