import { memo, useState, useEffect, useMemo } from 'react';
import { Tab, TabGroup, TabList, TabPanel, TabPanels } from '@headlessui/react';
import {
  BrainCircuitIcon,
  CheckCircleIcon,
  ServerIcon,
  XCircleIcon,
  GitCompare,
  ShieldCheck,
  Code2,
  Activity,
  RotateCcw,
  Pencil,
  Save,
  X,
} from 'lucide-react';
import DryRunDiffPanel from './DryRunDiffPanel';
import PostCheckReportPanel from './PostCheckReportPanel';
import VirtualizedCodeViewer from '../VirtualizedCodeViewer';
import { useLanguage } from '../../i18n/languageContextValue';

/**
 * Right Workbench Panel (62% width on desktop):
 * - Multi-device tab switcher & Batch Rollout Strategy controls
 * - Headless UI TabGroup separating CLI Config, Dry-Run / Diff, and Post-Check Report
 * - Sticky bottom Deploy & 3-Tier Auto-Rollback Safety Action Bar
 */
const ConfigInspectorWorkbench = memo(function ConfigInspectorWorkbench({
  generatedConfig,
  validation,
  multiDeviceResults = [],
  activeResultTab = 0,
  onSelectResultTab,
  dryRunResult,
  onDismissDryRun,
  postCheckState,
  onDismissPostCheck,
  isEditing,
  editedConfig,
  isEdited,
  isSavingEdit,
  onStartEdit,
  onChangeEditedConfig,
  onSaveEdit,
  onCancelEdit,
  isRunningDryRun,
  isApplying,
  isApplyingAll,
  isRequestingApproval,
  canEditConfig,
  canDryRun,
  canDeployAll,
  canDeployCurrent,
  needsApprovalToDeploy,
  onDryRun,
  onDeploy,
  onDeployAll,
  onRequestApproval,
  onReset,
  // 3-Tier Safety Controls
  enableRevertTimer,
  onChangeEnableRevertTimer,
  revertTimerMinutes,
  onChangeRevertTimerMinutes,
  runPostCheck,
  onChangeRunPostCheck,
  autoRollbackEnabled,
  onChangeAutoRollbackEnabled,
  // Multi-device Batch Rollout Controls
  batchStrategy,
  onChangeBatchStrategy,
  canaryCount,
  onChangeCanaryCount,
  haltOnError,
  onChangeHaltOnError,
  activeBatchJob,
  onOpenBatchDrawer,
}) {
  const { t } = useLanguage();
  const [inspectorTab, setInspectorTab] = useState(0);

  const configId = generatedConfig?.id || generatedConfig?._id || null;
  const displayConfig = generatedConfig?.generated_config || '';
  const lineCount = useMemo(
    () => (displayConfig ? displayConfig.split('\n').length : 0),
    [displayConfig]
  );

  const effectivePostCheckReport =
    postCheckState?.report || generatedConfig?.post_check_report || null;
  const hasPostCheckData = Boolean(
    effectivePostCheckReport || postCheckState?.autoRollback || postCheckState?.protection
  );

  // Reset to CLI tab when switching to a newly generated or different device config
  useEffect(() => {
    setInspectorTab(0);
  }, [configId]);

  // Auto-focus Dry-Run / Diff tab when Dry-Run finishes
  useEffect(() => {
    if (dryRunResult) {
      setInspectorTab(1);
    }
  }, [dryRunResult]);

  // Auto-focus Post-Check tab when Deploy returns post-check / rollback telemetry
  useEffect(() => {
    if (postCheckState) {
      setInspectorTab(2);
    }
  }, [postCheckState]);

  const deployableMultiCount = useMemo(
    () =>
      multiDeviceResults.filter(
        (r) => r.success && r.configuration?.status === 'generated'
      ).length,
    [multiDeviceResults]
  );

  const dryRunBadge = useMemo(() => {
    if (!dryRunResult) return null;
    if (!dryRunResult.safety?.allowed || dryRunResult.interfaces?.blocked) {
      return {
        label: 'Blocked',
        className: 'bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300',
      };
    }
    const { additions = 0, removals = 0 } = dryRunResult.diff?.summary || {};
    return {
      label: `+${additions}/-${removals}`,
      className: 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 font-mono',
    };
  }, [dryRunResult]);

  const postCheckBadge = useMemo(() => {
    if (postCheckState?.autoRollback?.triggered) {
      return {
        label: 'Rolled Back',
        className: 'bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300',
      };
    }
    if (!effectivePostCheckReport) return null;
    return effectivePostCheckReport.passed
      ? {
          label: 'OK',
          className: 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300',
        }
      : {
          label: 'Failed',
          className: 'bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300',
        };
  }, [effectivePostCheckReport, postCheckState]);

  const isGeneratedStatus = generatedConfig?.status === 'generated';

  return (
    <div className="card flex flex-col">
      {/* Top Header */}
      <div className="card-header flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            {t('configurations.previewTitle')}
          </h2>
          {generatedConfig && (
            <span
              className={`badge ${
                generatedConfig.status === 'deployed'
                  ? 'badge-success'
                  : generatedConfig.status === 'rolled_back'
                    ? 'badge-warning'
                    : generatedConfig.status === 'failed'
                      ? 'badge-danger'
                      : 'badge-info'
              }`}
            >
              {generatedConfig.status}
            </span>
          )}
          {isEdited && <span className="badge badge-purple text-xs">Edited</span>}
        </div>

        {/* 3-Step Compact Pipeline Indicator */}
        {generatedConfig && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
              <span className="w-4 h-4 rounded-full bg-emerald-100 dark:bg-emerald-950 flex items-center justify-center text-[10px] font-bold">
                1
              </span>
              {t('configurations.stepGenerate')}
            </span>
            <span className="text-slate-400">→</span>
            <span
              className={`inline-flex items-center gap-1 font-medium ${
                dryRunResult
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : generatedConfig.status === 'deployed'
                    ? 'text-slate-500 dark:text-slate-400'
                    : 'text-blue-600 dark:text-blue-400'
              }`}
            >
              <span
                className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold ${
                  dryRunResult
                    ? 'bg-emerald-100 dark:bg-emerald-950'
                    : 'bg-blue-100 dark:bg-blue-950'
                }`}
              >
                2
              </span>
              {t('configurations.stepDryRun')}
            </span>
            <span className="text-slate-400">→</span>
            <span
              className={`inline-flex items-center gap-1 font-medium ${
                generatedConfig.status === 'deployed'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <span
                className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold ${
                  generatedConfig.status === 'deployed'
                    ? 'bg-emerald-100 dark:bg-emerald-950'
                    : 'bg-slate-200 dark:bg-slate-800'
                }`}
              >
                3
              </span>
              {t('configurations.stepDeploy')}
            </span>
          </div>
        )}
      </div>

      {/* Main Inspector Body */}
      <div className="card-body space-y-4 flex-1">
        {/* Empty State */}
        {!generatedConfig && multiDeviceResults.length === 0 && (
          <div className="py-12 px-4 text-center">
            <div className="mx-auto mb-4 h-12 w-12 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <BrainCircuitIcon className="h-6 w-6" />
            </div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              {t('configurations.emptyHeading')}
            </h3>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              {t('configurations.emptyDesc')}
            </p>
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-2.5 max-w-lg mx-auto text-left">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                <span className="text-[11px] font-bold font-mono text-blue-600 dark:text-blue-400">01. COMPOSE</span>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">AI or Golden Templates</p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                <span className="text-[11px] font-bold font-mono text-violet-600 dark:text-violet-400">02. DRY-RUN</span>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">Policy & Live Diff Check</p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                <span className="text-[11px] font-bold font-mono text-emerald-600 dark:text-emerald-400">03. DEPLOY</span>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">3-Tier Auto-Rollback</p>
              </div>
            </div>
          </div>
        )}

        {/* Multi-Device Results Bar & Batch Rollout Strategy */}
        {multiDeviceResults.length > 1 && (
          <div className="space-y-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ServerIcon className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                  {multiDeviceResults.filter((r) => r.success).length}/{multiDeviceResults.length} devices generated
                </span>
              </div>
              <div className="flex items-center gap-2">
                {activeBatchJob && (
                  <button
                    type="button"
                    onClick={onOpenBatchDrawer}
                    className="btn btn-secondary btn-sm"
                  >
                    {t('configurations.viewBatchJob', { status: activeBatchJob.status })}
                  </button>
                )}
                {canDeployAll && deployableMultiCount > 1 && (
                  <button
                    type="button"
                    onClick={onDeployAll}
                    disabled={isApplyingAll || isApplying}
                    className="btn btn-primary btn-sm"
                    title="Enqueue async batch rollout (Canary / Rolling / Parallel)"
                  >
                    {isApplyingAll ? (
                      <div className="animate-spin rounded-full h-3.5 w-3.5 border-b-2 border-white mr-1.5" />
                    ) : (
                      <CheckCircleIcon className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    {isApplyingAll
                      ? t('configurations.queueing')
                      : t('configurations.deployAll', { count: deployableMultiCount })}
                  </button>
                )}
              </div>
            </div>

            {canDeployAll && deployableMultiCount > 1 && (
              <div className="p-2.5 rounded-lg bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800/70 flex flex-wrap items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
                <span className="font-semibold text-violet-900 dark:text-violet-200">
                  {t('configurations.rolloutStrategy')}
                </span>
                <select
                  aria-label="Batch rollout strategy"
                  value={batchStrategy}
                  onChange={(e) => onChangeBatchStrategy(e.target.value)}
                  className="px-2 py-1 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                >
                  <option value="canary">{t('configurations.strategyCanary')}</option>
                  <option value="rolling">{t('configurations.strategyRolling')}</option>
                  <option value="parallel">{t('configurations.strategyParallel')}</option>
                </select>
                {batchStrategy === 'canary' && (
                  <label className="inline-flex items-center gap-1.5">
                    <span>{t('configurations.canaryDevices')}</span>
                    <input
                      type="number"
                      min={1}
                      max={multiDeviceResults.length}
                      value={canaryCount}
                      onChange={(e) => onChangeCanaryCount(Number(e.target.value) || 1)}
                      className="w-14 px-1.5 py-0.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                    />
                  </label>
                )}
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={haltOnError}
                    onChange={(e) => onChangeHaltOnError(e.target.checked)}
                    className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                  />
                  <span>{t('configurations.haltOnError')}</span>
                </label>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {multiDeviceResults.map((result, index) => (
                <button
                  key={result.device_id}
                  type="button"
                  onClick={() => onSelectResultTab(index, result)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-all ${
                    activeResultTab === index
                      ? 'bg-blue-600 text-white shadow-sm'
                      : !result.success
                        ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 hover:bg-rose-200 dark:hover:bg-rose-900/50'
                        : result.deployError
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 hover:bg-amber-200'
                          : result.configuration?.status === 'deployed'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-200'
                            : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {result.device_name}
                  {!result.success || result.deployError ? (
                    <XCircleIcon className="h-3 w-3 ml-1 inline" />
                  ) : (
                    <CheckCircleIcon className="h-3 w-3 ml-1 inline" />
                  )}
                </button>
              ))}
            </div>

            {multiDeviceResults[activeResultTab] && !multiDeviceResults[activeResultTab].success && (
              <div className="p-2.5 bg-rose-50 dark:bg-rose-950/40 rounded-lg border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                <XCircleIcon className="h-4 w-4 inline mr-1.5" />
                Failed: {multiDeviceResults[activeResultTab].error || 'Unknown error'}
              </div>
            )}
            {multiDeviceResults[activeResultTab]?.success && multiDeviceResults[activeResultTab]?.deployError && (
              <div className="p-2.5 bg-amber-50 dark:bg-amber-950/40 rounded-lg border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
                <XCircleIcon className="h-4 w-4 inline mr-1.5" />
                Deployment failed: {multiDeviceResults[activeResultTab].deployError}
              </div>
            )}
          </div>
        )}

        {/* Active Configuration Workbench */}
        {generatedConfig && (
          <div className="space-y-3.5">
            {/* Compact Device & Telemetry Meta Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/90 dark:border-slate-800 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-200">
                <ServerIcon className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                <span className="font-semibold">{generatedConfig.device_name}</span>
                <span className="text-slate-500 dark:text-slate-400">
                  ({generatedConfig.device_type})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-slate-500 dark:text-slate-400 tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <BrainCircuitIcon className="h-3 w-3" />
                  <span className="font-mono">{generatedConfig.ai_model}</span>
                </span>
                {generatedConfig.execution_time && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    Gen: {(generatedConfig.execution_time / 1000).toFixed(2)}s
                  </span>
                )}
                {generatedConfig.deployment_time && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    Deploy: {(generatedConfig.deployment_time / 1000).toFixed(2)}s
                  </span>
                )}
              </div>
            </div>

            {/* Headless UI Inspector TabGroup */}
            <TabGroup selectedIndex={inspectorTab} onChange={setInspectorTab}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                <TabList
                  aria-label="Configuration inspector views"
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 p-1 text-xs"
                >
                  <Tab className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all data-[selected]:bg-white dark:data-[selected]:bg-slate-950 data-[selected]:text-blue-600 dark:data-[selected]:text-blue-400 data-[selected]:shadow-sm">
                    <Code2 className="h-3.5 w-3.5" />
                    <span>{t('configurations.tabCli')}</span>
                    <span className="px-1.5 py-0.2 rounded bg-slate-200/80 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                      {lineCount}L
                    </span>
                  </Tab>

                  <Tab className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all data-[selected]:bg-white dark:data-[selected]:bg-slate-950 data-[selected]:text-blue-600 dark:data-[selected]:text-blue-400 data-[selected]:shadow-sm">
                    <GitCompare className="h-3.5 w-3.5" />
                    <span>{t('configurations.tabDiff')}</span>
                    {dryRunBadge && (
                      <span className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${dryRunBadge.className}`}>
                        {dryRunBadge.label}
                      </span>
                    )}
                  </Tab>

                  <Tab className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all data-[selected]:bg-white dark:data-[selected]:bg-slate-950 data-[selected]:text-blue-600 dark:data-[selected]:text-blue-400 data-[selected]:shadow-sm">
                    <Activity className="h-3.5 w-3.5" />
                    <span>{t('configurations.tabPostCheck')}</span>
                    {postCheckBadge && (
                      <span className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${postCheckBadge.className}`}>
                        {postCheckBadge.label}
                      </span>
                    )}
                  </Tab>
                </TabList>

                {/* Inline CLI Edit Toolbar (visible on CLI tab) */}
                {inspectorTab === 0 && canEditConfig && (
                  <div className="flex items-center gap-1.5">
                    {!isEditing ? (
                      <button
                        type="button"
                        onClick={onStartEdit}
                        className="btn btn-secondary btn-sm"
                      >
                        <Pencil className="h-3.5 w-3.5 mr-1" />
                        {t('common.edit')}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={onSaveEdit}
                          disabled={isSavingEdit}
                          className="btn btn-primary btn-sm"
                        >
                          <Save className="h-3.5 w-3.5 mr-1" />
                          {isSavingEdit ? t('common.saving') : t('common.save')}
                        </button>
                        <button
                          type="button"
                          onClick={onCancelEdit}
                          className="btn btn-secondary btn-sm"
                        >
                          <X className="h-3.5 w-3.5 mr-1" />
                          {t('common.cancel')}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              <TabPanels className="mt-3">
                {/* Panel 1: CLI Config + Validation Summary */}
                <TabPanel className="space-y-3 focus:outline-none">
                  {validation && (
                    <div
                      className={`rounded-xl p-3 border text-xs ${
                        validation.isValid
                          ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/70'
                          : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/70'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        {validation.isValid ? (
                          <CheckCircleIcon className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <XCircleIcon className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p
                            className={`font-semibold ${
                              validation.isValid
                                ? 'text-emerald-800 dark:text-emerald-300'
                                : 'text-rose-800 dark:text-rose-300'
                            }`}
                          >
                            {validation.isValid ? 'Configuration Valid' : 'Configuration Issues Found'}
                          </p>
                          {generatedConfig.explanation && (
                            <p className="mt-1 text-slate-700 dark:text-slate-300 leading-relaxed">
                              {generatedConfig.explanation}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {isEditing ? (
                    <textarea
                      aria-label="Edit CLI configuration"
                      value={editedConfig}
                      onChange={(e) => onChangeEditedConfig(e.target.value)}
                      className="w-full h-80 p-3.5 bg-slate-950 text-emerald-400 font-mono text-sm rounded-xl border border-slate-700 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 resize-y"
                      placeholder="Edit your configuration..."
                      spellCheck={false}
                    />
                  ) : (
                    <VirtualizedCodeViewer
                      text={displayConfig}
                      maxHeight={400}
                      emptyMessage="No configuration generated"
                      showLineNumbers={true}
                      copyLabel="Copy Config"
                    />
                  )}
                </TabPanel>

                {/* Panel 2: Dry-Run / Diff */}
                <TabPanel className="focus:outline-none">
                  {dryRunResult ? (
                    <DryRunDiffPanel
                      dryRunResult={dryRunResult}
                      onDismiss={onDismissDryRun}
                    />
                  ) : (
                    <div className="py-10 px-4 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950/30">
                      <GitCompare className="h-9 w-9 text-slate-400 mx-auto mb-2.5" />
                      <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                        {t('configurations.noDryRunYet')}
                      </h4>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                        {t('configurations.noDryRunDesc')}
                      </p>
                      {canDryRun && isGeneratedStatus && (
                        <button
                          type="button"
                          onClick={onDryRun}
                          disabled={isRunningDryRun || isApplying}
                          className="btn btn-primary btn-sm mt-4"
                        >
                          <GitCompare className="h-3.5 w-3.5 mr-1.5" />
                          {isRunningDryRun
                            ? t('configurations.checking')
                            : t('configurations.runDryRunNow')}
                        </button>
                      )}
                    </div>
                  )}
                </TabPanel>

                {/* Panel 3: Post-Check & Auto-Rollback Report */}
                <TabPanel className="focus:outline-none">
                  {hasPostCheckData ? (
                    <PostCheckReportPanel
                      report={effectivePostCheckReport}
                      autoRollback={postCheckState?.autoRollback || null}
                      protection={postCheckState?.protection || null}
                      onDismiss={postCheckState ? onDismissPostCheck : null}
                    />
                  ) : (
                    <div className="py-10 px-4 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950/30">
                      <Activity className="h-9 w-9 text-slate-400 mx-auto mb-2.5" />
                      <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                        {t('configurations.noPostCheckYet')}
                      </h4>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                        {t('configurations.noPostCheckDesc')}
                      </p>
                    </div>
                  )}
                </TabPanel>
              </TabPanels>
            </TabGroup>
          </div>
        )}
      </div>

      {/* Sticky Bottom Deploy & Safety Protection Action Bar */}
      {generatedConfig && (
        <div className="sticky bottom-0 z-20 rounded-b-xl border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-4 py-3 space-y-2.5 shadow-[0_-4px_16px_rgba(15,23,42,0.06)] dark:shadow-[0_-4px_20px_rgba(0,0,0,0.35)]">
          {/* 3-Tier Safety Controls Strip (shown before deploy) */}
          {isGeneratedStatus && canDeployAll && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pb-2 border-b border-slate-100 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>{t('configurations.deployProtection')}</span>
              </span>

              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableRevertTimer}
                  onChange={(e) => onChangeEnableRevertTimer(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>{t('configurations.iosRevertTimer')}</span>
                {enableRevertTimer && (
                  <select
                    aria-label="Revert timer minutes"
                    value={revertTimerMinutes}
                    onChange={(e) => onChangeRevertTimerMinutes(Number(e.target.value))}
                    className="ml-0.5 px-1.5 py-0.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  >
                    {[1, 3, 5, 10].map((m) => (
                      <option key={m} value={m}>
                        {m}m
                      </option>
                    ))}
                  </select>
                )}
              </label>

              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={runPostCheck}
                  onChange={(e) => onChangeRunPostCheck(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>{t('configurations.prePostCheck')}</span>
              </label>

              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRollbackEnabled}
                  onChange={(e) => onChangeAutoRollbackEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>{t('configurations.autoRollbackFailure')}</span>
              </label>
            </div>
          )}

          {/* Primary Action Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onReset}
                className="btn btn-ghost btn-sm text-slate-600 dark:text-slate-400"
              >
                <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                {t('configurations.generateNew')}
              </button>
              <span className="hidden sm:inline text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {generatedConfig.created_at
                  ? new Date(generatedConfig.created_at).toLocaleString()
                  : 'Just now'}
              </span>
            </div>

            {isGeneratedStatus && (
              <div className="flex items-center gap-2">
                {canDryRun && (
                  <button
                    type="button"
                    onClick={onDryRun}
                    disabled={isRunningDryRun || isApplying}
                    className="btn btn-secondary btn-md"
                    title="Check safety policy, interfaces, and config diff before deploying"
                  >
                    {isRunningDryRun ? (
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-current mr-2" />
                    ) : (
                      <GitCompare className="h-4 w-4 mr-2" />
                    )}
                    {isRunningDryRun
                      ? t('configurations.checking')
                      : t('configurations.dryRunDiff')}
                  </button>
                )}

                {canDeployCurrent ? (
                  <button
                    type="button"
                    onClick={onDeploy}
                    disabled={isApplying || isRunningDryRun}
                    className="btn btn-primary btn-md"
                  >
                    {isApplying ? (
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
                    ) : (
                      <CheckCircleIcon className="h-4 w-4 mr-2" />
                    )}
                    {isApplying
                      ? t('configurations.deploying')
                      : t('configurations.deploy')}
                  </button>
                ) : needsApprovalToDeploy ? (
                  <button
                    type="button"
                    onClick={onRequestApproval}
                    disabled={isRequestingApproval || generatedConfig.approval_status === 'pending'}
                    className="btn btn-warning btn-md"
                  >
                    {generatedConfig.approval_status === 'pending'
                      ? t('configurations.pendingApproval')
                      : isRequestingApproval
                        ? 'Submitting...'
                        : t('configurations.requestApproval')}
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default ConfigInspectorWorkbench;
