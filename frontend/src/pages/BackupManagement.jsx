import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  HardDriveDownloadIcon,
  Archive,
  RefreshCwIcon,
  ClockIcon,
  ServerIcon,
  ShieldIcon,
  FileTextIcon,
  PlusIcon,
  SearchIcon,
  GitCompare,
} from 'lucide-react';
import ConfirmationModal from '../components/ConfirmationModal';
import BackupCreationModal from '../components/BackupCreationModal';
import PageLoader from '../components/PageLoader';
import Pagination from '../components/Pagination';
import BackupCard from '../components/backups/BackupCard';
import BackupCreateModal from '../components/backups/BackupCreateModal';
import BackupPreviewModal from '../components/backups/BackupPreviewModal';
import BackupRestoreModal from '../components/backups/BackupRestoreModal';
import BackupCompareModal from '../components/backups/BackupCompareModal';
import { PageHeader } from '../components/ui';
import { formatFileSize } from '../components/backups/backupFormatters';
import { useConfirmation } from '../hooks/useConfirmation';
import { useResponsive } from '../hooks/useResponsive';
import {
  useBackupsQuery,
  useDevicesQuery,
  useInvalidateNetworkQueries,
} from '../hooks/useApiQueries';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/languageContextValue';

const INITIAL_PROGRESS = {
  step: 'connect',
  error: null,
  deviceName: '',
  backupName: '',
};

const INITIAL_BACKUP_FORM = {
  device_id: '',
  backup_name: '',
  description: '',
  backup_type: 'manual',
  config_type: 'running-config',
  tags: [],
};

const INITIAL_RESTORE_FORM = {
  restore_type: 'running',
  create_checkpoint: true,
};

function BackupManagement() {
  const { getItemsPerPage } = useResponsive();
  const defaultItemsPerPage = getItemsPerPage('grid');

  const creatingRef = useRef(false);
  const [hasInitialized, setHasInitialized] = useState(false);
  const [selectedDevice, setSelectedDevice] = useState('');
  const [filter, setFilter] = useState('all');
  const [configFilter, setConfigFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(defaultItemsPerPage);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [selectedBackup, setSelectedBackup] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('running');
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const [showProgressModal, setShowProgressModal] = useState(false);
  const [backupProgress, setBackupProgress] = useState(INITIAL_PROGRESS);
  const [backupForm, setBackupForm] = useState(INITIAL_BACKUP_FORM);
  const [restoreForm, setRestoreForm] = useState(INITIAL_RESTORE_FORM);

  const { confirmationState, showConfirmation } = useConfirmation();
  const { invalidateBackups, invalidateAuditLogs } = useInvalidateNetworkQueries();
  const { can } = useAuth();
  const { t } = useLanguage();
  const canCreateBackup = can('backups:create');
  const canRestoreBackup = can('backups:restore');
  const canDeleteBackup = can('backups:delete');

  const backupsQuery = useBackupsQuery({
    device_id: selectedDevice,
    backup_type: filter,
    limit: 50,
  });
  const devicesQuery = useDevicesQuery({ status: 'active' });

  const { refetch: refetchBackups, isLoading: backupsLoading, isFetching: backupsFetching, isError: backupsError, error: backupsErrObj } = backupsQuery;
  const { refetch: refetchDevices, isLoading: devicesLoading, isFetching: devicesFetching } = devicesQuery;

  const backups = useMemo(() => backupsQuery.data?.backups || [], [backupsQuery.data]);
  const devices = useMemo(() => devicesQuery.data || [], [devicesQuery.data]);
  const refreshing = backupsFetching || devicesFetching;

  useEffect(() => {
    if (!backupsLoading && !devicesLoading) {
      setHasInitialized(true);
    }
  }, [backupsLoading, devicesLoading]);

  useEffect(() => {
    if (backupsError && !creatingRef.current) {
      const message = backupsErrObj?.response?.data?.message || backupsErrObj?.message || 'Failed to load backups';
      toast.error(`Failed to load data: ${message}`);
    }
  }, [backupsError, backupsErrObj]);

  const handleRefresh = useCallback(() => {
    refetchBackups();
    refetchDevices();
  }, [refetchBackups, refetchDevices]);

  const handleCreateBackup = useCallback(async (e) => {
    e.preventDefault();
    if (!backupForm.device_id || !backupForm.backup_name) {
      toast.error('Please fill in all required fields');
      return;
    }

    const selectedDeviceObj = devices.find(
      (d) => d.id === backupForm.device_id || d._id === backupForm.device_id
    );
    const deviceName = selectedDeviceObj?.name || 'Device';

    creatingRef.current = true;
    setCreating(true);
    setShowCreateModal(false);

    setBackupProgress({
      step: 'connect',
      error: null,
      deviceName,
      backupName: backupForm.backup_name,
    });
    setShowProgressModal(true);

    const progressSteps = ['authenticate', 'running', 'startup', 'save'];
    let stepIndex = 0;
    const progressTimer = setInterval(() => {
      if (stepIndex < progressSteps.length) {
        const nextStep = progressSteps[stepIndex++];
        setBackupProgress((prev) =>
          prev.step === 'complete' || prev.step === 'error'
            ? prev
            : { ...prev, step: nextStep }
        );
      } else {
        clearInterval(progressTimer);
      }
    }, 900);

    try {
      await axios.post('/backups', {
        ...backupForm,
        tags: backupForm.tags.filter((tag) => tag.trim() !== ''),
        config_type: backupForm.config_type,
      });

      clearInterval(progressTimer);
      setBackupProgress((prev) => ({ ...prev, step: 'complete' }));
      setBackupForm(INITIAL_BACKUP_FORM);

      await Promise.all([invalidateBackups(), invalidateAuditLogs()]);
    } catch (error) {
      clearInterval(progressTimer);
      console.error('❌ Error creating backup:', error);
      const errorMessage = error.response?.data?.message || error.message || 'Failed to create backup';
      setBackupProgress((prev) => ({
        ...prev,
        step: 'error',
        error: errorMessage,
      }));
    } finally {
      clearInterval(progressTimer);
      creatingRef.current = false;
      setCreating(false);
    }
  }, [backupForm, devices, invalidateAuditLogs, invalidateBackups]);

  const handleRetryBackup = useCallback(() => {
    setShowProgressModal(false);
    setShowCreateModal(true);
  }, []);

  const handleCloseProgressModal = useCallback(() => {
    setShowProgressModal(false);
    setBackupProgress(INITIAL_PROGRESS);
  }, []);

  const handleOpenRestoreModal = useCallback((backup) => {
    setSelectedBackup(backup);
    setRestoreForm(INITIAL_RESTORE_FORM);
    setShowRestoreModal(true);
  }, []);

  const handleRestoreBackup = useCallback(async (e) => {
    e.preventDefault();
    if (!selectedBackup || !restoreForm.restore_type) {
      toast.error('Please select a backup and restore type');
      return;
    }

    const restoreScopeText = restoreForm.restore_type === 'startup'
      ? 'replace the startup configuration'
      : restoreForm.restore_type === 'both'
        ? 'restore both configurations'
        : 'apply to running configuration';

    const confirmed = await showConfirmation({
      title: 'Restore Configuration',
      message: `Are you sure you want to restore "${selectedBackup.backup_name}"?\n\nThis will ${restoreScopeText}.`,
      confirmText: 'Restore',
      cancelText: 'Cancel',
      type: 'warning',
    });

    if (!confirmed) return;

    setRestoring(true);
    const toastId = toast.loading(`Restoring backup "${selectedBackup.backup_name}"...`);

    try {
      await axios.post(`/backups/${selectedBackup.id}/restore`, {
        restore_type: restoreForm.restore_type,
        create_checkpoint: restoreForm.create_checkpoint,
      });

      toast.success(`Backup "${selectedBackup.backup_name}" restored successfully!`, { id: toastId });
      setShowRestoreModal(false);
      setRestoreForm(INITIAL_RESTORE_FORM);

      await Promise.all([invalidateBackups(), invalidateAuditLogs()]);
    } catch (error) {
      console.error('❌ Error restoring backup:', error);
      const errorData = error.response?.data;
      let errorMessage = errorData?.message || error.message || 'Failed to restore backup';

      if (errorData?.details) {
        errorMessage += '\n\nValidation errors:\n' + errorData.details.map((d) => `• ${d.message}`).join('\n');
      }

      toast.error(errorMessage, { id: toastId, duration: 10000 });
    } finally {
      setRestoring(false);
    }
  }, [invalidateAuditLogs, invalidateBackups, restoreForm, selectedBackup, showConfirmation]);

  const handleDeleteBackup = useCallback(async (backup) => {
    const confirmed = await showConfirmation({
      title: 'Delete Backup',
      message: `Are you sure you want to delete backup "${backup.backup_name}"?\n\nThis action cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger',
    });

    if (!confirmed) return;

    try {
      await axios.delete(`/backups/${backup.id}`);
      toast.success(`Backup "${backup.backup_name}" deleted successfully!`);
      await Promise.all([invalidateBackups(), invalidateAuditLogs()]);
    } catch (error) {
      console.error('❌ Error deleting backup:', error);
      toast.error('Failed to delete backup: ' + (error.response?.data?.message || error.message));
    }
  }, [invalidateAuditLogs, invalidateBackups, showConfirmation]);

  const handleSetRestorePoint = useCallback(async (backup) => {
    try {
      await axios.post(`/backups/${backup.id}/set-restore-point`);
      toast.success(`Backup "${backup.backup_name}" marked as restore point!`);
      await Promise.all([invalidateBackups(), invalidateAuditLogs()]);
    } catch (error) {
      console.error('❌ Error setting restore point:', error);
      toast.error('Failed to set restore point: ' + (error.response?.data?.message || error.message));
    }
  }, [invalidateAuditLogs, invalidateBackups]);

  const handlePreviewBackup = useCallback(async (backup) => {
    setPreviewLoading(true);
    setShowPreviewModal(true);
    setPreviewData(null);
    setActiveTab('running');

    const toastId = toast.loading(`Loading preview for ${backup.backup_name}...`);

    try {
      const response = await axios.get(`/backups/${backup.id}/preview`);
      if (response.data.success) {
        setPreviewData(response.data);
        toast.success('Preview loaded successfully!', { id: toastId });
      } else {
        toast.error(`Failed to load preview: ${response.data.message}`, { id: toastId });
        setShowPreviewModal(false);
      }
    } catch (error) {
      console.error('❌ Preview error:', error);
      toast.error(`Failed to load preview: ${error.response?.data?.message || error.message}`, { id: toastId });
      setShowPreviewModal(false);
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const addTag = useCallback(() => {
    setBackupForm((prev) => ({
      ...prev,
      tags: [...prev.tags, ''],
    }));
  }, []);

  const updateTag = useCallback((index, value) => {
    setBackupForm((prev) => {
      const nextTags = [...prev.tags];
      nextTags[index] = value;
      return { ...prev, tags: nextTags };
    });
  }, []);

  const removeTag = useCallback((index) => {
    setBackupForm((prev) => ({
      ...prev,
      tags: prev.tags.filter((_, i) => i !== index),
    }));
  }, []);

  const closeCreateModal = useCallback(() => setShowCreateModal(false), []);
  const closePreviewModal = useCallback(() => setShowPreviewModal(false), []);
  const closeRestoreModal = useCallback(() => setShowRestoreModal(false), []);
  const closeCompareModal = useCallback(() => setShowCompareModal(false), []);

  const filteredBackups = useMemo(() => {
    const query = searchTerm.toLowerCase();
    return backups.filter((backup) => {
      const matchesSearch = !query || (
        backup?.backup_name?.toLowerCase().includes(query) ||
        backup?.device_name?.toLowerCase().includes(query) ||
        (backup?.description && backup.description.toLowerCase().includes(query))
      );
      const matchesConfigType = configFilter === 'all' || backup?.config_type === configFilter;
      return matchesSearch && matchesConfigType;
    });
  }, [backups, searchTerm, configFilter]);

  const totalPages = Math.ceil(filteredBackups.length / itemsPerPage);
  const paginatedBackups = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filteredBackups.slice(start, start + itemsPerPage);
  }, [filteredBackups, currentPage, itemsPerPage]);

  const handleItemsPerPageChange = useCallback((newSize) => {
    setItemsPerPage(newSize);
    setCurrentPage(1);
  }, []);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, configFilter, selectedDevice, filter]);

  const stats = useMemo(() => ({
    total: backups.length,
    manual: backups.filter((b) => b?.backup_type === 'manual').length,
    restorePoints: backups.filter((b) => b?.is_restore_point).length,
    totalSize: backups.reduce((sum, b) => {
      const fileSize = b?.file_size || 0;
      return sum + (typeof fileSize === 'number' ? fileSize : 0);
    }, 0),
  }), [backups]);

  if (!hasInitialized && (backupsLoading || devicesLoading)) {
    return <PageLoader message="Loading backups..." />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        title={t('backups.title')}
        subtitle={t('backups.subtitle')}
        icon={HardDriveDownloadIcon}
        iconColor="orange"
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowCompareModal(true)}
              disabled={backups.length < 2}
              title={backups.length < 2 ? 'Need at least 2 backups to compare' : 'Compare two backups side-by-side'}
              className="btn btn-secondary btn-md"
            >
              <GitCompare className="h-4 w-4 mr-2" />
              {t('backups.compareBackups')}
            </button>
            {canCreateBackup && (
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="btn btn-primary btn-md"
              >
                <PlusIcon className="h-4 w-4 mr-2" />
                {t('backups.createBackup')}
              </button>
            )}
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="btn btn-secondary btn-md"
            >
              <RefreshCwIcon className={`h-4 w-4 mr-2 ${refreshing ? 'animate-spin' : ''}`} />
              {t('common.refresh')}
            </button>
          </>
        }
      />

      {/* Statistics Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="stat-card">
          <div className="flex items-center">
            <div className="stat-icon-blue">
              <Archive className="h-6 w-6" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Backups</p>
              <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">{stats.total}</p>
            </div>
          </div>
        </div>

        <div className="stat-card">
          <div className="flex items-center">
            <div className="stat-icon-green">
              <ClockIcon className="h-6 w-6" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Manual</p>
              <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">{stats.manual}</p>
            </div>
          </div>
        </div>

        <div className="stat-card">
          <div className="flex items-center">
            <div className="stat-icon-orange">
              <ShieldIcon className="h-6 w-6" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Restore Pts</p>
              <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">{stats.restorePoints}</p>
            </div>
          </div>
        </div>

        <div className="stat-card">
          <div className="flex items-center">
            <div className="stat-icon-purple">
              <ServerIcon className="h-6 w-6" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Devices</p>
              <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">{devices.length}</p>
            </div>
          </div>
        </div>

        <div className="stat-card">
          <div className="flex items-center">
            <div className="p-3 rounded-xl bg-indigo-100 dark:bg-indigo-900/50 text-indigo-600 dark:text-indigo-400">
              <FileTextIcon className="h-6 w-6" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Total Size</p>
              <p className="text-2xl font-bold text-gray-900 dark:text-white tabular-nums">{formatFileSize(stats.totalSize)}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Filters and Search */}
      <div className="card">
        <div className="card-body">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between space-y-4 lg:space-y-0 lg:space-x-6">
            <div className="flex flex-col sm:flex-row space-y-4 sm:space-y-0 sm:space-x-4 flex-1">
              {/* Search */}
              <div className="relative flex-1 max-w-xs">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <SearchIcon className="h-5 w-5 text-gray-400" />
                </div>
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="input pl-10"
                  placeholder="Search backups..."
                />
              </div>

              {/* Device Filter */}
              <div className="flex-1 max-w-xs">
                <select
                  value={selectedDevice}
                  onChange={(e) => setSelectedDevice(e.target.value)}
                  className="input"
                >
                  <option value="">All Devices</option>
                  {devices.map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.name} ({device.type})
                    </option>
                  ))}
                </select>
              </div>

              {/* Type Filter */}
              <div className="flex-1 max-w-xs">
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className="input"
                >
                  <option value="all">All Types</option>
                  <option value="manual">Manual</option>
                  <option value="pre_change">Pre-Change</option>
                  <option value="auto">Auto</option>
                </select>
              </div>

              {/* Config Type Filter */}
              <div className="flex-1 max-w-xs">
                <select
                  value={configFilter}
                  onChange={(e) => setConfigFilter(e.target.value)}
                  className="input"
                >
                  <option value="all">All Configs</option>
                  <option value="running-config">Running Only</option>
                  <option value="startup-config">Startup Only</option>
                  <option value="both">Both Configs</option>
                </select>
              </div>
            </div>
          </div>

          <div className="text-sm text-gray-500 dark:text-gray-400 mt-4 tabular-nums">
            {filteredBackups.length} of {backups.length} backups
          </div>
        </div>
      </div>

      {/* Backup List */}
      {backupsLoading ? (
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-12">
          <div className="text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
            <p className="text-gray-600 dark:text-gray-400">Loading backups...</p>
          </div>
        </div>
      ) : filteredBackups.length === 0 ? (
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-12">
          <div className="text-center">
            <Archive className="h-12 w-12 text-gray-400 mx-auto mb-4" />
            <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">
              {backups.length === 0 ? 'No backups found' : 'No backups match your search'}
            </h3>
            <p className="text-gray-600 dark:text-gray-400 mb-6">
              {backups.length === 0
                ? 'Create your first backup to get started'
                : 'Try adjusting your search or filter criteria'}
            </p>
            {backups.length === 0 && canCreateBackup && (
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="btn btn-primary btn-md"
              >
                <PlusIcon className="h-4 w-4 mr-2" />
                Create First Backup
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {paginatedBackups.map((backup, idx) => (
            <div key={backup.id} className="stagger-item h-full" style={{ '--stagger-index': idx }}>
              <BackupCard
                backup={backup}
                canCreateBackup={canCreateBackup}
                canRestoreBackup={canRestoreBackup}
                canDeleteBackup={canDeleteBackup}
                onRestore={handleOpenRestoreModal}
                onPreview={handlePreviewBackup}
                onSetRestorePoint={handleSetRestorePoint}
                onDelete={handleDeleteBackup}
              />
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {filteredBackups.length > 0 && (
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={filteredBackups.length}
          itemsPerPage={itemsPerPage}
          onPageChange={setCurrentPage}
          onItemsPerPageChange={handleItemsPerPageChange}
          showPageSizeSelector={true}
        />
      )}

      {/* Create Backup Modal */}
      <BackupCreateModal
        isOpen={showCreateModal}
        onClose={closeCreateModal}
        onSubmit={handleCreateBackup}
        backupForm={backupForm}
        setBackupForm={setBackupForm}
        devices={devices}
        creating={creating}
        onAddTag={addTag}
        onUpdateTag={updateTag}
        onRemoveTag={removeTag}
      />

      {/* Preview Modal */}
      <BackupPreviewModal
        isOpen={showPreviewModal}
        onClose={closePreviewModal}
        previewLoading={previewLoading}
        previewData={previewData}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
      />

      {/* Restore Modal */}
      <BackupRestoreModal
        isOpen={showRestoreModal}
        onClose={closeRestoreModal}
        selectedBackup={selectedBackup}
        restoreForm={restoreForm}
        setRestoreForm={setRestoreForm}
        restoring={restoring}
        onConfirmRestore={handleRestoreBackup}
      />

      {/* Compare Modal */}
      <BackupCompareModal
        isOpen={showCompareModal}
        onClose={closeCompareModal}
        backups={backups}
      />

      {/* Confirmation Modal */}
      <ConfirmationModal
        isOpen={confirmationState.isOpen}
        onClose={confirmationState.onCancel}
        onConfirm={confirmationState.onConfirm}
        title={confirmationState.title}
        message={confirmationState.message}
        confirmText={confirmationState.confirmText}
        cancelText={confirmationState.cancelText}
        type={confirmationState.type}
        loading={confirmationState.loading}
        loadingText={confirmationState.loadingText}
      />

      {/* Backup Creation Progress Modal */}
      <BackupCreationModal
        isOpen={showProgressModal}
        onClose={handleCloseProgressModal}
        deviceName={backupProgress.deviceName}
        backupName={backupProgress.backupName}
        currentStep={backupProgress.step}
        error={backupProgress.error}
        onRetry={handleRetryBackup}
      />
    </div>
  );
}

export default BackupManagement;
