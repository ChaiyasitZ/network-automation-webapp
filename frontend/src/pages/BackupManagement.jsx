import { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import toast from 'react-hot-toast';
import { 
  HardDriveDownloadIcon,
  Archive,
  RefreshCwIcon,
  DownloadIcon,
  UploadIcon,
  TrashIcon,
  ClockIcon,
  ServerIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  XCircleIcon,
  TagIcon,
  ShieldIcon,
  FolderIcon,
  FileTextIcon,
  PlusIcon,
  SearchIcon,
  EyeIcon
} from 'lucide-react';
import ConfirmationModal from '../components/ConfirmationModal';
import BackupCreationModal from '../components/BackupCreationModal';
import PageLoader from '../components/PageLoader';
import Pagination from '../components/Pagination';
import { useConfirmation } from '../hooks/useConfirmation';
import { useResponsive } from '../hooks/useResponsive';
import ZoomControls from '../components/ZoomControls';

// Helper to format file size (moved outside component)
const formatFileSize = (bytes) => {
  if (!bytes || bytes === 0) return '0 B';
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${Math.round(bytes / Math.pow(1024, i) * 100) / 100} ${sizes[i]}`;
};

// Helper to format date (moved outside component)
const formatDate = (dateValue) => {
  if (!dateValue || dateValue === undefined || dateValue === null) {
    return 'No date available';
  }
  
  try {
    // Handle both timestamps (numbers) and date strings
    const date = typeof dateValue === 'number' 
      ? new Date(dateValue)
      : new Date(dateValue);
    
    if (isNaN(date.getTime())) {
      return 'Invalid date';
    }
    
    return date.toLocaleString();
  } catch {
    return 'Date error';
  }
};

function BackupManagement() {
  const { getItemsPerPage } = useResponsive();
  const defaultItemsPerPage = getItemsPerPage('grid');
  
  const [backups, setBackups] = useState([]);
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [initialLoad, setInitialLoad] = useState(true);
  const [selectedDevice, setSelectedDevice] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [selectedBackup, setSelectedBackup] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('running');
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [filter, setFilter] = useState('all');
  const [configFilter, setConfigFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(defaultItemsPerPage);
  
  // Backup creation progress state
  const [showProgressModal, setShowProgressModal] = useState(false);
  const [backupProgress, setBackupProgress] = useState({
    step: 'connect',  // 'connect' | 'authenticate' | 'running' | 'startup' | 'save' | 'complete' | 'error'
    error: null,
    deviceName: '',
    backupName: ''
  });
  
  // Form state
  const [backupForm, setBackupForm] = useState({
    device_id: '',
    backup_name: '',
    description: '',
    backup_type: 'manual',
    config_type: 'running-config',
    tags: []
  });
  
  const [restoreForm, setRestoreForm] = useState({
    restore_type: 'running',
    create_checkpoint: true
  });

  const { confirmationState, showConfirmation } = useConfirmation();

  // Define fetchData before using it in useEffect
  const fetchData = useCallback(async () => {
    try {
      if (initialLoad) setLoading(true);
      
      // Fetch backups and devices first (required)
      const [backupsResponse, devicesResponse] = await Promise.all([
        axios.get('/backups', {
          params: {
            device_id: selectedDevice || undefined,
            backup_type: filter !== 'all' ? filter : undefined,
            limit: 50
          }
        }),
        axios.get('/devices?status=active')
      ]);

      // Ensure we have proper data structure
      const backupsData = backupsResponse.data?.backups || backupsResponse.data || [];
      const devicesData = devicesResponse.data?.devices || devicesResponse.data || [];
      
      setBackups(Array.isArray(backupsData) ? backupsData : []);
      setDevices(Array.isArray(devicesData) ? devicesData : []);
      
    } catch (error) {
      console.error('❌ Error fetching data:', error);
      // Don't show toast during silent refresh after backup creation
      if (!creating) {
        toast.error('Failed to load data: ' + (error.response?.data?.message || error.message));
      }
      // Set empty arrays as fallback
      setBackups([]);
      setDevices([]);
    } finally {
      setLoading(false);
      setInitialLoad(false);
    }
  }, [selectedDevice, filter, creating, initialLoad]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleCreateBackup = async (e) => {
    e.preventDefault();
    if (!backupForm.device_id || !backupForm.backup_name) {
      toast.error('Please fill in all required fields');
      return;
    }

    // Find device name for progress modal
    const selectedDeviceObj = (devices || []).find(d => 
      d.id === backupForm.device_id || d._id === backupForm.device_id
    );
    const deviceName = selectedDeviceObj?.name || 'Device';

    setCreating(true);
    setShowCreateModal(false); // Close create modal
    
    // Initialize progress modal
    setBackupProgress({
      step: 'connect',
      error: null,
      deviceName: deviceName,
      backupName: backupForm.backup_name
    });
    setShowProgressModal(true);
    
    // Simulate progress steps (since backend doesn't send real-time updates)
    const simulateProgress = async () => {
      const steps = ['connect', 'authenticate', 'running', 'startup', 'save'];
      for (let i = 0; i < steps.length - 1; i++) {
        await new Promise(resolve => setTimeout(resolve, 800 + Math.random() * 400));
        setBackupProgress(prev => ({ ...prev, step: steps[i + 1] }));
      }
    };

    // Start progress simulation
    const progressPromise = simulateProgress();
    
    try {
      await axios.post('/backups', {
        ...backupForm,
        tags: backupForm.tags.filter(tag => tag.trim() !== ''),
        config_type: backupForm.config_type
      });

      // Wait for progress animation to catch up
      await progressPromise;
      
      // Show complete
      setBackupProgress(prev => ({ ...prev, step: 'complete' }));

      // Reset form
      setBackupForm({
        device_id: '',
        backup_name: '',
        description: '',
        backup_type: 'manual',
        config_type: 'running-config',
        tags: []
      });

      console.log('✅ Backup created successfully!');
      
      // Refresh data after successful creation
      await fetchData();
    } catch (error) {
      console.error('❌ Error creating backup:', error);
      
      const errorData = error.response?.data;
      let errorMessage = 'Failed to create backup';
      
      if (errorData?.message) {
        errorMessage = errorData.message;
      } else if (error.message) {
        errorMessage = error.message;
      }
      
      // Show error in progress modal
      setBackupProgress(prev => ({ 
        ...prev, 
        step: 'error',
        error: errorMessage 
      }));
    } finally {
      setCreating(false);
    }
  };
  
  // Handle retry from progress modal
  const handleRetryBackup = () => {
    setShowProgressModal(false);
    setShowCreateModal(true);
  };
  
  // Handle close progress modal
  const handleCloseProgressModal = () => {
    setShowProgressModal(false);
    setBackupProgress({
      step: 'connect',
      error: null,
      deviceName: '',
      backupName: ''
    });
  };



  const handleRestoreBackup = async (e) => {
    e.preventDefault();
    if (!selectedBackup || !restoreForm.restore_type) {
      toast.error('Please select a backup and restore type');
      return;
    }

    const confirmed = await showConfirmation({
      title: 'Restore Configuration',
      message: `Are you sure you want to restore "${selectedBackup.backup_name}"?\n\nThis will ${restoreForm.restore_type === 'startup' ? 'replace the startup configuration' : restoreForm.restore_type === 'both' ? 'restore both configurations' : 'apply to running configuration'}.`,
      confirmText: 'Restore',
      cancelText: 'Cancel',
      type: 'warning'
    });

    if (!confirmed) return;

    setRestoring(true);
    const toastId = toast.loading(`Restoring backup "${selectedBackup.backup_name}"...`);
    
    try {
      console.log('🔄 Sending restore request:', {
        backup_id: selectedBackup.id,
        restore_form: restoreForm,
        url: `/backups/${selectedBackup.id}/restore`
      });
      
      // Ensure we only send the required fields (no backup_id)
      const restoreData = {
        restore_type: restoreForm.restore_type,
        create_checkpoint: restoreForm.create_checkpoint
      };
      
      console.log('📤 Actual restore data being sent:', restoreData);
      
      const response = await axios.post(`/backups/${selectedBackup.id}/restore`, restoreData);
      
      console.log('✅ Configuration restored successfully!');
      console.log('Summary:',
        `Backup: ${selectedBackup.backup_name}\n` +
        `Device: ${selectedBackup.device_name}\n` +
        `Type: ${response.data.restore_details.restore_type}\n` +
        `Checkpoint created: ${response.data.restore_details.checkpoint_created ? 'Yes' : 'No'}`);
      
      toast.success(`Backup "${selectedBackup.backup_name}" restored successfully!`, { id: toastId });
      
      setShowRestoreModal(false);
      setRestoreForm({
        restore_type: 'running',
        create_checkpoint: true,
        description: ''
      });
      
      fetchData();
    } catch (error) {
      console.error('❌ Error restoring backup:', error);
      console.error('❌ Error details:', {
        status: error.response?.status,
        data: error.response?.data,
        message: error.message
      });
      
      const errorData = error.response?.data;
      let errorMessage = 'Failed to restore backup';
      
      if (errorData?.message) {
        errorMessage = errorData.message;
      } else if (error.message) {
        errorMessage = error.message;
      }
      
      // Show validation details if available
      if (errorData?.details) {
        console.error('❌ Validation details:', errorData.details);
        errorMessage += '\n\nValidation errors:\n' + 
          errorData.details.map(d => `• ${d.message}`).join('\n');
      }
      
      toast.error(errorMessage, { 
        id: toastId,
        duration: 10000  // Longer duration for detailed error messages
      });
    } finally {
      setRestoring(false);
    }
  };

  const handleDeleteBackup = async (backup) => {
    const confirmed = await showConfirmation({
      title: 'Delete Backup',
      message: `Are you sure you want to delete backup "${backup.backup_name}"?\n\nThis action cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger'
    });

    if (!confirmed) return;

    try {
      await axios.delete(`/backups/${backup.id}`);
      console.log('✅ Backup deleted successfully!');
      toast.success(`Backup "${backup.backup_name}" deleted successfully!`);
      fetchData();
    } catch (error) {
      console.error('❌ Error deleting backup:', error);
      toast.error('Failed to delete backup: ' + (error.response?.data?.message || error.message));
    }
  };

  const handleSetRestorePoint = async (backup) => {
    try {
      await axios.post(`/backups/${backup.id}/set-restore-point`);
      console.log(`✅ Backup "${backup.backup_name}" marked as restore point!`);
      toast.success(`Backup "${backup.backup_name}" marked as restore point!`);
      fetchData();
    } catch (error) {
      console.error('❌ Error setting restore point:', error);
      toast.error('Failed to set restore point: ' + (error.response?.data?.message || error.message));
    }
  };

  const getBackupTypeIcon = (type) => {
    switch (type) {
      case 'manual':
        return <Archive className="h-4 w-4 text-blue-600 dark:text-blue-400" />;
      default:
        return <FolderIcon className="h-4 w-4 text-gray-600 dark:text-gray-400" />;
    }
  };

  const getBackupTypeBadge = (type) => {
    const styles = {
      manual: 'bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-300'
    };
    return styles[type] || 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-300';
  };

  const addTag = () => {
    setBackupForm({
      ...backupForm,
      tags: [...backupForm.tags, '']
    });
  };

  const updateTag = (index, value) => {
    const newTags = [...backupForm.tags];
    newTags[index] = value;
    setBackupForm({
      ...backupForm,
      tags: newTags
    });
  };

  const removeTag = (index) => {
    setBackupForm({
      ...backupForm,
      tags: backupForm.tags.filter((_, i) => i !== index)
    });
  };

  // Memoized: Filter backups based on search term and config type
  const filteredBackups = useMemo(() => {
    return (backups || []).filter(backup => {
      // Search term filter
      const matchesSearch = !searchTerm || (
        backup?.backup_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        backup?.device_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (backup?.description && backup.description.toLowerCase().includes(searchTerm.toLowerCase()))
      );
      
      // Configuration type filter
      const matchesConfigType = configFilter === 'all' || backup?.config_type === configFilter;
      
      return matchesSearch && matchesConfigType;
    });
  }, [backups, searchTerm, configFilter]);

  // Pagination
  const totalPages = Math.ceil(filteredBackups.length / itemsPerPage);
  const paginatedBackups = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filteredBackups.slice(start, start + itemsPerPage);
  }, [filteredBackups, currentPage, itemsPerPage]);

  // Handle items per page change
  const handleItemsPerPageChange = useCallback((newSize) => {
    setItemsPerPage(newSize);
    setCurrentPage(1); // Reset to first page when changing page size
  }, []);

  // Reset to first page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, configFilter]);

  // Memoized: Calculate statistics - only recalculates when backups change
  const stats = useMemo(() => ({
    total: (backups || []).length,
    manual: (backups || []).filter(b => b?.backup_type === 'manual').length,
    restorePoints: (backups || []).filter(b => b?.is_restore_point).length,
    runningOnly: (backups || []).filter(b => b?.config_type === 'running-config').length,
    startupOnly: (backups || []).filter(b => b?.config_type === 'startup-config').length,
    bothConfigs: (backups || []).filter(b => b?.config_type === 'both').length,
    totalSize: (backups || []).reduce((sum, b) => {
      const fileSize = b?.file_size || 0;
      return sum + (typeof fileSize === 'number' ? fileSize : 0);
    }, 0)
  }), [backups]);

  const handlePreviewBackup = async (backup) => {
    console.log('🔍 Preview button clicked for backup:', backup.backup_name);
    console.log('🔍 Backup ID:', backup.id);
    console.log('🔍 Full API URL will be:', `/backups/${backup.id}/preview`);
    
    // Test backend connectivity first
    try {
      console.log('🧪 Testing backend connectivity...');
      const healthCheck = await axios.get('/backups');
      console.log('✅ Backend is accessible, backups response:', healthCheck.status);
    } catch (healthError) {
      console.error('❌ Backend connectivity test failed:', healthError);
      toast.error('Backend server is not accessible. Please start the server.');
      return;
    }
    
    setPreviewLoading(true);
    setShowPreviewModal(true);
    setPreviewData(null);
    setActiveTab('running');
    
    const toastId = toast.loading(`Loading preview for ${backup.backup_name}...`);
    
    try {
      console.log('🚀 Making API request to:', `/backups/${backup.id}/preview`);
      const response = await axios.get(`/backups/${backup.id}/preview`);
      
      if (response.data.success) {
        setPreviewData(response.data);
        toast.success(`Preview loaded successfully!`, { id: toastId });
        console.log('🔍 Preview data:', response.data);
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
  };

  // Loading state
  if (loading && initialLoad) {
    return <PageLoader message="Loading backups..." />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white flex items-center gap-3">
            <div className="p-2 bg-orange-100 dark:bg-orange-900/50 rounded-xl">
              <HardDriveDownloadIcon className="h-7 w-7 text-orange-600 dark:text-orange-400" />
            </div>
            Backup Management
          </h1>
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            Create, restore, and manage device configuration backups
          </p>
        </div>
        <div className="flex items-center space-x-3">
          <ZoomControls />
          <button
            onClick={() => setShowCreateModal(true)}
            className="btn btn-primary btn-md"
          >
            <PlusIcon className="h-4 w-4 mr-2" />
            Add Backup
          </button>
          <button
            onClick={fetchData}
            disabled={loading}
            className="btn btn-secondary btn-md"
          >
            <RefreshCwIcon className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Backups Section */}
      {/* Statistics Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="stat-card">
          <div className="flex items-center">
            <div className="stat-icon-blue">
              <Archive className="h-6 w-6" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Backups</p>
              <p className="text-2xl font-bold text-gray-900 dark:text-white">{stats.total}</p>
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
              <p className="text-2xl font-bold text-gray-900 dark:text-white">{stats.manual}</p>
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
              <p className="text-2xl font-bold text-gray-900 dark:text-white">{stats.restorePoints}</p>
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
              <p className="text-2xl font-bold text-gray-900 dark:text-white">{(devices || []).length}</p>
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
              <p className="text-2xl font-bold text-gray-900 dark:text-white">{formatFileSize(stats.totalSize)}</p>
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
                  {(devices || []).map((device) => (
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

          <div className="text-sm text-gray-500 dark:text-gray-400 mt-4">
            {filteredBackups.length} of {(backups || []).length} backups
          </div>
        </div>
      </div>

      {/* Backup List */}
      {loading ? (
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
              {(backups || []).length === 0 ? 'No backups found' : 'No backups match your search'}
            </h3>
            <p className="text-gray-600 dark:text-gray-400 mb-6">
              {(backups || []).length === 0 
                ? 'Create your first backup to get started'
                : 'Try adjusting your search or filter criteria'
              }
            </p>
            {(backups || []).length === 0 && (
              <button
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
          {paginatedBackups.map((backup) => (
            <div key={backup.id} className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 hover:shadow-md transition-shadow flex flex-col">
              {/* Card Header */}
              <div className="p-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {getBackupTypeIcon(backup.backup_type)}
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-white truncate">{backup.backup_name}</h3>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${getBackupTypeBadge(backup.backup_type)}`}>
                      Manual
                    </span>
                    {backup.config_type && (
                      <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300">
                        {backup.config_type === 'running-config' ? 'Running' : backup.config_type === 'startup-config' ? 'Startup' : 'Both'}
                      </span>
                    )}
                    {backup.is_restore_point && (
                      <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-orange-100 dark:bg-orange-900/50 text-orange-700 dark:text-orange-300">
                        <ShieldIcon className="h-3 w-3 inline mr-0.5" />RP
                      </span>
                    )}
                  </div>
                </div>
                
                {/* Device & metadata */}
                <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
                  <span className="flex items-center gap-1">
                    <ServerIcon className="h-3 w-3" />
                    {backup.device_name}
                  </span>
                  <span>{formatFileSize(backup.file_size)}</span>
                  <span>{formatDate(backup.createdAt || backup.created_at)}</span>
                </div>
              </div>
              
              {/* Card Footer */}
              <div className="px-3 py-2 border-t border-gray-100 dark:border-gray-700 mt-auto">
                <div className="flex items-center justify-between">
                  <button
                    onClick={() => {
                      setSelectedBackup(backup);
                      setRestoreForm({ restore_type: 'running', create_checkpoint: true });
                      setShowRestoreModal(true);
                    }}
                    className="btn btn-primary btn-sm"
                  >
                    <UploadIcon className="h-3 w-3 mr-1" />Restore
                  </button>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => handlePreviewBackup(backup)} className="btn btn-secondary btn-sm" title="Preview" aria-label="Preview backup">
                      <EyeIcon className="h-3.5 w-3.5" />
                    </button>
                    {!backup.is_restore_point && (
                      <button onClick={() => handleSetRestorePoint(backup)} className="btn btn-secondary btn-sm" title="Set Restore Point" aria-label="Set restore point">
                        <ShieldIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button onClick={() => handleDeleteBackup(backup)} className="btn btn-danger btn-sm" title="Delete" aria-label="Delete backup">
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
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
      {showCreateModal && createPortal(
        <div className="modal-overlay fixed inset-0 bg-gray-900/50 backdrop-blur-sm flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-lg w-full mx-4 max-h-screen overflow-y-auto modal-scrollbar animate-fade-in">
            <form onSubmit={handleCreateBackup}>
              <div className="px-6 py-5 border-b border-gray-100 dark:border-gray-700">
                <h3 className="text-xl font-semibold text-gray-900 dark:text-white">
                  Create New Backup
                </h3>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  Create a configuration backup for a network device
                </p>
              </div>
              
              <div className="px-6 py-4 space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Device *</label>
                  <select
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
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Backup Name *</label>
                  <input
                    type="text"
                    required
                    className="input mt-1"
                    placeholder="e.g., Pre-maintenance backup"
                    value={backupForm.backup_name}
                    onChange={(e) => setBackupForm({ ...backupForm, backup_name: e.target.value })}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Description</label>
                  <textarea
                    className="input mt-1"
                    rows="2"
                    placeholder="Optional description for this backup..."
                    value={backupForm.description}
                    onChange={(e) => setBackupForm({ ...backupForm, description: e.target.value })}
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Backup Type</label>
                    <select
                      className="input mt-1"
                      value={backupForm.backup_type}
                      onChange={(e) => setBackupForm({ ...backupForm, backup_type: e.target.value })}
                    >
                      <option value="manual">Manual</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Configuration Type</label>
                    <select
                      className="input mt-1"
                      value={backupForm.config_type}
                      onChange={(e) => setBackupForm({ ...backupForm, config_type: e.target.value })}
                    >
                      <option value="running-config">Running Config Only</option>
                      <option value="startup-config">Startup Config Only</option>
                      <option value="both">Both Running & Startup</option>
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
                          onChange={(e) => updateTag(index, e.target.value)}
                          placeholder="Enter tag"
                          className="input flex-1"
                        />
                        <button
                          type="button"
                          onClick={() => removeTag(index)}
                          className="btn btn-outline-danger btn-sm"
                          aria-label="Remove tag"
                        >
                          <XCircleIcon className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => addTag()}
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
                  onClick={() => setShowCreateModal(false)}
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
          </div>
        </div>,
        document.body
      )}

      {/* Preview Modal */}
      {showPreviewModal && createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto overlay-scrollbar">
          {/* Backdrop */}
          <div 
            className="fixed inset-0 bg-black/50 backdrop-blur-sm transition-opacity"
            onClick={() => setShowPreviewModal(false)}
          ></div>
          
          {/* Modal Container */}
          <div className="fixed inset-0 flex items-center justify-center p-4 pointer-events-none">
            <div className="bg-white dark:bg-gray-800 rounded-lg text-left overflow-hidden shadow-xl transform transition-all max-w-6xl w-full max-h-[90vh] overflow-y-auto modal-scrollbar pointer-events-auto animate-fade-in">
              <div className="bg-white dark:bg-gray-800 px-4 pt-5 pb-4 sm:p-6 sm:pb-4">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg leading-6 font-medium text-gray-900 dark:text-white flex items-center">
                    <EyeIcon className="h-5 w-5 text-blue-600 dark:text-blue-400 mr-2" />
                    Configuration Preview
                  </h3>
                  <button
                    onClick={() => setShowPreviewModal(false)}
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
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm text-gray-600 dark:text-gray-300">
                        <div>
                          <span className="font-medium">Name:</span> {previewData.backup.backup_name}
                        </div>
                        <div>
                          <span className="font-medium">Device:</span> {previewData.backup.device_name}
                        </div>
                        <div>
                          <span className="font-medium">Type:</span> {previewData.backup.backup_type}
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
                          onClick={() => setActiveTab('running')}
                          className={`py-2 px-1 border-b-2 font-medium text-sm ${ 
                            activeTab === 'running' 
                              ? 'border-blue-500 text-blue-600 dark:text-blue-400' 
                              : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:border-gray-300 dark:hover:border-gray-600'
                          }`}
                        >
                          Running Configuration ({previewData.preview.running_config_lines} lines)
                        </button>
                        {previewData.content.has_startup_config && (
                          <button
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

                    {/* Configuration Content */}
                    <div className="bg-gray-900 text-green-400 p-4 rounded-lg font-mono text-sm overflow-auto max-h-96">
                      <pre className="whitespace-pre-wrap">
                        {activeTab === 'running' 
                          ? previewData.content.running_config 
                          : previewData.content.startup_config
                        }
                      </pre>
                    </div>
                    
                    {/* Download Options */}
                    <div className="flex items-center justify-between pt-4 border-t border-gray-200 dark:border-gray-700">
                      <div className="text-sm text-gray-600 dark:text-gray-400">
                        💡 Tip: You can download individual configs or copy text directly from the preview above
                      </div>
                      <div className="flex space-x-3">
                        <button
                          onClick={() => {
                            const config = activeTab === 'running' 
                              ? previewData.content.running_config 
                              : previewData.content.startup_config;
                            const filename = `${previewData.backup.backup_name}_${activeTab}_config.txt`;
                            
                            const blob = new Blob([config], { type: 'text/plain' });
                            const url = window.URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = filename;
                            document.body.appendChild(a);
                            a.click();
                            window.URL.revokeObjectURL(url);
                            document.body.removeChild(a);
                            
                            toast.success(`Downloaded ${activeTab} configuration!`);
                          }}
                          className="btn btn-secondary btn-md"
                        >
                          <DownloadIcon className="h-4 w-4 mr-2" />
                          Download {activeTab === 'running' ? 'Running' : 'Startup'} Config
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-12">
                    <XCircleIcon className="h-12 w-12 text-red-400 mx-auto mb-4" />
                    <p className="text-gray-600 dark:text-gray-400">Failed to load configuration preview</p>
                  </div>
                )}
              </div>

              <div className="px-4 py-3 sm:px-6 sm:flex sm:flex-row-reverse">
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  className="btn btn-secondary btn-md w-full sm:w-auto sm:ml-3"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Restore Modal */}
      {showRestoreModal && selectedBackup && createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto overlay-scrollbar">
          {/* Backdrop */}
          <div 
            className="fixed inset-0 bg-black/50 backdrop-blur-sm transition-opacity"
            onClick={() => setShowRestoreModal(false)}
          ></div>
          
          {/* Modal Container */}
          <div className="fixed inset-0 flex items-center justify-center p-4 pointer-events-none">
            <div className="bg-white dark:bg-gray-800 rounded-lg text-left overflow-hidden shadow-xl transform transition-all max-w-lg w-full pointer-events-auto animate-fade-in">
              <div className="bg-white dark:bg-gray-800 px-4 pt-5 pb-4 sm:p-6 sm:pb-4">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg leading-6 font-medium text-gray-900 dark:text-white">Restore Configuration</h3>
                  <button
                    onClick={() => setShowRestoreModal(false)}
                    className="rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <XCircleIcon className="h-6 w-6" />
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-700 rounded-lg p-4">
                    <div className="flex items-start">
                      <AlertTriangleIcon className="h-5 w-5 text-yellow-600 dark:text-yellow-400 mr-2 mt-0.5" />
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
                    <div className="space-y-1 text-sm text-gray-600 dark:text-gray-300">
                      <p><strong>Name:</strong> {selectedBackup.backup_name}</p>
                      <p><strong>Device:</strong> {selectedBackup.device_name} ({selectedBackup.device_type})</p>
                      <p><strong>Created:</strong> {formatDate(selectedBackup.createdAt || selectedBackup.created_at)}</p>
                      <p><strong>Size:</strong> {formatFileSize(selectedBackup.file_size)}</p>
                    </div>
                  </div>

                  <form onSubmit={handleRestoreBackup} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                        Restore Type
                      </label>
                      <select
                        value={restoreForm.restore_type}
                        onChange={(e) => setRestoreForm({ ...restoreForm, restore_type: e.target.value })}
                        className="block w-full px-3 py-2 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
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
                      <p>💡 A checkpoint will automatically backup the current configuration before applying the restore.</p>
                    </div>
                  </form>
                </div>
              </div>

              <div className="px-4 py-3 sm:px-6 sm:flex sm:flex-row-reverse">
                <button
                  onClick={handleRestoreBackup}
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
                  onClick={() => setShowRestoreModal(false)}
                  className="btn btn-secondary btn-md w-full sm:w-auto mt-3 sm:mt-0 sm:ml-3"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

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