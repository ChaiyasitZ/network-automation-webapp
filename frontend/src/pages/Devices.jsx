import { useState, useEffect, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import toast from 'react-hot-toast';
import { 
  PlusIcon, 
  ServerIcon,
  FunnelIcon,
  SearchIcon,
  RefreshCwIcon
} from 'lucide-react';
import DeviceIcon from '../components/DeviceIcon';
import DeviceCardRow from '../components/devices/DeviceCardRow';
import DeviceFormModal from '../components/devices/DeviceFormModal';
import PageLoader from '../components/PageLoader';
import Pagination from '../components/Pagination';
import ConfirmationModal from '../components/ConfirmationModal';
import { PageHeader } from '../components/ui';
import { useResponsive } from '../hooks/useResponsive';
import { useConfirmation } from '../hooks/useConfirmation';
import { useDevicesQuery, useInvalidateNetworkQueries } from '../hooks/useApiQueries';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/languageContextValue';

function Devices() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { getFormStyles } = useResponsive();
  const { confirmationState, showConfirmation } = useConfirmation();
  const formStyles = getFormStyles();
  const { invalidateDevices, invalidateAuditLogs } = useInvalidateNetworkQueries();
  const { can } = useAuth();
  const { t } = useLanguage();
  const canWriteDevices = can('devices:write');
  const canUseSsh = can('devices:ssh');

  const devicesQuery = useDevicesQuery({ refetchInterval: 30_000 });
  const devices = useMemo(() => devicesQuery.data || [], [devicesQuery.data]);
  const loading = devicesQuery.isFetching;
  const initialLoad = devicesQuery.isLoading;

  const [showModal, setShowModal] = useState(false);
  const [editingDevice, setEditingDevice] = useState(null);
  const [testingDevice, setTestingDevice] = useState(null);
  const [connectingDevices, setConnectingDevices] = useState(new Set());
  
  // Filter states
  const [selectedFilter, setSelectedFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState(() => searchParams.get('search') || '');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10); // Optimized for 10-30 device fleets

  const urlSearch = searchParams.get('search') || '';
  useEffect(() => {
    if (urlSearch) {
      setSearchTerm(urlSearch);
    }
  }, [urlSearch]);

  useEffect(() => {
    if (devicesQuery.isError) {
      console.error('Error fetching devices:', devicesQuery.error);
      toast.error('Failed to fetch devices');
    }
  }, [devicesQuery.isError, devicesQuery.error]);
  
  const [formData, setFormData] = useState({
    name: '',
    type: 'switch',
    layer: 'layer-2',
    ip_address: '',
    ssh_port: 22,
    protocol: 'ssh',
    api_port: 443,
    username: '',
    password: '',
    enable_password: '',
    allow_legacy_ssh: false,
    description: '',
    location: '',
    model: '',
    status: 'active'
  });

  // Memoize filtered devices instead of using separate state
  const filteredDevices = useMemo(() => {
    let filtered = [...devices];

    // Filter by device type and layer
    if (selectedFilter !== 'all') {
      if (selectedFilter === 'layer-2') {
        filtered = filtered.filter(device => device.type === 'switch' && device.layer === 'layer-2');
      } else if (selectedFilter === 'layer-3') {
        filtered = filtered.filter(device => device.type === 'switch' && device.layer === 'layer-3');
      } else {
        filtered = filtered.filter(device => device.type === selectedFilter);
      }
    }

    // Filter by search term
    if (searchTerm.trim()) {
      const search = searchTerm.toLowerCase();
      filtered = filtered.filter(device => 
        device.name.toLowerCase().includes(search) ||
        device.ip_address.toLowerCase().includes(search) ||
        (device.location && device.location.toLowerCase().includes(search)) ||
        (device.model && device.model.toLowerCase().includes(search)) ||
        (device.description && device.description.toLowerCase().includes(search))
      );
    }

    return filtered;
  }, [devices, selectedFilter, searchTerm]);

  // Paginated devices
  const totalPages = Math.ceil(filteredDevices.length / itemsPerPage);
  const paginatedDevices = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return filteredDevices.slice(start, start + itemsPerPage);
  }, [filteredDevices, currentPage, itemsPerPage]);

  // Handle items per page change
  const handleItemsPerPageChange = useCallback((newSize) => {
    setItemsPerPage(newSize);
    setCurrentPage(1); // Reset to first page when changing page size
  }, []);

  // Reset to page 1 when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedFilter, searchTerm]);

  // Memoize filter counts
  const filterCounts = useMemo(() => ({
    all: devices.length,
    'layer-2': devices.filter(d => d.type === 'switch' && d.layer === 'layer-2').length,
    'layer-3': devices.filter(d => d.type === 'switch' && d.layer === 'layer-3').length,
    router: devices.filter(d => d.type === 'router').length,
    nexus: devices.filter(d => d.type === 'nexus').length
  }), [devices]);

  const fetchDevices = useCallback(() => {
    return devicesQuery.refetch();
  }, [devicesQuery]);

  const handleSshConnect = useCallback(async (device) => {
    const deviceId = device.id || device._id;
    setConnectingDevices(prev => new Set([...prev, deviceId]));
    const toastId = toast.loading(`Connecting SSH session to ${device.name}...`);
    
    try {
      const response = await axios.post(`/devices/${deviceId}/ssh/connect`);
      
      if (response.data.success) {
        toast.success(`SSH session connected to ${device.name}${response.data.session?.is_privileged ? ' (Privileged mode)' : ' (User mode)'}`, { id: toastId });
      } else {
        toast.error(`Failed to connect: ${response.data.message || 'Unknown error'}`, { id: toastId });
      }
      invalidateDevices();
      invalidateAuditLogs();
    } catch (error) {
      console.error('Error connecting SSH session:', error);
      const errorMessage = error.response?.data?.error || error.response?.data?.message || error.message || 'Connection failed';
      toast.error(`Failed to connect to ${device.name}: ${errorMessage}`, { id: toastId });
      invalidateDevices();
    } finally {
      setConnectingDevices(prev => {
        const newSet = new Set(prev);
        newSet.delete(deviceId);
        return newSet;
      });
    }
  }, [invalidateDevices, invalidateAuditLogs]);

  const handleSshDisconnect = useCallback(async (device) => {
    const deviceId = device.id || device._id;
    setConnectingDevices(prev => new Set([...prev, deviceId]));
    const toastId = toast.loading(`Disconnecting SSH session from ${device.name}...`);
    
    try {
      const response = await axios.post(`/devices/${deviceId}/ssh/disconnect`);
      
      if (response.data.success) {
        toast.success(`SSH session disconnected from ${device.name}`, { id: toastId });
        invalidateDevices();
        invalidateAuditLogs();
      }
    } catch (error) {
      console.error('Error disconnecting SSH session:', error);
      toast.error(`Failed to disconnect from ${device.name}: ${error.response?.data?.message || error.message}`, { id: toastId });
    } finally {
      setConnectingDevices(prev => {
        const newSet = new Set(prev);
        newSet.delete(deviceId);
        return newSet;
      });
    }
  }, [invalidateDevices, invalidateAuditLogs]);

  const getFilterIcon = (type) => {
    if (type === 'all') {
      return <FunnelIcon className="h-4 w-4" />;
    }
    if (type === 'layer-2') {
      return <DeviceIcon deviceType="switch" layer="layer-2" className="h-5 w-5" />;
    }
    if (type === 'layer-3') {
      return <DeviceIcon deviceType="switch" layer="layer-3" className="h-5 w-5" />;
    }
    return <DeviceIcon 
      deviceType={type} 
      layer="layer-2" 
      className="h-5 w-5" 
    />;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      // Clean form data - remove layer for non-switch types
      const cleanData = { ...formData };
      if (cleanData.type !== 'switch') {
        delete cleanData.layer;
      }
      
      if (editingDevice) {
        const deviceId = editingDevice.id || editingDevice._id;
        await axios.put(`/devices/${deviceId}`, cleanData);
        console.log('✅ Device updated successfully:', formData.name);
        toast.success(`Device "${formData.name}" updated successfully!`);
      } else {
        await axios.post('/devices', cleanData);
        console.log('✅ Device created successfully:', formData.name);
        toast.success(`Device "${formData.name}" created successfully!`);
      }
      
      setShowModal(false);
      setEditingDevice(null);
      resetForm();
      invalidateDevices();
      invalidateAuditLogs();
    } catch (error) {
      console.error('❌ Error saving device:', error.response?.data?.message || error.message);
      console.error('📋 Validation details:', error.response?.data?.details);
      console.error('📋 Validation message:', error.response?.data?.validationMessage);
      const errorMsg = error.response?.data?.validationMessage || error.response?.data?.message || error.message;
      toast.error('Error saving device: ' + errorMsg);
    }
  };

  const handleEdit = useCallback((device) => {
    setEditingDevice(device);
    setFormData({
      name: device.name,
      type: device.type,
      layer: device.type === 'switch' ? (device.layer || 'layer-2') : undefined,
      ip_address: device.ip_address,
      ssh_port: device.ssh_port ?? 22,
      protocol: device.protocol || 'ssh',
      api_port: device.api_port ?? 443,
      username: device.username,
      password: '', // Don't populate password for security
      enable_password: '', // Don't populate enable password for security
      allow_legacy_ssh: Boolean(device.allow_legacy_ssh),
      description: device.description || '',
      location: device.location || '',
      model: device.model || '',
      status: device.status
    });
    setShowModal(true);
  }, []);

  const handleDelete = useCallback(async (device) => {
    const confirmed = await showConfirmation({
      title: 'Delete Device',
      message: `Are you sure you want to delete "${device.name}"?`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger'
    });
    
    if (confirmed) {
      try {
        const deviceId = device.id || device._id;
        await axios.delete(`/devices/${deviceId}`);
        console.log('✅ Device deleted successfully:', device.name);
        toast.success(`Device "${device.name}" deleted successfully!`);
        invalidateDevices();
        invalidateAuditLogs();
      } catch (error) {
        console.error('❌ Error deleting device:', error.response?.data?.message || error.message);
        toast.error('Error deleting device: ' + (error.response?.data?.message || error.message));
      }
    }
  }, [showConfirmation, invalidateDevices, invalidateAuditLogs]);

  const handleTestConnection = useCallback(async (device) => {
    const deviceId = device.id || device._id;
    const protoLabel = (device.protocol || 'ssh').toUpperCase();
    setTestingDevice(deviceId);
    const toastId = toast.loading(`Testing ${protoLabel} connection to ${device.name}...`);
    
    try {
      const response = await axios.post(`/devices/${deviceId}/test`);
      
      // Add null/undefined checks for nested properties
      if (response.data && response.data.connectionTest) {
        const result = response.data.connectionTest;
        
        if (result.success) {
          console.log(`✅ ${protoLabel} Connection successful for`, device.name + ':', result.message);
          toast.success(`${protoLabel} connection to ${device.name} successful!`, { id: toastId });
        } else {
          console.warn(`⚠️ ${protoLabel} Connection failed for`, device.name + ':', result.message);
          toast.error(`${protoLabel} connection to ${device.name} failed: ${result.message}`, { id: toastId });
        }
      } else if (response.data && response.data.success !== undefined) {
        // Handle direct success response format
        if (response.data.success) {
          toast.success(`${protoLabel} connection to ${device.name} successful!`, { id: toastId });
        } else {
          toast.error(`${protoLabel} connection to ${device.name} failed: ${response.data.message || 'Unknown error'}`, { id: toastId });
        }
      } else {
        console.error('Invalid response format:', response.data);
        toast.error(`Connection test failed: Invalid response from server`, { id: toastId });
      }
    } catch (error) {
      console.error('❌ SSH Connection test failed for', device.name + ':', error.response?.data?.message || error.message);
      toast.error(`Connection test failed: ${error.response?.data?.message || error.message}`, { id: toastId });
    } finally {
      setTestingDevice(null);
    }
  }, []);

  const resetForm = () => {
    setFormData({
      name: '',
      type: 'switch',
      layer: 'layer-2',
      ip_address: '',
      ssh_port: 22,
      protocol: 'ssh',
      api_port: 443,
      username: '',
      password: '',
      enable_password: '',
      allow_legacy_ssh: false,
      description: '',
      location: '',
      model: '',
      status: 'active'
    });
  };

  if (initialLoad) {
    return <PageLoader message="Loading devices..." />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        title={t('devices.title')}
        subtitle={t('devices.subtitle')}
        icon={ServerIcon}
        iconColor="blue"
        actions={
          <>
            {canWriteDevices && (
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setEditingDevice(null);
                  setShowModal(true);
                }}
                className="btn btn-primary btn-md"
              >
                <PlusIcon className="h-4 w-4 mr-2" />
                {t('devices.addDevice')}
              </button>
            )}
            <button
              type="button"
              onClick={fetchDevices}
              disabled={loading}
              className="btn btn-secondary btn-md"
            >
              <RefreshCwIcon className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
              {t('common.refresh')}
            </button>
          </>
        }
      />

      {/* Search and Filters */}
      <div className="card">
        <div className="card-body">
          <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
            {/* Search */}
            <div className="relative flex-1 max-w-md">
              <SearchIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder={t('devices.searchPlaceholder')}
                className="input pl-10"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  if (searchParams.has('search')) {
                    setSearchParams({}, { replace: true });
                  }
                }}
              />
            </div>

            {/* Filter Buttons */}
            <div className="flex flex-wrap gap-2">
              {[
                { key: 'all', label: t('common.all'), count: filterCounts.all },
                { key: 'layer-2', label: 'L2 Switch', count: filterCounts['layer-2'] },
                { key: 'layer-3', label: 'L3 Switch', count: filterCounts['layer-3'] },
                { key: 'router', label: 'Routers', count: filterCounts.router },
                { key: 'nexus', label: 'Nexus', count: filterCounts.nexus }
              ].map(filter => (
                <button
                  key={filter.key}
                  onClick={() => setSelectedFilter(filter.key)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all duration-200 ${
                    selectedFilter === filter.key
                      ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 border-2 border-blue-200 dark:border-blue-700 shadow-sm'
                      : 'bg-gray-50 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 border-2 border-transparent'
                  }`}
                >
                  {getFilterIcon(filter.key)}
                  {filter.label}
                  <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                    selectedFilter === filter.key
                      ? 'bg-blue-200 dark:bg-blue-800 text-blue-800 dark:text-blue-200'
                      : 'bg-gray-200 dark:bg-gray-600 text-gray-600 dark:text-gray-300'
                  }`}>
                    {filter.count}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Active filters indicator */}
          {(selectedFilter !== 'all' || searchTerm) && (
            <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700">
              <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                <span className="font-medium">Active filters:</span>
                {selectedFilter !== 'all' && (
                  <span className="px-2.5 py-1 bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 rounded-lg text-xs font-medium flex items-center gap-1.5">
                    {getFilterIcon(selectedFilter)}
                    {selectedFilter === 'layer-2' ? 'Layer 2 Switch' : 
                     selectedFilter === 'layer-3' ? 'Layer 3 Switch' :
                     selectedFilter === 'router' ? 'Router' :
                     selectedFilter === 'nexus' ? 'Nexus' : selectedFilter}
                  </span>
                )}
                {searchTerm && (
                  <span className="px-2.5 py-1 bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 rounded-lg text-xs font-medium">
                    Search: "{searchTerm}"
                  </span>
                )}
                <button
                  onClick={() => {
                    setSelectedFilter('all');
                    setSearchTerm('');
                  }}
                  className="text-blue-600 hover:text-blue-800 text-xs font-medium hover:underline ml-2"
                >
                  Clear all
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Results Summary */}
      <div className="text-sm text-gray-600 dark:text-gray-400 font-medium">
        Showing <span className="text-gray-900 dark:text-white">{filteredDevices.length}</span> of <span className="text-gray-900 dark:text-white">{devices.length}</span> devices
        {selectedFilter !== 'all' && ` (${
          selectedFilter === 'layer-2' ? 'Layer 2 Switches' : 
          selectedFilter === 'layer-3' ? 'Layer 3 Switches' :
          selectedFilter === 'router' ? 'Routers' :
          selectedFilter === 'nexus' ? 'Nexus devices' : selectedFilter
        } only)`}
        {searchTerm && ` matching "${searchTerm}"`}
      </div>

      {/* Devices List */}
      {filteredDevices.length === 0 ? (
        <div className="card">
          <div className="card-body">
            {devices.length === 0 ? (
              <div className="empty-state">
                <ServerIcon className="empty-state-icon" />
                <h3 className="empty-state-title">No devices found</h3>
                <p className="empty-state-description">
                  {canWriteDevices
                    ? 'Get started by adding your first network device'
                    : 'Ask a workspace administrator to add network devices'}
                </p>
                {canWriteDevices && (
                  <button
                    onClick={() => {
                      resetForm();
                      setEditingDevice(null);
                      setShowModal(true);
                    }}
                    className="btn btn-primary btn-md mt-4"
                  >
                    <PlusIcon className="h-4 w-4 mr-2" />
                    Add First Device
                  </button>
                )}
              </div>
            ) : (
              <div className="empty-state">
                <FunnelIcon className="empty-state-icon" />
                <h3 className="empty-state-title">No devices match your filters</h3>
                <p className="empty-state-description">
                  Try adjusting your search term or filter selection
                </p>
                <button
                  onClick={() => {
                    setSelectedFilter('all');
                    setSearchTerm('');
                    if (searchParams.has('search')) {
                      setSearchParams({}, { replace: true });
                    }
                  }}
                  className="btn btn-secondary btn-md mt-4"
                >
                  Clear Filters
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          {paginatedDevices.map((device, idx) => {
            const deviceId = device.id || device._id;
            return (
              <div key={deviceId} className="stagger-item" style={{ '--stagger-index': idx }}>
                <DeviceCardRow
                  device={device}
                  isTesting={testingDevice === deviceId}
                  isConnecting={connectingDevices.has(deviceId)}
                  canUseSsh={canUseSsh}
                  canWriteDevices={canWriteDevices}
                  onTestConnection={handleTestConnection}
                  onSshConnect={handleSshConnect}
                  onSshDisconnect={handleSshDisconnect}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {filteredDevices.length > 0 && (
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={filteredDevices.length}
          itemsPerPage={itemsPerPage}
          onPageChange={setCurrentPage}
          onItemsPerPageChange={handleItemsPerPageChange}
          showPageSizeSelector={true}
        />
      )}

      {/* Add / Edit Device Modal */}
      <DeviceFormModal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        onSubmit={handleSubmit}
        editingDevice={editingDevice}
        formData={formData}
        setFormData={setFormData}
        formStyles={formStyles}
      />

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

export default Devices; 