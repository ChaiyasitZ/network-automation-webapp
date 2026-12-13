import { useState, useEffect, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { 
  ClockIcon, 
  CheckCircleIcon, 
  XCircleIcon,
  AlertTriangleIcon,
  EyeIcon,
  TrashIcon,
  FilterIcon,
  Trash2Icon,
  HistoryIcon,
  RefreshCwIcon,
  RotateCcwIcon
} from 'lucide-react';
import PageLoader from '../components/PageLoader';
import Pagination from '../components/Pagination';
import ConfirmationModal from '../components/ConfirmationModal';
import VirtualizedCodeViewer from '../components/VirtualizedCodeViewer';
import PostCheckReportPanel from '../components/configurations/PostCheckReportPanel';
import { PageHeader, StatusBadge, ActionMenu } from '../components/ui';
import { useResponsive } from '../hooks/useResponsive';
import { useConfirmation } from '../hooks/useConfirmation';

import { useConfigurationHistoryQuery, useInvalidateNetworkQueries } from '../hooks/useApiQueries';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/languageContextValue';

function ConfigurationHistory() {
  const { getItemsPerPage } = useResponsive();
  const { confirmationState, showConfirmation } = useConfirmation();
  const defaultItemsPerPage = getItemsPerPage('list');
  const { invalidateConfigurations, invalidateAuditLogs } = useInvalidateNetworkQueries();
  const { can } = useAuth();
  const { t } = useLanguage();
  const canDeleteConfig = can('configs:delete');
  const canApproveConfig = can('configs:approve');
  const canRollbackConfig = can('configs:rollback');
  const [approvingId, setApprovingId] = useState(null);

  const [searchParams, setSearchParams] = useSearchParams();
  const [clearingAll, setClearingAll] = useState(false);
  const [filter, setFilter] = useState(() =>
    searchParams.get('approval') === 'pending' ? 'pending_approval' : 'all'
  );
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(defaultItemsPerPage);
  const [selectedConfig, setSelectedConfig] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [showRollbackModal, setShowRollbackModal] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState(null);
  const [rollbackReason, setRollbackReason] = useState('');
  const [isRollingBack, setIsRollingBack] = useState(false);

  const urlApprovalParam = searchParams.get('approval');
  useEffect(() => {
    if (urlApprovalParam === 'pending') {
      setFilter('pending_approval');
    }
  }, [urlApprovalParam]);

  const apiFilter = filter === 'pending_approval' ? 'generated' : filter;
  const historyQuery = useConfigurationHistoryQuery({ filter: apiFilter });
  const loading = historyQuery.isFetching;
  const initialLoad = historyQuery.isLoading;

  const groupedConfigurations = useMemo(() => {
    const rawConfigs = historyQuery.data?.configurations || [];
    const configs =
      filter === 'pending_approval'
        ? rawConfigs.filter((c) => c.approval_status === 'pending')
        : rawConfigs;
    const toMs = (val) => {
      if (typeof val === 'number') return val;
      if (!val) return 0;
      const parsed = Date.parse(val);
      return Number.isNaN(parsed) ? 0 : parsed;
    };
    return [...configs].sort((a, b) => toMs(b.created_at) - toMs(a.created_at));
  }, [filter, historyQuery.data]);

  // Reset page when filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [filter]);

  // Handle items per page change
  const handleItemsPerPageChange = useCallback((newSize) => {
    setItemsPerPage(newSize);
    setCurrentPage(1); // Reset to first page when changing page size
  }, []);

  // Paginated configurations
  const totalPages = Math.ceil(groupedConfigurations.length / itemsPerPage);
  const paginatedConfigurations = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return groupedConfigurations.slice(start, start + itemsPerPage);
  }, [groupedConfigurations, currentPage, itemsPerPage]);

  const applyFilters = () => {
    return groupedConfigurations;
  };

  const viewDetails = async (config) => {
    setSelectedConfig(config);
    setShowModal(true);
  };

  const deleteConfiguration = async (configId) => {
    try {
      await axios.delete(`/configurations/${configId}`);
      console.log('✅ Configuration deleted successfully');
      toast.success('Configuration deleted successfully!');
      invalidateConfigurations();
      invalidateAuditLogs();
      if (selectedConfig?.id === configId) {
        setSelectedConfig(null);
      }
    } catch (error) {
      console.error('❌ Error deleting configuration:', error.response?.data?.message || error.message);
      toast.error('Failed to delete configuration: ' + (error.response?.data?.message || error.message));
    }
  };

  const handleClearAll = async () => {
    // Get configurations that match the current filter
    const configurationsToDelete = applyFilters();
    
    if (configurationsToDelete.length === 0) {
      console.warn('⚠️ No configurations to delete with current filters');
      toast.error('No configurations to delete with current filters');
      return;
    }

    const confirmed = await showConfirmation({
      title: 'Delete Configurations',
      message: `Are you sure you want to delete ${configurationsToDelete.length} configuration${configurationsToDelete.length > 1 ? 's' : ''}?\n\nThis action cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger'
    });

    if (confirmed) {
      setClearingAll(true);
      const toastId = toast.loading(`Deleting ${configurationsToDelete.length} configurations...`);
      
      try {
        // Delete configurations in parallel
        await Promise.all(
          configurationsToDelete.map(config => 
            axios.delete(`/configurations/${config.id}`)
          )
        );
        
        console.log(`✅ Successfully deleted ${configurationsToDelete.length} configurations!`);
        toast.success(`Successfully deleted ${configurationsToDelete.length} configurations!`, { id: toastId });
        invalidateConfigurations();
        invalidateAuditLogs();
        
        // Clear selection if it was deleted
        if (selectedConfig && configurationsToDelete.some(c => c.id === selectedConfig.id)) {
          setSelectedConfig(null);
        }
      } catch (error) {
        console.error('❌ Error clearing configurations:', error.response?.data?.message || error.message);
        toast.error('Failed to delete some configurations: ' + (error.response?.data?.message || error.message), { id: toastId });
      } finally {
        setClearingAll(false);
      }
    }
  };

  const handleApprovalDecision = async (config, decision) => {
    setApprovingId(config.id);
    try {
      const response = await axios.post(`/configurations/${config.id}/${decision}`);
      if (response.data?.success) {
        toast.success(
          decision === 'approve'
            ? `Approved configuration for ${config.device_name}`
            : `Rejected configuration for ${config.device_name}`
        );
        invalidateConfigurations();
        invalidateAuditLogs();
      }
    } catch (error) {
      toast.error(error.response?.data?.message || `Failed to ${decision} configuration`);
    } finally {
      setApprovingId(null);
    }
  };

  // Execute rollback
  const handleRollback = async () => {
    if (!rollbackTarget) return;
    
    setIsRollingBack(true);
    const toastId = toast.loading(`Rolling back to configuration for ${rollbackTarget.device_name}...`);
    
    try {
      const response = await axios.post(`/configurations/${rollbackTarget.id}/rollback`, {
        reason: rollbackReason || 'User initiated rollback'
      });
      
      if (response.data.success) {
        toast.success(response.data.message, { id: toastId });
        setShowRollbackModal(false);
        setRollbackTarget(null);
        setRollbackReason('');
        invalidateConfigurations();
        invalidateAuditLogs();
      } else {
        toast.error(response.data.message || 'Rollback failed', { id: toastId });
      }
    } catch (error) {
      console.error('❌ Rollback error:', error);
      toast.error(error.response?.data?.message || 'Failed to rollback configuration', { id: toastId });
    } finally {
      setIsRollingBack(false);
    }
  };

  const getStatusIcon = (status) => {
    switch (status) {
      case 'deployed':
        return <CheckCircleIcon className="h-5 w-5 text-green-600" />;
      case 'failed':
        return <XCircleIcon className="h-5 w-5 text-red-600" />;
      case 'rolled_back':
        return <AlertTriangleIcon className="h-5 w-5 text-yellow-600" />;
      default:
        return <ClockIcon className="h-5 w-5 text-blue-600" />;
    }
  };

  const formatDate = (dateValue) => {
    if (!dateValue) return 'Unknown date';
    
    try {
      // Handle both timestamps (numbers) and date strings
      const date = typeof dateValue === 'number' 
        ? new Date(dateValue)
        : new Date(dateValue);
      
      return isNaN(date.getTime()) ? 'Invalid date' : date.toLocaleString();
    } catch {
      return 'Invalid date';
    }
  };

  if (initialLoad) {
    return <PageLoader message="Loading history..." />;
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <PageHeader
        title={t('history.title')}
        subtitle={t('history.subtitle')}
        icon={HistoryIcon}
        iconColor="blue"
        actions={
          <>
            <button
              type="button"
              onClick={() => historyQuery.refetch()}
              disabled={loading}
              className="btn btn-secondary btn-md"
            >
              <RefreshCwIcon className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
              {loading ? t('common.refreshing') : t('common.refresh')}
            </button>
            {canDeleteConfig && (
              <ActionMenu
                size="md"
                label={t('actions.moreActions')}
                items={[
                  {
                    key: 'clear-all',
                    label: clearingAll
                      ? 'Clearing...'
                      : t('actions.clearFiltered', { count: groupedConfigurations.length }),
                    icon: Trash2Icon,
                    onClick: handleClearAll,
                    variant: 'danger',
                    disabled: clearingAll || groupedConfigurations.length === 0,
                  },
                ]}
              />
            )}
          </>
        }
      />

      {/* Filter Controls */}
      <div className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center space-x-2">
              <FilterIcon className="h-5 w-5 text-slate-500 dark:text-slate-400" />
              <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('history.filterByStatus')}</span>
            </div>
            
            {/* Filter Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {[
                { key: 'all', label: t('common.all'), count: filter === 'all' ? groupedConfigurations.length : null },
                { key: 'pending_approval', label: t('history.pendingApproval'), count: filter === 'pending_approval' ? groupedConfigurations.length : groupedConfigurations.filter(c => c.approval_status === 'pending').length },
                { key: 'generated', label: t('history.generated'), count: filter === 'generated' ? groupedConfigurations.length : groupedConfigurations.filter(c => c.status === 'generated').length },
                { key: 'deployed', label: t('history.deployed'), count: filter === 'deployed' ? groupedConfigurations.length : groupedConfigurations.filter(c => c.status === 'deployed').length },
                { key: 'rolled_back', label: t('history.rolledBack'), count: filter === 'rolled_back' ? groupedConfigurations.length : groupedConfigurations.filter(c => c.status === 'rolled_back').length },
                { key: 'failed', label: t('history.failed'), count: filter === 'failed' ? groupedConfigurations.length : groupedConfigurations.filter(c => c.status === 'failed').length }
              ].map((filterOption) => (
                <button
                  key={filterOption.key}
                  type="button"
                  onClick={() => {
                    setFilter(filterOption.key);
                    if (searchParams.has('approval')) {
                      setSearchParams({}, { replace: true });
                    }
                  }}
                  className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors ${
                    filter === filterOption.key
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {filterOption.label}
                  {filterOption.count > 0 && (
                    <span className={`ml-1.5 px-1.5 py-0.5 text-xs rounded-full tabular-nums ${
                      filter === filterOption.key
                        ? 'bg-blue-500 text-white'
                        : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                    }`}>
                      {filterOption.count}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
          
          {filter !== 'all' && groupedConfigurations.length > 0 && (
            <div className="text-sm text-gray-500 dark:text-gray-400">
              Showing {groupedConfigurations.length} {filter} configuration{groupedConfigurations.length !== 1 ? 's' : ''}
            </div>
          )}
        </div>
      </div>

      {/* Configurations List */}
      {groupedConfigurations.length === 0 ? (
        <div className="card p-12 text-center">
          <ClockIcon className="h-16 w-16 text-gray-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">No configurations found</h3>
          <p className="text-gray-500 dark:text-gray-400 mb-6">
            {filter === 'all' 
              ? 'No configurations have been generated yet' 
              : `No configurations with status "${filter}" found`
            }
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {paginatedConfigurations.map((item) => (
            <div key={item.id} className="card">
              <div className="p-3">
                {/* Row 1: Device Info & Status */}
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center space-x-3">
                    <div className="flex-shrink-0">
                      {getStatusIcon(item.status)}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{item.device_name}</h3>
                        <span className="text-xs px-1.5 py-0.5 bg-gray-100 dark:bg-gray-700 rounded text-gray-600 dark:text-gray-400">
                          {item.device_type}
                        </span>
                        <span className="text-xs font-mono text-gray-500 dark:text-gray-400">{item.ip_address}</span>
                      </div>
                      <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5 line-clamp-1 max-w-xl">{item.prompt}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {item.approval_status && item.approval_status !== 'not_required' && (
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full font-medium capitalize ${
                          item.approval_status === 'approved'
                            ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                            : item.approval_status === 'pending'
                              ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                              : 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {item.approval_status}
                      </span>
                    )}
                    {item.post_check_report && (
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                          item.post_check_report.passed
                            ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                            : 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {item.post_check_report.passed
                          ? 'Post-Check OK'
                          : `Post-Check Failed (${item.post_check_report.regressionCount || item.post_check_report.regressions?.length || 1})`}
                      </span>
                    )}
                    <StatusBadge status={item.status} size="sm" dot />
                  </div>
                </div>
                
                {/* Row 2: Metadata & Calm Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>Created: {formatDate(item.created_at)}</span>
                    {item.deployed_at && <span>Deployed: {formatDate(item.deployed_at)}</span>}
                    {item.rolled_back_at && (
                      <span className="text-amber-600 dark:text-amber-400">Rolled back: {formatDate(item.rolled_back_at)}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {canApproveConfig && item.status === 'generated' && item.approval_status === 'pending' && (
                      <>
                        <button
                          type="button"
                          disabled={approvingId === item.id}
                          onClick={() => handleApprovalDecision(item, 'approve')}
                          className="btn btn-success btn-sm"
                          title={t('actions.approve')}
                        >
                          {t('actions.approve')}
                        </button>
                        <button
                          type="button"
                          disabled={approvingId === item.id}
                          onClick={() => handleApprovalDecision(item, 'reject')}
                          className="btn btn-outline-danger btn-sm"
                          title={t('actions.reject')}
                        >
                          {t('actions.reject')}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => viewDetails(item)}
                      className="btn btn-secondary btn-sm"
                      title={t('actions.viewDetails')}
                      aria-label="View configuration details"
                    >
                      <EyeIcon className="h-3.5 w-3.5 mr-1.5" />
                      {t('actions.viewDetails')}
                    </button>
                    <ActionMenu
                      label={`${t('actions.moreActions')} - ${item.device_name}`}
                      items={[
                        {
                          key: 'rollback',
                          label: t('actions.rollbackConfig'),
                          icon: RotateCcwIcon,
                          variant: 'warning',
                          hidden: !(canRollbackConfig && item.status === 'deployed'),
                          onClick: () => {
                            setRollbackTarget(item);
                            setRollbackReason('');
                            setShowRollbackModal(true);
                          },
                        },
                        {
                          key: 'delete',
                          label: t('actions.deleteConfig'),
                          icon: TrashIcon,
                          variant: 'danger',
                          dividerBefore: canRollbackConfig && item.status === 'deployed',
                          hidden: !canDeleteConfig,
                          onClick: () => deleteConfiguration(item.id),
                        },
                      ]}
                    />
                  </div>
                </div>
                
                {/* Conditional: Error/Rollback messages */}
                {item.status === 'rolled_back' && item.rollback_reason && (
                  <div className="mt-2 p-2 bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-700 rounded text-xs text-yellow-600 dark:text-yellow-400">
                    <strong>Rollback:</strong> {item.rollback_reason}
                  </div>
                )}
                {item.error_message && (
                  <div className="mt-2 p-2 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-700 rounded text-xs text-red-600 dark:text-red-400">
                    <strong>Error:</strong> {item.error_message}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {groupedConfigurations.length > 0 && (
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={groupedConfigurations.length}
          itemsPerPage={itemsPerPage}
          onPageChange={setCurrentPage}
          onItemsPerPageChange={handleItemsPerPageChange}
          showPageSizeSelector={true}
        />
      )}

      {/* Configuration Details Modal */}
      <Dialog
        open={showModal && Boolean(selectedConfig)}
        onClose={() => setShowModal(false)}
        className="relative z-50"
      >
        <DialogBackdrop
          transition
          className="fixed inset-0 bg-black/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
        />
        <div className="fixed inset-0 flex items-center justify-center p-4 overflow-y-auto modal-scrollbar">
          <DialogPanel
            transition
            className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto modal-scrollbar transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2"
          >
            {selectedConfig && (
              <>
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                  <DialogTitle as="h3" className="text-lg font-medium text-gray-900 dark:text-white">
                    Configuration Details
                  </DialogTitle>
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    aria-label="Close details modal"
                    className="rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <XCircleIcon className="h-6 w-6" />
                  </button>
                </div>

                <div className="px-6 py-4 space-y-6">
                  {/* Configuration Info */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Device Information</h4>
                      <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg space-y-1">
                        <p className="text-sm dark:text-gray-300"><strong>Name:</strong> {selectedConfig.device_name}</p>
                        <p className="text-sm dark:text-gray-300"><strong>Type:</strong> {selectedConfig.device_type}</p>
                        <p className="text-sm dark:text-gray-300 font-mono tabular-nums"><strong>IP:</strong> {selectedConfig.ip_address}</p>
                      </div>
                    </div>

                    <div>
                      <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Configuration Status</h4>
                      <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg space-y-1">
                        <div className="flex items-center">
                          <span className="text-sm dark:text-gray-300 mr-2"><strong>Status:</strong></span>
                          <StatusBadge status={selectedConfig.status} size="sm" dot />
                        </div>
                        <p className="text-sm dark:text-gray-300 tabular-nums"><strong>Created:</strong> {formatDate(selectedConfig.created_at)}</p>
                        {selectedConfig.deployed_at && (
                          <p className="text-sm dark:text-gray-300 tabular-nums"><strong>Deployed:</strong> {formatDate(selectedConfig.deployed_at)}</p>
                        )}
                        {selectedConfig.deployment_time && (
                          <p className="text-sm text-green-600 dark:text-green-400 font-medium tabular-nums">
                            <strong>Deployment Time:</strong> {(selectedConfig.deployment_time / 1000).toFixed(2)}s
                            <span className="text-gray-500 dark:text-gray-400 ml-2">({selectedConfig.deployment_time}ms)</span>
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Original Prompt */}
                  <div>
                    <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Original Prompt</h4>
                    <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg">
                      <p className="text-sm text-gray-800 dark:text-gray-200">{selectedConfig.prompt}</p>
                    </div>
                  </div>

                  {/* Generated Configuration */}
                  <div>
                    <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Generated Configuration</h4>
                    <VirtualizedCodeViewer
                      text={selectedConfig.generated_config || ''}
                      maxHeight={320}
                      copyLabel="Copy Config"
                      emptyMessage="No configuration generated."
                    />
                  </div>

                  {/* AI Explanation */}
                  {selectedConfig.explanation && selectedConfig.explanation.success && (
                    <div>
                      <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">AI Explanation</h4>
                      <div className="bg-blue-50 dark:bg-blue-900/30 p-4 rounded-lg">
                        <p className="text-sm text-blue-800 dark:text-blue-300 whitespace-pre-wrap">
                          {selectedConfig.explanation.explanation}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Deployed Configuration (if different) */}
                  {selectedConfig.deployed_config && selectedConfig.deployed_config !== selectedConfig.generated_config && (
                    <div>
                      <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Deployed Configuration</h4>
                      <VirtualizedCodeViewer
                        text={selectedConfig.deployed_config || ''}
                        maxHeight={320}
                        copyLabel="Copy Config"
                      />
                    </div>
                  )}

                  {/* Operational Post-Check Report (Milestone 3) */}
                  {selectedConfig.post_check_report && (
                    <PostCheckReportPanel report={selectedConfig.post_check_report} />
                  )}

                  {/* Error Message */}
                  {selectedConfig.error_message && (
                    <div>
                      <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Error Details</h4>
                      <div className="bg-red-50 dark:bg-red-900/30 p-4 rounded-lg border border-red-200 dark:border-red-700">
                        <p className="text-sm text-red-600 dark:text-red-400">{selectedConfig.error_message}</p>
                      </div>
                    </div>
                  )}
                </div>

                <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="btn btn-secondary btn-md"
                  >
                    Close
                  </button>
                </div>
              </>
            )}
          </DialogPanel>
        </div>
      </Dialog>

      {/* Rollback Confirmation Modal */}
      <Dialog
        open={showRollbackModal && Boolean(rollbackTarget)}
        onClose={() => !isRollingBack && setShowRollbackModal(false)}
        className="relative z-50"
      >
        <DialogBackdrop
          transition
          className="fixed inset-0 bg-black/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
        />
        <div className="fixed inset-0 flex items-center justify-center p-4 overflow-y-auto">
          <DialogPanel
            transition
            className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl max-w-md w-full overflow-hidden transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2"
          >
            {rollbackTarget && (
              <>
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                  <DialogTitle as="h3" className="text-lg font-medium text-gray-900 dark:text-white flex items-center gap-2">
                    <RotateCcwIcon className="h-5 w-5 text-yellow-500" />
                    Rollback Configuration
                  </DialogTitle>
                  <button
                    type="button"
                    onClick={() => !isRollingBack && setShowRollbackModal(false)}
                    disabled={isRollingBack}
                    aria-label="Close rollback modal"
                    className="rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 disabled:opacity-50"
                  >
                    <XCircleIcon className="h-6 w-6" />
                  </button>
                </div>

                <div className="px-6 py-4 space-y-4">
                  <div className="bg-yellow-50 dark:bg-yellow-900/30 p-4 rounded-lg border border-yellow-200 dark:border-yellow-700">
                    <p className="text-sm text-yellow-800 dark:text-yellow-300">
                      <strong>Warning:</strong> This will deploy the selected configuration to the device,
                      replacing the current active configuration.
                    </p>
                  </div>

                  <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg space-y-2">
                    <p className="text-sm dark:text-gray-300">
                      <strong>Device:</strong> {rollbackTarget.device_name}
                    </p>
                    <p className="text-sm dark:text-gray-300">
                      <strong>Configuration:</strong> {rollbackTarget.prompt?.substring(0, 100)}
                      {rollbackTarget.prompt?.length > 100 ? '...' : ''}
                    </p>
                    <p className="text-sm dark:text-gray-300 tabular-nums">
                      <strong>Originally Deployed:</strong> {formatDate(rollbackTarget.deployed_at)}
                    </p>
                  </div>

                  <div>
                    <label htmlFor="rollbackReason" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Reason for Rollback (Optional)
                    </label>
                    <textarea
                      id="rollbackReason"
                      value={rollbackReason}
                      onChange={(e) => setRollbackReason(e.target.value)}
                      placeholder="e.g., Configuration caused network issues"
                      className="input"
                      rows={3}
                      disabled={isRollingBack}
                    />
                  </div>
                </div>

                <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 flex justify-end space-x-3">
                  <button
                    type="button"
                    onClick={() => setShowRollbackModal(false)}
                    disabled={isRollingBack}
                    className="btn btn-secondary btn-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleRollback}
                    disabled={isRollingBack}
                    className="btn btn-warning btn-md"
                  >
                    {isRollingBack ? (
                      <>
                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                        Rolling back...
                      </>
                    ) : (
                      <>
                        <RotateCcwIcon className="h-4 w-4 mr-2" />
                        Confirm Rollback
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </DialogPanel>
        </div>
      </Dialog>

      {/* Confirmation Modal */}
      <ConfirmationModal
        isOpen={confirmationState.isOpen}
        onConfirm={confirmationState.onConfirm}
        onClose={confirmationState.onCancel}
        title={confirmationState.title}
        message={confirmationState.message}
        confirmText={confirmationState.confirmText}
        cancelText={confirmationState.cancelText}
        type={confirmationState.type}
      />
    </div>
  );
}

export default ConfigurationHistory; 