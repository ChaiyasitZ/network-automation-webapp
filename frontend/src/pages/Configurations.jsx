import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { BrainCircuitIcon, RefreshCwIcon } from 'lucide-react';
import ConfirmationModal from '../components/ConfirmationModal';
import ConfigProgressModal from '../components/ConfigProgressModal';
import PromptComposer from '../components/configurations/PromptComposer';
import ConfigInspectorWorkbench from '../components/configurations/ConfigInspectorWorkbench';
import BatchDeployDrawer from '../components/jobs/BatchDeployDrawer';
import { PageHeader } from '../components/ui';
import { useConfirmation } from '../hooks/useConfirmation';
import { useResponsive } from '../hooks/useResponsive';
import {
  useDevicesQuery,
  useTemplatesQuery,
  useInvalidateNetworkQueries,
} from '../hooks/useApiQueries';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/languageContextValue';
import { canDeployConfiguration } from '../utils/rbac';
import { validateConfigPrompt, getValidationErrorMessage } from '../utils/promptValidator';
import { buildDefaultTemplateParams, translatePromptText } from '../utils/promptTranslation';

function Configurations() {
  const { getFormStyles } = useResponsive();
  const formStyles = getFormStyles();
  const { invalidateConfigurations, invalidateBackups, invalidateAuditLogs } = useInvalidateNetworkQueries();
  const { role, policy, can } = useAuth();
  const { t } = useLanguage();
  const canGenerate = can('configs:generate');
  const canEditConfig = can('configs:edit');
  const canDryRun = can('configs:dry_run');
  const canDeployAll = can('configs:deploy');

  const devicesQuery = useDevicesQuery({ status: 'active' });
  const devices = useMemo(() => devicesQuery.data || [], [devicesQuery.data]);
  const devicesLoading = devicesQuery.isFetching;

  const templatesQuery = useTemplatesQuery();
  const templates = useMemo(() => templatesQuery.data || [], [templatesQuery.data]);

  const [generationMode, setGenerationMode] = useState('freeform'); // 'freeform' | 'template-ai' | 'template'
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [templateParams, setTemplateParams] = useState({});

  const selectedTemplate = useMemo(
    () => templates.find((tpl) => tpl.id === selectedTemplateId) || templates[0] || null,
    [templates, selectedTemplateId]
  );

  useEffect(() => {
    if (!selectedTemplateId && templates.length > 0) {
      setSelectedTemplateId(templates[0].id);
      setTemplateParams(buildDefaultTemplateParams(templates[0]));
    }
  }, [templates, selectedTemplateId]);

  const handleSelectTemplate = useCallback(
    (tplId) => {
      setSelectedTemplateId(tplId);
      const tpl = templates.find((item) => item.id === tplId);
      setTemplateParams(buildDefaultTemplateParams(tpl));
    },
    [templates]
  );

  const handleChangeTemplateParam = useCallback((key, value) => {
    setTemplateParams((prev) => ({ ...prev, [key]: value }));
  }, []);

  // Milestone 3 Deploy Safety & Auto-Rollback Controls
  const [enableRevertTimer, setEnableRevertTimer] = useState(true);
  const [revertTimerMinutes, setRevertTimerMinutes] = useState(3);
  const [runPostCheck, setRunPostCheck] = useState(true);
  const [autoRollbackEnabled, setAutoRollbackEnabled] = useState(true);
  const [postCheckState, setPostCheckState] = useState(null);

  // Milestone 4 Async Batch Deploy (Canary / Rolling / Parallel + SSE Drawer)
  const [batchStrategy, setBatchStrategy] = useState('canary');
  const [canaryCount, setCanaryCount] = useState(1);
  const [haltOnError, setHaltOnError] = useState(true);
  const [activeBatchJob, setActiveBatchJob] = useState(null);
  const [activeQueueBackend, setActiveQueueBackend] = useState(null);
  const [showBatchDrawer, setShowBatchDrawer] = useState(false);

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

  const handleDismissDryRun = useCallback(() => setDryRunResult(null), []);
  const handleDismissPostCheck = useCallback(() => setPostCheckState(null), []);
  const handleOpenBatchDrawer = useCallback(() => setShowBatchDrawer(true), []);

  const handleChangeMode = useCallback((nextMode) => {
    setGenerationMode(nextMode);
    setGenerationError(null);
  }, []);

  const handleSelectResultTab = useCallback((index, result) => {
    setActiveResultTab(index);
    setDryRunResult(null);
    setPostCheckState(null);
    setIsEdited(false);
    if (result?.success && result.configuration) {
      setGeneratedConfig(result.configuration);
      setValidation(result.configuration.validation);
      setEditedConfig(result.configuration.generated_config);
      setIsEditing(false);
    } else {
      setGeneratedConfig(null);
      setValidation(null);
    }
  }, []);

  const handleStartEdit = useCallback(() => {
    if (!generatedConfig) return;
    setIsEditing(true);
    setEditedConfig(generatedConfig.generated_config);
  }, [generatedConfig]);

  const handleCancelEdit = useCallback(() => {
    if (!generatedConfig) return;
    setEditedConfig(generatedConfig.generated_config);
    setIsEditing(false);
  }, [generatedConfig]);

  const canDeployCurrent = generatedConfig
    ? canDeployConfiguration(role, generatedConfig, policy)
    : false;
  const needsApprovalToDeploy =
    Boolean(policy?.requireChangeApproval) &&
    role === 'operator' &&
    generatedConfig?.status === 'generated' &&
    generatedConfig?.approval_status !== 'approved';

  // Translate prompt between English and Thai (client-side)
  const handleTranslatePrompt = useCallback(() => {
    if (!prompt.trim() || isTranslating) return;

    setIsTranslating(true);
    const targetLang = promptLanguage === 'en' ? 'th' : 'en';
    const langNames = { en: 'English', th: 'ไทย' };

    try {
      const translatedText = translatePromptText(prompt, promptLanguage);
      setPrompt(translatedText);
      setPromptLanguage(targetLang);
      toast.success(`Translated to ${langNames[targetLang]}`);
    } catch (error) {
      console.error('Translation error:', error);
      toast.error('Translation failed');
    } finally {
      setIsTranslating(false);
    }
  }, [isTranslating, prompt, promptLanguage]);

  const handleGenerateConfiguration = async (e) => {
    e.preventDefault();
    if (selectedDevices.length === 0) return;

    // Mode 1: Deterministic Golden Template Render (no LLM)
    if (generationMode === 'template') {
      if (!selectedTemplate) {
        toast.error('Please select a Golden Template');
        return;
      }

      const cleanedParams = {};
      for (const field of selectedTemplate.fields || []) {
        const rawVal = templateParams[field.key];
        if (field.type === 'boolean') {
          cleanedParams[field.key] = Boolean(rawVal);
        } else if (field.type === 'number') {
          if (rawVal !== '' && rawVal !== null && rawVal !== undefined) {
            cleanedParams[field.key] = Number(rawVal);
          }
        } else if (rawVal !== '' && rawVal !== null && rawVal !== undefined) {
          cleanedParams[field.key] = String(rawVal).trim();
        }
      }

      setIsGenerating(true);
      setGenerationError(null);
      setMultiDeviceResults([]);
      setDryRunResult(null);
      setPostCheckState(null);
      setIsEdited(false);

      try {
        const response = await axios.post('/templates/render', {
          template_id: selectedTemplate.id,
          device_id: selectedDevices[0],
          params: cleanedParams,
        });

        if (response.data?.configuration) {
          setGeneratedConfig(response.data.configuration);
          setValidation(response.data.configuration.validation);
          setEditedConfig(response.data.configuration.generated_config);
          setIsEditing(false);
          invalidateConfigurations();
          invalidateAuditLogs();
          toast.success(`Rendered Golden Template "${response.data.template_name}"!`);
        } else {
          throw new Error(response.data?.message || 'Failed to render template');
        }
      } catch (error) {
        const msg =
          error.response?.data?.message ||
          error.response?.data?.error ||
          error.message ||
          'Template validation failed';
        setGenerationError(msg);
        toast.error(msg, { duration: 6000 });
      } finally {
        setIsGenerating(false);
      }
      return;
    }

    // Mode 2: Template-Guided AI (Gemini extracts JSON params -> Golden Template renders CLI)
    if (generationMode === 'template-ai') {
      if (!selectedTemplate) {
        toast.error('Please select a Golden Template');
        return;
      }
      if (!prompt || prompt.trim().length < 5) {
        toast.error('Please describe the desired parameters (at least 5 characters)');
        return;
      }

      const controller = new AbortController();
      generateAbortRef.current = controller;

      setIsGenerating(true);
      setGenerationError(null);
      setShowConfigProgressModal(true);
      setMultiDeviceResults([]);
      setDryRunResult(null);
      setPostCheckState(null);
      setIsEdited(false);

      try {
        const response = await axios.post(
          '/templates/generate-ai',
          {
            template_id: selectedTemplate.id,
            device_id: selectedDevices[0],
            prompt: prompt.trim(),
          },
          { signal: controller.signal }
        );

        if (response.data?.configuration) {
          setGeneratedConfig(response.data.configuration);
          setValidation(response.data.configuration.validation);
          setEditedConfig(response.data.configuration.generated_config);
          setIsEditing(false);
          invalidateConfigurations();
          invalidateAuditLogs();
          toast.success(`Template-Guided AI generated "${response.data.template_name}"!`);
        } else {
          throw new Error(response.data?.message || 'Template-Guided AI generation failed');
        }
      } catch (error) {
        if (axios.isCancel(error) || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED') {
          toast('Configuration generation cancelled');
          return;
        }
        const msg =
          error.response?.data?.message ||
          error.response?.data?.error ||
          error.message ||
          'Template-Guided AI generation failed';
        setGenerationError(msg);
        toast.error(msg, { duration: 7000 });
      } finally {
        if (generateAbortRef.current === controller) {
          generateAbortRef.current = null;
        }
        setIsGenerating(false);
      }
      return;
    }

    // Mode 3: Freeform AI (single & multi-device flow)
    const isMultiDevice = selectedDevices.length > 1;
    if (!prompt) return;

    const promptValidation = validateConfigPrompt(prompt);
    if (!promptValidation.isValid) {
      const errorMessage = getValidationErrorMessage(promptValidation);
      setGenerationError(errorMessage);
      toast.error('Please enter a valid network configuration prompt', { duration: 5000 });

      if (promptValidation.suggestions.length > 0) {
        setTimeout(() => {
          toast(`Try: "${promptValidation.suggestions[0]}"`, {
            duration: 6000,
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
    setPostCheckState(null);
    setIsEdited(false);

    try {
      if (isMultiDevice) {
        const validDeviceIds = selectedDevices.filter(Boolean);
        if (validDeviceIds.length === 0) {
          throw new Error('No valid devices selected.');
        }

        const response = await axios.post(
          '/configurations/generate-multi',
          { device_ids: validDeviceIds, prompt },
          { signal: controller.signal }
        );

        if (response.data.success && response.data.results) {
          setMultiDeviceResults(response.data.results);
          setActiveResultTab(0);

          const firstSuccess = response.data.results.find((r) => r.success && r.configuration);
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

      const response = await axios.post(
        '/configurations/generate',
        { device_id: selectedDevices[0], prompt },
        { signal: controller.signal }
      );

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
          errorMessage = `Validation Error: ${errorData.details.map((d) => d.message).join(', ')}`;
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

  const handleCancelGeneration = useCallback(() => {
    if (generateAbortRef.current) {
      generateAbortRef.current.abort();
      generateAbortRef.current = null;
    }
    setIsGenerating(false);
    setShowConfigProgressModal(false);
  }, []);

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
        generated_config: editedConfig,
      });
      const savedText = response.data?.configuration?.generated_config ?? editedConfig;

      setGeneratedConfig((prev) =>
        prev ? { ...prev, generated_config: savedText, deployment_config: savedText } : prev
      );

      setMultiDeviceResults((prev) =>
        prev.map((r) => {
          const rConfigId = r.configuration?.id || r.configuration?._id;
          if (r.success && rConfigId && String(rConfigId) === String(configId)) {
            return {
              ...r,
              configuration: {
                ...r.configuration,
                generated_config: savedText,
                deployment_config: savedText,
              },
            };
          }
          return r;
        })
      );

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
        override_config: currentConfigText,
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

    if (configId) {
      let verifyResult = null;
      const verifyToastId = toast.loading('Checking interface names against the device...');
      try {
        const verifyResponse = await axios.post(`/configurations/${configId}/verify-interfaces`, {
          override_config: currentConfigText,
        });
        verifyResult = verifyResponse.data;
      } catch (verifyError) {
        console.warn('Interface verification failed, proceeding without it:', verifyError.message);
      } finally {
        toast.dismiss(verifyToastId);
      }

      if (verifyResult?.blocked) {
        const mismatchLines = verifyResult.mismatches
          .map((m) =>
            m.suggestion
              ? `• ${m.configInterface} — not found. Did you mean ${m.suggestion}?`
              : `• ${m.configInterface} — ${m.reason}`
          )
          .join('\n');
        const deviceInterfaceList = (verifyResult.deviceInterfaces || []).join(', ') || 'none detected';

        const proceedAnyway = await showConfirmation({
          title: 'Interface Mismatch Detected',
          message: `This configuration references interface(s) that don't exist on the device:\n\n${mismatchLines}\n\nInterfaces actually on this device:\n${deviceInterfaceList}\n\nDeploying anyway may fail or silently do nothing for these lines.`,
          confirmText: 'Deploy Anyway',
          cancelText: 'Cancel',
          type: 'danger',
        });

        if (!proceedAnyway) return;
      }
    }

    const protectionSummary = [
      '• Pre-Change Auto-Backup snapshot',
      enableRevertTimer ? `• Dead-Man's Switch Revert Timer (${revertTimerMinutes} min on IOS/IOS-XE with archive)` : null,
      runPostCheck ? '• Pre/Post Operational Health Check (Interfaces, OSPF, BGP)' : null,
      autoRollbackEnabled ? '• Automatic Rollback on CLI error or post-check regression' : null,
    ]
      .filter(Boolean)
      .join('\n');

    const confirmed = await showConfirmation({
      title: 'Deploy Configuration',
      message: `Are you sure you want to apply this configuration to the device?\n\nActive Safety Protections:\n${protectionSummary}\n\nThis action will modify the device configuration.`,
      confirmText: 'Deploy',
      cancelText: 'Cancel',
      type: 'warning',
    });

    if (!confirmed) return;

    setIsApplying(true);
    setPostCheckState(null);
    const toastId = toast.loading(
      runPostCheck ? 'Deploying & running operational post-checks...' : 'Deploying configuration...'
    );

    try {
      if (!configId) {
        throw new Error('Configuration ID is missing - please regenerate the configuration');
      }

      const response = await axios.post('/configurations/apply', {
        configuration_id: String(configId),
        override_config: currentConfigText,
        enable_revert_timer: enableRevertTimer,
        revert_timer_minutes: revertTimerMinutes,
        auto_rollback_on_error: autoRollbackEnabled,
        run_post_check: runPostCheck,
        rollback_on_post_check_fail: autoRollbackEnabled,
      });

      const deploymentTime = response.data?.deployment_time || response.data?.deployment_time_ms || null;
      const deploymentTimeSeconds =
        response.data?.deployment_time_seconds ||
        (response.data?.deployment_time_ms ? (response.data.deployment_time_ms / 1000).toFixed(2) : null);

      if (response.data?.post_check_report || response.data?.protection) {
        setPostCheckState({
          report: response.data?.post_check_report || null,
          protection: response.data?.protection || null,
          autoRollback: null,
        });
      }

      setGeneratedConfig({
        ...generatedConfig,
        generated_config: currentConfigText,
        deployment_config: currentConfigText,
        status: 'deployed',
        deployment_time: deploymentTime,
        post_check_report: response.data?.post_check_report || null,
      });
      setIsEditing(false);

      setMultiDeviceResults((prev) =>
        prev.map((r) => {
          const rConfigId = r.configuration?.id || r.configuration?._id;
          if (r.success && rConfigId && String(rConfigId) === String(configId)) {
            return {
              ...r,
              configuration: {
                ...r.configuration,
                generated_config: currentConfigText,
                deployment_config: currentConfigText,
                status: 'deployed',
                deployment_time: deploymentTime,
                post_check_report: response.data?.post_check_report || null,
              },
            };
          }
          return r;
        })
      );

      const preBackup = response.data?.pre_change_backup;
      const backupSuffix = preBackup ? ` (Pre-Change Backup saved: ${preBackup.backup_name})` : '';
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

      if (responseData?.post_check_report || responseData?.auto_rollback) {
        setPostCheckState({
          report: responseData?.post_check_report || null,
          autoRollback: responseData?.auto_rollback || null,
          protection: null,
        });
        if (responseData?.auto_rollback?.success) {
          setGeneratedConfig((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'rolled_back',
                  post_check_report: responseData?.post_check_report || null,
                }
              : prev
          );
        }
        invalidateConfigurations();
        invalidateAuditLogs();
      }

      let errorMsg = userFriendlyMsg;
      if (actualError && actualError !== userFriendlyMsg) {
        errorMsg += `\n\nDetails: ${actualError}`;
      }

      toast.error(errorMsg, { id: toastId, duration: 10000 });
    } finally {
      setIsApplying(false);
    }
  };

  const handleBatchJobUpdate = useCallback(
    (updatedJob) => {
      if (!updatedJob) return;
      setActiveBatchJob(updatedJob);

      const jobItems = updatedJob.items || [];
      if (jobItems.length > 0) {
        const byConfigId = new Map(
          jobItems
            .filter((i) => i.configuration_id)
            .map((i) => [String(i.configuration_id), i])
        );

        setMultiDeviceResults((prev) =>
          prev.map((r) => {
            const cfgId = r.configuration?.id || r.configuration?._id;
            const match = cfgId ? byConfigId.get(String(cfgId)) : null;
            if (!match) return r;
            const nextConfigStatus =
              match.status === 'succeeded'
                ? 'deployed'
                : match.status === 'rolled_back'
                  ? 'rolled_back'
                  : match.status === 'failed'
                    ? 'failed'
                    : r.configuration.status;
            return {
              ...r,
              deployError:
                match.status === 'failed' || match.status === 'rolled_back'
                  ? match.error_message || 'Deployment failed'
                  : null,
              configuration: {
                ...r.configuration,
                status: nextConfigStatus,
                deployment_time: match.result?.deployment_time ?? r.configuration.deployment_time,
                post_check_report:
                  match.result?.post_check_report ?? r.configuration.post_check_report,
              },
            };
          })
        );
      }

      if (['completed', 'halted', 'failed', 'cancelled'].includes(updatedJob.status)) {
        invalidateConfigurations();
        invalidateBackups();
        invalidateAuditLogs();
      }
    },
    [invalidateConfigurations, invalidateBackups, invalidateAuditLogs]
  );

  const handleApplyAllConfigurations = async () => {
    const deployable = multiDeviceResults
      .map((result, index) => ({ ...result, index }))
      .filter((r) => r.success && r.configuration && r.configuration.status === 'generated');

    if (deployable.length === 0) return;

    const verifyToastId = toast.loading(`Checking interface names on ${deployable.length} device(s)...`);
    const verifyResults = await Promise.allSettled(
      deployable.map(async (item) => {
        const configId = item.configuration.id || item.configuration._id;
        const res = await axios.post(`/configurations/${configId}/verify-interfaces`);
        return { device_name: item.device_name, ...res.data };
      })
    );
    toast.dismiss(verifyToastId);

    const mismatchedDevices = verifyResults
      .filter((r) => r.status === 'fulfilled' && r.value?.blocked)
      .map((r) => r.value);

    const strategyDesc =
      batchStrategy === 'canary'
        ? `Canary Rollout (${Math.min(canaryCount, deployable.length)} canary first → remaining devices${haltOnError ? ', auto-halt on error' : ''})`
        : batchStrategy === 'rolling'
          ? `Rolling Rollout (one device at a time${haltOnError ? ', auto-halt on error' : ''})`
          : `Parallel Rollout (concurrent workers${haltOnError ? ', halt on error' : ''})`;

    let message = `Queue asynchronous batch deployment for ${deployable.length} devices?\n\nStrategy: ${strategyDesc}\n\n${deployable.map((r) => `• ${r.device_name}`).join('\n')}\n\nYou can monitor real-time progress via SSE and safely close the drawer while the job runs.`;
    let dialogType = 'warning';

    if (mismatchedDevices.length > 0) {
      const mismatchText = mismatchedDevices
        .map((m) => {
          const lines = (m.mismatches || [])
            .map((x) =>
              x.suggestion
                ? `${x.configInterface} — did you mean ${x.suggestion}?`
                : `${x.configInterface} — ${x.reason}`
            )
            .join('; ');
          return `• ${m.device_name}: ${lines}`;
        })
        .join('\n');

      message = `⚠️ ${mismatchedDevices.length} of ${deployable.length} device(s) reference interface names that don't exist on the real device:\n\n${mismatchText}\n\nQueue batch deployment (${strategyDesc}) anyway?`;
      dialogType = 'danger';
    }

    const confirmed = await showConfirmation({
      title: `Queue Batch Deploy (${deployable.length} Devices)`,
      message,
      confirmText: `Start ${batchStrategy.charAt(0).toUpperCase() + batchStrategy.slice(1)} Deploy`,
      cancelText: 'Cancel',
      type: dialogType,
    });

    if (!confirmed) return;

    setIsApplyingAll(true);
    const toastId = toast.loading(`Queueing ${batchStrategy} batch deploy for ${deployable.length} devices...`);

    try {
      const response = await axios.post('/jobs/deploy-batch', {
        configuration_ids: deployable.map((item) => String(item.configuration.id || item.configuration._id)),
        strategy: batchStrategy,
        canary_count: Math.min(Math.max(1, Number(canaryCount) || 1), deployable.length),
        halt_on_error: haltOnError,
        enable_revert_timer: enableRevertTimer,
        revert_timer_minutes: revertTimerMinutes,
        auto_rollback_on_error: autoRollbackEnabled,
        run_post_check: runPostCheck,
        rollback_on_post_check_fail: autoRollbackEnabled,
      });

      if (response.data?.job) {
        setActiveBatchJob(response.data.job);
        setActiveQueueBackend(response.data?.queue?.backend || null);
        setShowBatchDrawer(true);
        toast.success(`Batch deploy queued (${batchStrategy}) — streaming live progress!`, {
          id: toastId,
          duration: 4000,
        });
      } else {
        throw new Error(response.data?.message || 'Failed to enqueue batch deploy');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to start batch deployment', {
        id: toastId,
        duration: 7000,
      });
    } finally {
      setIsApplyingAll(false);
    }
  };

  const resetForm = useCallback(() => {
    setSelectedDevices([]);
    setMultiDeviceResults([]);
    setActiveResultTab(0);
    setPrompt('');
    setGeneratedConfig(null);
    setValidation(null);
    setDryRunResult(null);
    setPostCheckState(null);
    setIsEdited(false);
    setIsEditing(false);
    setEditedConfig('');
  }, []);

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('configurations.title')}
        subtitle={t('configurations.subtitle')}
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
            {t('common.refresh')}
          </button>
        }
      />

      {/* Asymmetric 38% Composer / 62% Inspector Workbench Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,38%)_minmax(0,62%)] gap-5 items-start">
        <PromptComposer
          devices={devices}
          selectedDevices={selectedDevices}
          onSelectDevices={setSelectedDevices}
          generationMode={generationMode}
          onChangeMode={handleChangeMode}
          templates={templates}
          selectedTemplate={selectedTemplate}
          onSelectTemplate={handleSelectTemplate}
          templateParams={templateParams}
          onChangeTemplateParam={handleChangeTemplateParam}
          prompt={prompt}
          onChangePrompt={setPrompt}
          promptLanguage={promptLanguage}
          isTranslating={isTranslating}
          onTranslatePrompt={handleTranslatePrompt}
          isGenerating={isGenerating}
          canGenerate={canGenerate}
          role={role}
          formStyles={formStyles}
          onSubmit={handleGenerateConfiguration}
        />

        <ConfigInspectorWorkbench
          generatedConfig={generatedConfig}
          validation={validation}
          multiDeviceResults={multiDeviceResults}
          activeResultTab={activeResultTab}
          onSelectResultTab={handleSelectResultTab}
          dryRunResult={dryRunResult}
          onDismissDryRun={handleDismissDryRun}
          postCheckState={postCheckState}
          onDismissPostCheck={handleDismissPostCheck}
          isEditing={isEditing}
          editedConfig={editedConfig}
          isEdited={isEdited}
          isSavingEdit={isSavingEdit}
          onStartEdit={handleStartEdit}
          onChangeEditedConfig={setEditedConfig}
          onSaveEdit={handleSaveEditedConfig}
          onCancelEdit={handleCancelEdit}
          isRunningDryRun={isRunningDryRun}
          isApplying={isApplying}
          isApplyingAll={isApplyingAll}
          isRequestingApproval={isRequestingApproval}
          canEditConfig={canEditConfig}
          canDryRun={canDryRun}
          canDeployAll={canDeployAll}
          canDeployCurrent={canDeployCurrent}
          needsApprovalToDeploy={needsApprovalToDeploy}
          onDryRun={handleDryRunConfiguration}
          onDeploy={handleApplyConfiguration}
          onDeployAll={handleApplyAllConfigurations}
          onRequestApproval={handleRequestApproval}
          onReset={resetForm}
          enableRevertTimer={enableRevertTimer}
          onChangeEnableRevertTimer={setEnableRevertTimer}
          revertTimerMinutes={revertTimerMinutes}
          onChangeRevertTimerMinutes={setRevertTimerMinutes}
          runPostCheck={runPostCheck}
          onChangeRunPostCheck={setRunPostCheck}
          autoRollbackEnabled={autoRollbackEnabled}
          onChangeAutoRollbackEnabled={setAutoRollbackEnabled}
          batchStrategy={batchStrategy}
          onChangeBatchStrategy={setBatchStrategy}
          canaryCount={canaryCount}
          onChangeCanaryCount={setCanaryCount}
          haltOnError={haltOnError}
          onChangeHaltOnError={setHaltOnError}
          activeBatchJob={activeBatchJob}
          onOpenBatchDrawer={handleOpenBatchDrawer}
        />
      </div>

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

      <ConfigProgressModal
        isOpen={showConfigProgressModal}
        onClose={() => setShowConfigProgressModal(false)}
        onCancel={handleCancelGeneration}
        isGenerating={isGenerating}
        error={generationError}
        generatedConfig={generatedConfig}
      />

      <BatchDeployDrawer
        isOpen={showBatchDrawer}
        onClose={() => setShowBatchDrawer(false)}
        initialJob={activeBatchJob}
        queueBackend={activeQueueBackend}
        onJobUpdate={handleBatchJobUpdate}
      />
    </div>
  );
}

export default Configurations;
