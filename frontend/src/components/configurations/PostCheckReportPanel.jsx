import { memo } from 'react';
import {
  Activity,
  CheckCircleIcon,
  AlertTriangle,
  RotateCcw,
  ShieldCheck,
  XCircleIcon,
  ArrowRight,
} from 'lucide-react';

function formatMethodLabel(method) {
  switch (method) {
    case 'configure_revert_now':
      return 'IOS Revert Now (Dead-Man\'s Switch)';
    case 'nxos_checkpoint':
      return 'NX-OS Checkpoint Rollback';
    case 'pre_change_snapshot':
      return 'Pre-Change Snapshot Restore';
    default:
      return method || 'Auto-Rollback';
  }
}

const MetricTile = ({ label, before, after }) => {
  const b = before ?? 0;
  const a = after ?? 0;
  const regressed = a < b;
  const improved = a > b;

  return (
    <div
      className={`rounded-md p-2.5 border text-xs ${
        regressed
          ? 'bg-red-50/70 dark:bg-red-900/20 border-red-200 dark:border-red-800'
          : improved
            ? 'bg-green-50/70 dark:bg-green-900/20 border-green-200 dark:border-green-800'
            : 'bg-white dark:bg-gray-900/50 border-gray-200 dark:border-gray-700'
      }`}
    >
      <div className="text-[11px] font-medium text-gray-500 dark:text-gray-400">{label}</div>
      <div className="mt-1 flex items-center gap-1.5 font-mono text-sm font-semibold tabular-nums">
        <span className="text-gray-700 dark:text-gray-300">{b}</span>
        <ArrowRight className="h-3.5 w-3.5 text-gray-400 shrink-0" />
        <span
          className={
            regressed
              ? 'text-red-600 dark:text-red-400'
              : improved
                ? 'text-green-600 dark:text-green-400'
                : 'text-gray-900 dark:text-white'
          }
        >
          {a}
        </span>
      </div>
    </div>
  );
};

const PostCheckReportPanel = memo(function PostCheckReportPanel({
  report,
  autoRollback = null,
  protection = null,
  onDismiss = null,
}) {
  if (!report && !autoRollback) return null;

  const passed = report ? Boolean(report.passed) : false;
  const metrics = report?.metrics || null;
  const regressions = report?.regressions || [];
  const improvements = report?.improvements || [];

  return (
    <div className="bg-gray-50 dark:bg-gray-800/70 rounded-lg p-4 border border-gray-200 dark:border-gray-700 space-y-3 animate-panel-reveal">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
            Operational Post-Check & Protection
          </h4>
          {report && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                passed
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                  : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
              }`}
            >
              {passed ? (
                <>
                  <CheckCircleIcon className="h-3.5 w-3.5" />
                  Passed
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {report.regressionCount || regressions.length} Regression(s)
                </>
              )}
            </span>
          )}
          {autoRollback?.triggered && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                autoRollback.success
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                  : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
              }`}
            >
              <RotateCcw className="h-3 w-3" />
              {autoRollback.success ? 'Auto-Rolled Back' : 'Auto-Rollback Failed'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {protection?.revert_timer_used && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-[11px] font-medium">
              <ShieldCheck className="h-3 w-3" />
              Revert Timer {protection.revert_timer_minutes}m
            </span>
          )}
          {protection?.nxos_checkpoint && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 text-[11px] font-mono">
              CP: {protection.nxos_checkpoint}
            </span>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              title="Dismiss Post-Check Report"
              aria-label="Dismiss Post-Check Report"
            >
              <XCircleIcon className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Auto-Rollback Status Banner */}
      {autoRollback?.triggered && (
        <div
          className={`rounded-md p-3 text-xs border ${
            autoRollback.success
              ? 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
              : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'
          }`}
        >
          <div className="font-semibold flex items-center gap-1.5">
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>
              {autoRollback.success
                ? `Automatic Rollback Succeeded — ${formatMethodLabel(autoRollback.method)}`
                : `Automatic Rollback Failed (${autoRollback.error || 'Unknown error'})`}
            </span>
          </div>
          {autoRollback.reason && <p className="mt-1 opacity-90">{autoRollback.reason}</p>}
        </div>
      )}

      {/* Before -> After Metrics */}
      {metrics && (
        <div className="grid grid-cols-3 gap-2">
          <MetricTile
            label="Interfaces Up/Up"
            before={metrics.interfacesUpBefore}
            after={metrics.interfacesUpAfter}
          />
          <MetricTile
            label="OSPF FULL"
            before={metrics.ospfFullBefore}
            after={metrics.ospfFullAfter}
          />
          <MetricTile
            label="BGP Established"
            before={metrics.bgpEstablishedBefore}
            after={metrics.bgpEstablishedAfter}
          />
        </div>
      )}

      {/* Management Interface Indicator */}
      {metrics && (metrics.managementUpBefore !== null || metrics.managementUpAfter !== null) && (
        <div className="text-xs flex items-center justify-between px-3 py-1.5 rounded bg-white dark:bg-gray-900/40 border border-gray-200 dark:border-gray-700">
          <span className="text-gray-600 dark:text-gray-400">Management Interface Reachability</span>
          <span
            className={`font-medium ${
              metrics.managementUpAfter === false
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {metrics.managementUpBefore === null ? 'N/A' : metrics.managementUpBefore ? 'UP' : 'DOWN'}
            {' → '}
            {metrics.managementUpAfter === null ? 'N/A' : metrics.managementUpAfter ? 'UP' : 'DOWN'}
          </span>
        </div>
      )}

      {/* Regressions */}
      {regressions.length > 0 && (
        <div className="rounded-md p-3 text-xs bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>Detected Regressions</span>
          </div>
          <ul className="space-y-1 mt-1">
            {regressions.map((reg, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="uppercase text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-200/70 dark:bg-red-800/60 shrink-0">
                  {reg.category || reg.severity || 'issue'}
                </span>
                <span>{reg.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Improvements */}
      {improvements.length > 0 && (
        <div className="rounded-md p-3 text-xs bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" />
            <span>Operational Improvements</span>
          </div>
          <ul className="list-disc list-inside space-y-0.5">
            {improvements.map((imp, idx) => (
              <li key={idx}>{imp.message}</li>
            ))}
          </ul>
        </div>
      )}

      {report?.checkedAt && (
        <div className="text-[11px] text-gray-400 dark:text-gray-500 text-right tabular-nums">
          Verified: {new Date(report.checkedAt).toLocaleString()}
        </div>
      )}
    </div>
  );
});

export default PostCheckReportPanel;
