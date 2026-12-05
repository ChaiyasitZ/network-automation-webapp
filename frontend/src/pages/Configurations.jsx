import { useState, useCallback, useMemo, useRef } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  BrainCircuitIcon,
  SendIcon,
  CheckCircleIcon,
  ServerIcon,
  RefreshCwIcon,
  XCircleIcon,
  GitCompare
} from 'lucide-react';
import ConfirmationModal from '../components/ConfirmationModal';
import ConfigProgressModal from '../components/ConfigProgressModal';
import DeviceMultiSelector from '../components/configurations/DeviceMultiSelector';
import DryRunDiffPanel from '../components/configurations/DryRunDiffPanel';
import VirtualizedCodeViewer from '../components/VirtualizedCodeViewer';
import { PageHeader } from '../components/ui';
import { useConfirmation } from '../hooks/useConfirmation';
import { useResponsive } from '../hooks/useResponsive';
import { useDevicesQuery, useInvalidateNetworkQueries } from '../hooks/useApiQueries';
import { useAuth } from '../context/AuthContext';
import { canDeployConfiguration } from '../utils/rbac';
import { validateConfigPrompt, getValidationErrorMessage } from '../utils/promptValidator';

function Configurations() {
  const { getFormStyles } = useResponsive();
  const formStyles = getFormStyles();
  const { invalidateConfigurations, invalidateBackups, invalidateAuditLogs } = useInvalidateNetworkQueries();
  const { role, policy, can } = useAuth();
  const canGenerate = can('configs:generate');
  const canEditConfig = can('configs:edit');
  const canDryRun = can('configs:dry_run');
  const canDeployAll = can('configs:deploy');

  const devicesQuery = useDevicesQuery({ status: 'active' });
  const devices = useMemo(() => devicesQuery.data || [], [devicesQuery.data]);
  const devicesLoading = devicesQuery.isFetching;

  const [selectedDevices, setSelectedDevices] = useState([]);
  const [multiDeviceResults, setMultiDeviceResults] = useState([]);
  const [activeResultTab, setActiveResultTab] = useState(0);
  const [prompt, setPrompt] = useState('');
  const [promptLanguage, setPromptLanguage] = useState('en');
  const [isTranslating, setIsTranslating] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isApplyingAll, setIsApplyingAll] = useState(false);
  const [generatedConfig, setGeneratedConfig] = useState(null);
  const [validation, setValidation] = useState(null);
  const [dryRunResult, setDryRunResult] = useState(null);
  const [isRunningDryRun, setIsRunningDryRun] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editedConfig, setEditedConfig] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [isEdited, setIsEdited] = useState(false);
  const [isRequestingApproval, setIsRequestingApproval] = useState(false);
  const [showConfigProgressModal, setShowConfigProgressModal] = useState(false);
  const [generationError, setGenerationError] = useState(null);

  const generateAbortRef = useRef(null);
  const { confirmationState, showConfirmation } = useConfirmation();

  const displayConfig = generatedConfig?.generated_config;
  const handleDismissDryRun = useCallback(() => setDryRunResult(null), []);
  const canDeployCurrent = generatedConfig
    ? canDeployConfiguration(role, generatedConfig, policy)
    : false;
  const needsApprovalToDeploy =
    Boolean(policy?.requireChangeApproval) &&
    role === 'operator' &&
    generatedConfig?.status === 'generated' &&
    generatedConfig?.approval_status !== 'approved';

  // Translation dictionary for network configuration terms
  const translationDict = useMemo(() => ({
    en: {
      'configure': 'ตั้งค่า',
      'set up': 'กำหนด',
      'set': 'กำหนด',
      'create': 'สร้าง',
      'enable': 'เปิดใช้งาน',
      'disable': 'ปิดใช้งาน',
      'add': 'เพิ่ม',
      'remove': 'ลบ',
      'delete': 'ลบ',
      'interface': 'interface',
      'with': 'ด้วย',
      'and': 'และ',
      'on': 'บน',
      'for': 'สำหรับ',
      'to': 'ไป',
      'via': 'ผ่าน',
      'using': 'ใช้',
      'named': 'ชื่อ',
      'as': 'เป็น',
      'description': 'description',
      'routing': 'routing',
      'static route': 'static route',
      'static routes': 'static routes',
      'trunk port': 'trunk port',
      'access port': 'access port',
      'port-channel': 'port-channel',
      'members': 'สมาชิก',
      'allowing': 'อนุญาต',
      'maximum': 'จำกัด',
      'default gateway': 'default gateway',
      'next-hop': 'next-hop',
      'area': 'area',
      'network': 'network',
      'neighbor': 'neighbor',
      'remote-as': 'remote-as',
      'mapped': 'แมป',
      'destination': 'destination',
      'priority': 'priority',
      'virtual': 'virtual',
      'group': 'group',
      'domain': 'domain',
      'peer-keepalive': 'peer-keepalive',
      'active mode': 'active mode',
    },
    th: {
      'ตั้งค่า': 'configure',
      'กำหนด': 'set',
      'สร้าง': 'create',
      'เปิดใช้งาน': 'enable',
      'ปิดใช้งาน': 'disable',
      'เพิ่ม': 'add',
      'ลบ': 'remove',
      'ด้วย': 'with',
      'และ': 'and',
      'บน': 'on',
      'สำหรับ': 'for',
      'ไป': 'to',
      'ผ่าน': 'via',
      'ใช้': 'using',
      'ชื่อ': 'named',
      'เป็น': 'as',
      'สมาชิก': 'members',
      'อนุญาต': 'allowing',
      'จำกัด': 'maximum',
      'แมป': 'mapped',
      'พร้อม': 'with',
      'กับ': 'with',
    }
  }), []);

  // Translate prompt between English and Thai (client-side)
  const handleTranslatePrompt = () => {
    if (!prompt.trim() || isTranslating) return;

    setIsTranslating(true);
    const targetLang = promptLanguage === 'en' ? 'th' : 'en';
    const langNames = { en: 'English', th: 'ไทย' };

    try {
      let translatedText = prompt;
      const dict = translationDict[promptLanguage];
      const sortedKeys = Object.keys(dict).sort((a, b) => b.length - a.length);

      for (const key of sortedKeys) {
        if (promptLanguage === 'th') {
          translatedText = translatedText.split(key).join(dict[key]);
        } else {
          const regex = new RegExp(`\\b${key}\\b`, 'gi');
          translatedText = translatedText.replace(regex, dict[key]);
        }
      }

      setPrompt(translatedText);
      setPromptLanguage(targetLang);
      toast.success(`Translated to ${langNames[targetLang]}`);
    } catch (error) {
      console.error('Translation error:', error);
      toast.error('Translation failed');
    } finally {
      setIsTranslating(false);
    }
  };

  const handleGenerateConfiguration = async (e) => {
    e.preventDefault();

    const isMultiDevice = selectedDevices.length > 1;
    if (selectedDevices.length === 0 || !prompt) return;

    const promptValidation = validateConfigPrompt(prompt);
    if (!promptValidation.isValid) {
      const errorMessage = getValidationErrorMessage(promptValidation);
      setGenerationError(errorMessage);
      toast.error('Please enter a valid network configuration prompt', { duration: 5000 });

      if (promptValidation.suggestions.length > 0) {
        setTimeout(() => {
          toast(`💡 Try: "${promptValidation.suggestions[0]}"`, {
            duration: 6000,
            icon: '📝'
          });
        }, 500);
      }
      return;
    }

    const controller = new AbortController();
    generateAbortRef.current = controller;

    setIsGenerating(true);
    setGenerationError(null);
    setShowConfigProgressModal(true);
    setMultiDeviceResults([]);
    setDryRunResult(null);
    setIsEdited(false);

    try {
      if (isMultiDevice) {
        const validDeviceIds = selectedDevices.filter(Boolean);
        if (validDeviceIds.length === 0) {
          throw new Error('No valid devices selected.');
        }

        const response = await axios.post('/configurations/generate-multi', {
          device_ids: validDeviceIds,
          prompt
        }, { signal: controller.signal });

        if (response.data.success && response.data.results) {
          setMultiDeviceResults(response.data.results);
          setActiveResultTab(0);

          const firstSuccess = response.data.results.find(r => r.success && r.configuration);
          if (firstSuccess) {
            setGeneratedConfig(firstSuccess.configuration);
            setValidation(firstSuccess.configuration.validation);
            setEditedConfig(firstSuccess.configuration.generated_config);
          }
          setIsEditing(false);
          invalidateConfigurations();
          invalidateAuditLogs();
          toast.success(`Generated configurations for ${response.data.succeeded}/${response.data.total} devices`);
        } else {
          throw new Error(response.data.message || 'Multi-device generation failed');
        }
        return;
      }

      const response = await axios.post('/configurations/generate', {
        device_id: selectedDevices[0],
        prompt
      }, { signal: controller.signal });

      if (response.data.configuration) {
        setGeneratedConfig(response.data.configuration);
        setValidation(response.data.configuration.validation);
        setEditedConfig(response.data.configuration.generated_config);
        setIsEditing(false);
        invalidateConfigurations();
        invalidateAuditLogs();
        toast.success('Configuration generated successfully!');
      } else {
        throw new Error(response.data.error || 'No configuration generated');
      }
    } catch (error) {
      if (axios.isCancel(error) || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED') {
        toast('Configuration generation cancelled');
        return;
      }

      console.error('❌ Error generating configuration:', error);
      let errorMessage = '';
      let showSuggestions = false;

      if (error.response?.status === 503) {
        errorMessage = error.response?.data?.error || 'Gemini AI Service Unavailable - Check GEMINI_API_KEY in backend/.env';
        showSuggestions = true;
      } else if (error.response?.status === 400) {
        const errorData = error.response.data;
        if (errorData.details) {
          errorMessage = `Validation Error: ${errorData.details.map(d => d.message).join(', ')}`;
        } else if (errorData.error?.includes('UUID') || errorData.error?.includes('ObjectId')) {
          errorMessage = 'Invalid device selection. Please refresh the page and try again.';
        } else if (errorData.message?.includes('AI generation failed')) {
          errorMessage = errorData.error || 'AI could not generate a valid configuration. Try being more specific.';
          showSuggestions = true;
        } else {
          errorMessage = errorData.message || 'Configuration generation failed';
        }
      } else if (error.response?.status === 404) {
        errorMessage = 'Selected device not found. Please refresh and try again.';
      } else {
        errorMessage = error.response?.data?.message || error.message || 'Network error occurred';
      }

      setGenerationError(errorMessage);

      if (showSuggestions && error.response?.data?.suggestions) {
        const suggestions = error.response.data.suggestions.join('\n• ');
        toast.error(`${errorMessage}\n\nSuggestions:\n• ${suggestions}`, { duration: 8000 });
      } else {
        toast.error(errorMessage);
      }
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
      }
      setIsGenerating(false);
    }
  };

  const handleCancelGeneration = () => {
    if (generateAbortRef.current) {
      generateAbortRef.current.abort();
      generateAbortRef.current = null;
    }
    setIsGenerating(false);
    setShowConfigProgressModal(false);
  };

  const handleSaveEditedConfig = async () => {
    if (!generatedConfig) return;
    if (!editedConfig.trim()) {
      toast.error('Configuration cannot be empty');
      return;
    }

    const configId = generatedConfig.id || generatedConfig._id;
    if (!configId) {
      setGeneratedConfig({ ...generatedConfig, generated_config: editedConfig });
      setDryRunResult(null);
      setIsEdited(true);
      setIsEditing(false);
      return;
    }

    setIsSavingEdit(true);
    try {
      const response = await axios.put(`/configurations/${configId}`, {
        generated_config: editedConfig
      });
      const savedText = response.data?.configuration?.generated_config ?? editedConfig;

      setGeneratedConfig((prev) => (prev ? {
        ...prev,
        generated_config: savedText,
        deployment_config: savedText
      } : prev));

      setMultiDeviceResults((prev) => prev.map((r) => {
        const rConfigId = r.configuration?.id || r.configuration?._id;
        if (r.success && rConfigId && String(rConfigId) === String(configId)) {
          return {
            ...r,
            configuration: {
              ...r.configuration,
              generated_config: savedText,
              deployment_config: savedText
            }
          };
        }
        return r;
      }));

      setEditedConfig(savedText);
      setDryRunResult(null);
      setIsEdited(true);
      setIsEditing(false);
      invalidateConfigurations();
      invalidateAuditLogs();

      if (response.data?.safety && !response.data.safety.allowed) {
        toast.error('Edits saved, but safety policy flagged dangerous commands. Run Dry-Run before deploying.', { duration: 6000 });
      } else {
        toast.success('Configuration edits saved');
      }
    } catch (error) {
      console.error('Error saving configuration edits:', error);
      toast.error(error.response?.data?.message || 'Failed to save configuration edits');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleDryRunConfiguration = async () => {
    if (!generatedConfig) return;

    const configId = generatedConfig.id || generatedConfig._id;
    if (!configId) {
      toast.error('Configuration ID is missing - please regenerate the configuration');
      return;
    }

    const currentConfigText = isEditing ? editedConfig : generatedConfig.generated_config;
    setIsRunningDryRun(true);
    const toastId = toast.loading('Running Dry-Run check & computing config diff...');

    try {
      const response = await axios.post(`/configurations/${configId}/dry-run`, {
        override_config: currentConfigText
      });

      setDryRunResult(response.data);

      if (!response.data?.safety?.allowed) {
        toast.error('Dry-Run completed: Safety policy blocked dangerous commands!', { id: toastId, duration: 6000 });
      } else if (response.data?.interfaces?.blocked) {
        toast.error('Dry-Run completed: Interface mismatch detected on target device.', { id: toastId, duration: 6000 });
      } else {
        const { additions = 0, removals = 0 } = response.data?.diff?.summary || {};
        toast.success(`Dry-Run passed (+${additions} additions, -${removals} removals)`, { id: toastId, duration: 5000 });
      }
    } catch (error) {
      console.error('Error running dry-run:', error);
      const errMsg = error.response?.data?.message || error.response?.data?.error || error.message || 'Dry-Run check failed';
      toast.error(`Dry-Run failed: ${errMsg}`, { id: toastId, duration: 6000 });
    } finally {
      setIsRunningDryRun(false);
    }
  };

  const handleRequestApproval = async () => {
    if (!generatedConfig) return;
    const configId = generatedConfig.id || generatedConfig._id;
    if (!configId) return;

    setIsRequestingApproval(true);
    try {
      const response = await axios.post(`/configurations/${configId}/request-approval`);
      if (response.data?.success) {
        setGeneratedConfig((prev) =>
          prev ? { ...prev, approval_status: 'pending' } : prev
        );
        invalidateConfigurations();
        invalidateAuditLogs();
        toast.success('Submitted for Approver/Admin review!');
      }
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to request approval');
    } finally {
      setIsRequestingApproval(false);
    }
  };

  const handleApplyConfiguration = async () => {
    if (!generatedConfig) return;

    const configId = generatedConfig.id || generatedConfig._id;
    const currentConfigText = isEditing ? editedConfig : generatedConfig.generated_config;

    // Verify generated interface names against live device interfaces
    if (configId) {
      let verifyResult = null;
      const verifyToastId = toast.loading('Checking interface names against the device...');
      try {
        const verifyResponse = await axios.post(`/configurations/${configId}/verify-interfaces`, {
          override_config: currentConfigText
        });
        verifyResult = verifyResponse.data;
      } catch (verifyError) {
        console.warn('Interface verification failed, proceeding without it:', verifyError.message);
      } finally {
        toast.dismiss(verifyToastId);
      }

      if (verifyResult?.blocked) {
        const mismatchLines = verifyResult.mismatches.map(m => (
          m.suggestion
            ? `• ${m.configInterface} — not found. Did you mean ${m.suggestion}?`
            : `• ${m.configInterface} — ${m.reason}`
        )).join('\n');
        const deviceInterfaceList = (verifyResult.deviceInterfaces || []).join(', ') || 'none detected';

        const proceedAnyway = await showConfirmation({
          title: 'Interface Mismatch Detected',
          message: `This configuration references interface(s) that don't exist on the device:\n\n${mismatchLines}\n\nInterfaces actually on this device:\n${deviceInterfaceList}\n\nDeploying anyway may fail or silently do nothing for these lines.`,
          confirmText: 'Deploy Anyway',
          cancelText: 'Cancel',
          type: 'danger'
        });

        if (!proceedAnyway) return;
      }
    }

    const confirmed = await showConfirmation({
      title: 'Deploy Configuration via SSH',
      message: 'Are you sure you want to apply this configuration to the device using SSH?\n\nA Pre-Change Auto-Backup snapshot will be captured automatically before deploying.\n\nThis action will modify the device configuration.',
      confirmText: 'Deploy',
      cancelText: 'Cancel',
      type: 'warning'
    });

    if (!confirmed) return;

    setIsApplying(true);
    const toastId = toast.loading('Deploying via SSH...');

    try {
      if (!configId) {
        throw new Error('Configuration ID is missing - please regenerate the configuration');
      }

      const response = await axios.post('/configurations/apply', {
        configuration_id: String(configId),
        override_config: currentConfigText
      });

      const deploymentTime = response.data?.deployment_time || response.data?.deployment_time_ms || null;
      const deploymentTimeSeconds = response.data?.deployment_time_seconds ||
        (response.data?.deployment_time_ms ? (response.data.deployment_time_ms / 1000).toFixed(2) : null);

      setGeneratedConfig({
        ...generatedConfig,
        generated_config: currentConfigText,
        deployment_config: currentConfigText,
        status: 'deployed',
        deployment_time: deploymentTime
      });
      setIsEditing(false);

      setMultiDeviceResults(prev => prev.map(r => {
        const rConfigId = r.configuration?.id || r.configuration?._id;
        if (r.success && rConfigId && String(rConfigId) === String(configId)) {
          return {
            ...r,
            configuration: {
              ...r.configuration,
              generated_config: currentConfigText,
              deployment_config: currentConfigText,
              status: 'deployed',
              deployment_time: deploymentTime
            }
          };
        }
        return r;
      }));

      const preBackup = response.data?.pre_change_backup;
      const backupSuffix = preBackup
        ? ` (Pre-Change Backup saved: ${preBackup.backup_name})`
        : '';

      const successMessage = deploymentTimeSeconds
        ? `Configuration deployed successfully in ${deploymentTimeSeconds}s!${backupSuffix}`
        : `Configuration deployed successfully!${backupSuffix}`;

      invalidateConfigurations();
      invalidateBackups();
      invalidateAuditLogs();

      toast.success(successMessage, { id: toastId, duration: 5000 });
    } catch (error) {
      console.error('Error applying configuration:', error);
      const responseData = error.response?.data;
      const userFriendlyMsg = responseData?.message || 'Deployment failed';
      const actualError = responseData?.error || error.message;

      let errorMsg = userFriendlyMsg;
      if (actualError && actualError !== userFriendlyMsg) {
        errorMsg += `\n\nDetails: ${actualError}`;
      }

      toast.error(errorMsg, { id: toastId, duration: 10000 });
    } finally {
      setIsApplying(false);
    }
  };

  const handleApplyAllConfigurations = async () => {
    const deployable = multiDeviceResults
      .map((result, index) => ({ ...result, index }))
      .filter(r => r.success && r.configuration && r.configuration.status === 'generated');

    if (deployable.length === 0) return;

    const verifyToastId = toast.loading(`Checking interface names on ${deployable.length} device(s)...`);
    const verifyResults = await Promise.allSettled(deployable.map(async (item) => {
      const configId = item.configuration.id || item.configuration._id;
      const res = await axios.post(`/configurations/${configId}/verify-interfaces`);
      return { device_name: item.device_name, ...res.data };
    }));
    toast.dismiss(verifyToastId);

    const mismatchedDevices = verifyResults
      .filter(r => r.status === 'fulfilled' && r.value?.blocked)
      .map(r => r.value);

    let message = `Deploy configurations to all ${deployable.length} devices at the same time?\n\n${deployable.map(r => `• ${r.device_name}`).join('\n')}\n\nThis will modify all of these devices' configurations simultaneously.`;
    let dialogType = 'warning';

    if (mismatchedDevices.length > 0) {
      const mismatchText = mismatchedDevices.map(m => {
        const lines = (m.mismatches || []).map(x => x.suggestion
          ? `${x.configInterface} — did you mean ${x.suggestion}?`
          : `${x.configInterface} — ${x.reason}`
        ).join('; ');
        return `• ${m.device_name}: ${lines}`;
      }).join('\n');

      message = `⚠️ ${mismatchedDevices.length} of ${deployable.length} device(s) reference interface names that don't exist on the real device:\n\n${mismatchText}\n\nDeploying anyway may fail or silently do nothing for these lines.\n\nDeploy all ${deployable.length} devices anyway?`;
      dialogType = 'danger';
    }

    const confirmed = await showConfirmation({
      title: `Deploy Configuration to ${deployable.length} Devices`,
      message,
      confirmText: `Deploy All (${deployable.length})`,
      cancelText: 'Cancel',
      type: dialogType
    });

    if (!confirmed) return;

    setIsApplyingAll(true);
    const toastId = toast.loading(`Deploying to ${deployable.length} devices at the same time...`);

    const deployResults = await Promise.allSettled(deployable.map(async (item) => {
      const configId = item.configuration.id || item.configuration._id;
      const response = await axios.post('/configurations/apply', {
        configuration_id: String(configId)
      });
      return response.data;
    }));

    let succeeded = 0;
    let failed = 0;
    const failedNames = [];

    setMultiDeviceResults(prev => {
      const next = [...prev];
      deployResults.forEach((result, i) => {
        const item = deployable[i];
        if (result.status === 'fulfilled') {
          succeeded++;
          const data = result.value;
          const deploymentTime = data?.deployment_time || data?.deployment_time_ms || null;
          next[item.index] = {
            ...next[item.index],
            configuration: {
              ...next[item.index].configuration,
              status: 'deployed',
              deployment_time: deploymentTime
            }
          };
        } else {
          failed++;
          failedNames.push(item.device_name);
          const errData = result.reason?.response?.data;
          next[item.index] = {
            ...next[item.index],
            deployError: errData?.message || result.reason?.message || 'Deployment failed'
          };
        }
      });
      return next;
    });

    const activeItem = deployable.find(d => d.index === activeResultTab);
    if (activeItem) {
      const activeIdx = deployable.indexOf(activeItem);
      if (deployResults[activeIdx]?.status === 'fulfilled') {
        setGeneratedConfig(prev => (prev ? { ...prev, status: 'deployed' } : prev));
      }
    }

    setIsApplyingAll(false);
    if (succeeded > 0) {
      invalidateConfigurations();
      invalidateBackups();
      invalidateAuditLogs();
    }

    if (failed === 0) {
      toast.success(`Deployed successfully to all ${succeeded} device(s)!`, { id: toastId, duration: 5000 });
    } else if (succeeded === 0) {
      toast.error(`Deployment failed for all ${failed} device(s).`, { id: toastId, duration: 8000 });
    } else {
      toast.error(`Deployed to ${succeeded}/${deployable.length} devices. Failed: ${failedNames.join(', ')}`, { id: toastId, duration: 10000 });
    }
  };

  const resetForm = () => {
    setSelectedDevices([]);
    setMultiDeviceResults([]);
    setActiveResultTab(0);
    setPrompt('');
    setGeneratedConfig(null);
    setValidation(null);
    setDryRunResult(null);
    setIsEdited(false);
    setIsEditing(false);
    setEditedConfig('');
  };

  const getValidationColor = useCallback((isValid) => {
    return isValid ? 'text-green-600' : 'text-red-600';
  }, []);

  const getValidationIcon = useCallback((isValid) => {
    return isValid ?
      <CheckCircleIcon className="h-5 w-5 text-green-600" /> :
      <CheckCircleIcon className="h-5 w-5 text-red-600" />;
  }, []);

  const examplePrompts = useMemo(() => [
    'Configure OSPF routing for area 0 on GigabitEthernet0/0',
    'Set up static routes to 10.0.0.0/24 via 192.168.1.1',
    'Configure EIGRP AS 100 on network 192.168.0.0/16',
    'Configure trunk port on interface GigabitEthernet1/0/1 allowing VLANs 10,20,30',
    'Create VLAN 100 named PRODUCTION and VLAN 200 named GUEST',
    'Set up port-security on interface FastEthernet0/1 with maximum 2 MAC addresses',
    'Configure inter-VLAN routing for VLANs 10, 20, 30',
    'Set up SVI for VLAN 10 with IP 192.168.10.1/24',
    'Enable IP routing and configure default gateway 192.168.1.254',
  ], []);

  return (
    <div className="space-y-4">
      {/* Header */}
      <PageHeader
        title="Gemini Configuration Generator"
        subtitle="Generate Cisco CLI configurations using Google Gemini AI and deploy over SSH"
        icon={BrainCircuitIcon}
        iconColor="purple"
        actions={
          <button
            type="button"
            onClick={() => devicesQuery.refetch()}
            disabled={devicesLoading}
            className="btn btn-secondary btn-md"
          >
            <RefreshCwIcon className={`h-4 w-4 mr-2 ${devicesLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Generation Form */}
        <div className="card">
          <div className="card-header">
            <h2 className="text-base font-semibold text-gray-900 dark:text-white">
              Generate CLI Configuration
            </h2>
          </div>

          <div className="card-body">
            <form
              onSubmit={handleGenerateConfiguration}
              className={formStyles.formGap}
            >
              <DeviceMultiSelector
                devices={devices}
                selectedDevices={selectedDevices}
                onChange={setSelectedDevices}
                labelSize={formStyles.labelSize}
              />

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                    Configuration Prompt
                  </label>
                  <button
                    type="button"
                    onClick={handleTranslatePrompt}
                    disabled={!prompt.trim() || isTranslating}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-200 ${
                      !prompt.trim() || isTranslating
                        ? 'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed'
                        : 'bg-gradient-to-r from-blue-500 to-purple-500 text-white hover:from-blue-600 hover:to-purple-600 shadow-sm hover:shadow'
                    }`}
                    title={promptLanguage === 'en' ? 'Translate to Thai' : 'Translate to English'}
                  >
                    {isTranslating ? (
                      <>
                        <div className="animate-spin h-3 w-3 border-2 border-white border-t-transparent rounded-full"></div>
                        Translating...
                      </>
                    ) : (
                      <>
                        <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129" />
                        </svg>
                        {promptLanguage === 'en' ? '🇺🇸 → 🇹🇭' : '🇹🇭 → 🇺🇸'}
                      </>
                    )}
                  </button>
                </div>
                <div className="relative">
                  <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder={promptLanguage === 'th'
                      ? "ใส่คำสั่งเครือข่าย เช่น 'ตั้งค่า interface fe0/1 ด้วย IP 192.168.1.1/24'"
                      : "Enter Cisco commands. Example: 'interface fe0/1 ip 192.168.1.1/24'"
                    }
                    className="input pr-12"
                    rows="3"
                    required
                    minLength="10"
                  />
                  {prompt && (
                    <span className="absolute bottom-2 right-2 text-xs text-gray-400">
                      {promptLanguage === 'en' ? '🇺🇸' : '🇹🇭'}
                    </span>
                  )}
                </div>
              </div>

              {!canGenerate && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
                  Your current role (<strong>{role}</strong>) has read-only access. Ask an administrator for Operator or higher permissions to generate configurations.
                </div>
              )}

              <button
                type="submit"
                disabled={!canGenerate || isGenerating || selectedDevices.length === 0 || !prompt || prompt.length < 10}
                className="btn btn-primary btn-md w-full"
              >
                {isGenerating ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    {selectedDevices.length > 1 ? `Generating for ${selectedDevices.length} devices...` : 'Generating...'}
                  </>
                ) : (
                  <>
                    <SendIcon className="h-4 w-4 mr-2" />
                    {selectedDevices.length > 1
                      ? `Generate for ${selectedDevices.length} Devices`
                      : 'Generate Configuration'}
                  </>
                )}
              </button>
            </form>

            {/* Example Prompts */}
            <div className="mt-4">
              <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Example Prompts:</h3>
              <div className="space-y-1 max-h-32 overflow-y-auto custom-scrollbar pr-2">
                {examplePrompts.map((example, index) => (
                  <button
                    key={index}
                    onClick={() => setPrompt(example)}
                    className="text-left text-xs block w-full px-2 py-1.5 rounded-lg transition-colors text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-900/30"
                  >
                    • {example}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Configuration Preview */}
        <div className="card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-medium text-gray-900 dark:text-white">Configuration Preview</h2>
            {generatedConfig && generatedConfig.status === 'generated' && (
              <div className="flex items-center space-x-2">
                {canDryRun && (
                  <button
                    onClick={handleDryRunConfiguration}
                    disabled={isRunningDryRun || isApplying}
                    className="btn btn-secondary btn-sm"
                    title="Check safety policy, interfaces, and config diff before deploying"
                  >
                    {isRunningDryRun ? (
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-current mr-2"></div>
                    ) : (
                      <GitCompare className="h-4 w-4 mr-2" />
                    )}
                    {isRunningDryRun ? 'Checking...' : 'Dry-Run / Diff'}
                  </button>
                )}
                {canDeployCurrent ? (
                  <button
                    onClick={handleApplyConfiguration}
                    disabled={isApplying || isRunningDryRun}
                    className="btn btn-primary btn-sm"
                  >
                    {isApplying ? (
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    ) : (
                      <CheckCircleIcon className="h-4 w-4 mr-2" />
                    )}
                    {isApplying ? 'Deploying...' : 'Deploy'}
                  </button>
                ) : needsApprovalToDeploy ? (
                  <button
                    type="button"
                    onClick={handleRequestApproval}
                    disabled={isRequestingApproval || generatedConfig.approval_status === 'pending'}
                    className="btn btn-warning btn-sm"
                  >
                    {generatedConfig.approval_status === 'pending'
                      ? 'Pending Approval'
                      : isRequestingApproval
                        ? 'Submitting...'
                        : 'Request Approval'}
                  </button>
                ) : null}
              </div>
            )}
          </div>

          {!generatedConfig && multiDeviceResults.length === 0 && (
            <div className="text-center py-8">
              <BrainCircuitIcon className="h-12 w-12 text-gray-400 mx-auto mb-3" />
              <p className="text-gray-500 dark:text-gray-400">No configuration generated yet</p>
              <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                Select a device and enter a prompt to get started
              </p>
            </div>
          )}

          {/* Multi-Device Results Tabs */}
          {multiDeviceResults.length > 1 && (
            <div className="mb-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2">
                  <ServerIcon className="h-4 w-4 text-gray-500" />
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {multiDeviceResults.filter(r => r.success).length}/{multiDeviceResults.length} devices generated
                  </span>
                </div>
                {canDeployAll && multiDeviceResults.filter(r => r.success && r.configuration?.status === 'generated').length > 1 && (
                  <button
                    onClick={handleApplyAllConfigurations}
                    disabled={isApplyingAll || isApplying}
                    className="btn btn-primary btn-sm"
                    title="Deploy all successfully generated devices at the same time"
                  >
                    {isApplyingAll ? (
                      <div className="animate-spin rounded-full h-3.5 w-3.5 border-b-2 border-white mr-1.5"></div>
                    ) : (
                      <CheckCircleIcon className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    {isApplyingAll
                      ? 'Deploying All...'
                      : `Deploy All (${multiDeviceResults.filter(r => r.success && r.configuration?.status === 'generated').length})`}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {multiDeviceResults.map((result, index) => (
                  <button
                    key={result.device_id}
                    onClick={() => {
                      setActiveResultTab(index);
                      setDryRunResult(null);
                      setIsEdited(false);
                      if (result.success && result.configuration) {
                        setGeneratedConfig(result.configuration);
                        setValidation(result.configuration.validation);
                        setEditedConfig(result.configuration.generated_config);
                        setIsEditing(false);
                      } else {
                        setGeneratedConfig(null);
                        setValidation(null);
                      }
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all ${
                      activeResultTab === index
                        ? 'bg-blue-600 text-white shadow-sm'
                        : !result.success
                          ? 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400 hover:bg-red-200'
                          : result.deployError
                            ? 'bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-400 hover:bg-orange-200'
                            : result.configuration?.status === 'deployed'
                              ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 hover:bg-green-200'
                              : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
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
                <div className="mt-2 p-3 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                  <p className="text-sm text-red-700 dark:text-red-400">
                    <XCircleIcon className="h-4 w-4 inline mr-1" />
                    Failed: {multiDeviceResults[activeResultTab].error || 'Unknown error'}
                  </p>
                </div>
              )}
              {multiDeviceResults[activeResultTab]?.success && multiDeviceResults[activeResultTab]?.deployError && (
                <div className="mt-2 p-3 bg-orange-50 dark:bg-orange-900/20 rounded-lg border border-orange-200 dark:border-orange-800">
                  <p className="text-sm text-orange-700 dark:text-orange-400">
                    <XCircleIcon className="h-4 w-4 inline mr-1" />
                    Deployment failed: {multiDeviceResults[activeResultTab].deployError}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Single Device Configuration Display */}
          {generatedConfig && (
            <div className="space-y-4">
              <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                <div className="flex items-center justify-between text-sm text-gray-600 dark:text-gray-300">
                  <div className="flex items-center">
                    <ServerIcon className="h-4 w-4 mr-2" />
                    <span>
                      {generatedConfig.device_name} ({generatedConfig.device_type})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {isEdited && (
                      <span className="badge badge-purple text-xs">Edited</span>
                    )}
                    <span className={`badge ${
                      generatedConfig.status === 'deployed' ? 'badge-success' :
                      generatedConfig.status === 'failed' ? 'badge-danger' : 'badge-info'
                    }`}>
                      {generatedConfig.status}
                    </span>
                  </div>
                </div>

                {/* 3-Step Workflow Indicator */}
                <div className="mt-3 pt-2.5 border-t border-gray-200 dark:border-gray-600 flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1 font-medium text-green-600 dark:text-green-400">
                    <span className="w-4 h-4 rounded-full bg-green-100 dark:bg-green-900/50 flex items-center justify-center text-[10px] font-bold">1</span>
                    Generated
                  </span>
                  <span className="text-gray-400">→</span>
                  <span className={`inline-flex items-center gap-1 font-medium ${
                    dryRunResult
                      ? 'text-green-600 dark:text-green-400'
                      : generatedConfig.status === 'deployed'
                        ? 'text-gray-500 dark:text-gray-400'
                        : 'text-blue-600 dark:text-blue-400'
                  }`}>
                    <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold ${
                      dryRunResult
                        ? 'bg-green-100 dark:bg-green-900/50'
                        : 'bg-blue-100 dark:bg-blue-900/50'
                    }`}>2</span>
                    Dry-Run / Diff
                  </span>
                  <span className="text-gray-400">→</span>
                  <span className={`inline-flex items-center gap-1 font-medium ${
                    generatedConfig.status === 'deployed'
                      ? 'text-green-600 dark:text-green-400'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}>
                    <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold ${
                      generatedConfig.status === 'deployed'
                        ? 'bg-green-100 dark:bg-green-900/50'
                        : 'bg-gray-200 dark:bg-gray-600'
                    }`}>3</span>
                    Deploy
                  </span>
                </div>

                <div className="mt-2 flex items-center flex-wrap text-xs text-gray-500 dark:text-gray-400">
                  <BrainCircuitIcon className="h-3 w-3 mr-1" />
                  <span>Generated with: <span className="font-mono font-medium">{generatedConfig.ai_model}</span></span>
                  {generatedConfig.execution_time && (
                    <span className="ml-3 text-green-600 dark:text-green-400 font-medium">• Generation: {(generatedConfig.execution_time / 1000).toFixed(2)}s</span>
                  )}
                  {generatedConfig.deployment_time && (
                    <span className="ml-3 font-medium text-green-600 dark:text-green-400">
                      • Deploy: {(generatedConfig.deployment_time / 1000).toFixed(2)}s
                    </span>
                  )}
                </div>
              </div>

              {validation && (
                <div className="bg-blue-50 dark:bg-blue-900/30 rounded-lg p-4 border border-blue-100 dark:border-blue-800">
                  <div className="flex items-start">
                    {getValidationIcon(validation.isValid)}
                    <div className="ml-3 flex-1">
                      <p className={`text-sm font-medium ${getValidationColor(validation.isValid)} mb-2`}>
                        {validation.isValid ? 'Configuration Valid' : 'Configuration Issues Found'}
                      </p>
                      {generatedConfig.explanation && (
                        <div className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed">
                          {generatedConfig.explanation}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <DryRunDiffPanel dryRunResult={dryRunResult} onDismiss={handleDismissDryRun} />

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">Configuration</h3>
                  <div className="flex space-x-2">
                    {canEditConfig && (!isEditing ? (
                      <button
                        onClick={() => {
                          setIsEditing(true);
                          setEditedConfig(generatedConfig.generated_config);
                        }}
                        className="btn btn-secondary btn-sm"
                      >
                        Edit
                      </button>
                    ) : (
                      <>
                        <button
                          onClick={handleSaveEditedConfig}
                          disabled={isSavingEdit}
                          className="btn btn-primary btn-sm"
                        >
                          {isSavingEdit ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          onClick={() => {
                            setEditedConfig(generatedConfig.generated_config);
                            setIsEditing(false);
                          }}
                          className="btn btn-secondary btn-sm"
                        >
                          Cancel
                        </button>
                      </>
                    ))}
                  </div>
                </div>

                {isEditing ? (
                  <textarea
                    value={editedConfig}
                    onChange={(e) => setEditedConfig(e.target.value)}
                    className="w-full h-48 p-3 bg-gray-900 text-green-400 font-mono text-sm rounded-lg border border-gray-600 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 resize-vertical"
                    placeholder="Edit your configuration..."
                    spellCheck={false}
                  />
                ) : (
                  <VirtualizedCodeViewer
                    text={displayConfig || ''}
                    maxHeight={340}
                    emptyMessage="No configuration generated"
                    showLineNumbers={true}
                    copyLabel="Copy Config"
                  />
                )}
              </div>

              <div className="flex justify-between">
                <button
                  onClick={resetForm}
                  className="btn btn-secondary btn-sm"
                >
                  Generate New
                </button>

                <div className="text-xs text-gray-500 dark:text-gray-400">
                  Generated: {generatedConfig.created_at ? new Date(generatedConfig.created_at).toLocaleString() : 'Just now'}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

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

      {/* Config Generation Progress Modal */}
      <ConfigProgressModal
        isOpen={showConfigProgressModal}
        onClose={() => setShowConfigProgressModal(false)}
        onCancel={handleCancelGeneration}
        isGenerating={isGenerating}
        error={generationError}
        generatedConfig={generatedConfig}
      />
    </div>
  );
}

export default Configurations;
