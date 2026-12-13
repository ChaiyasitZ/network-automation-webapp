/**
 * Phase 3 Tests: Config Studio Workbench (PromptComposer, TemplateParamForm, ConfigInspectorWorkbench, promptTranslation)
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithRouter, createMockDevice } from '../../test/utils';
import { buildDefaultTemplateParams, translatePromptText } from '../../utils/promptTranslation';
import PromptComposer from './PromptComposer';
import ConfigInspectorWorkbench from './ConfigInspectorWorkbench';

const SAMPLE_TEMPLATES = [
  {
    id: 'vlan-access',
    category: 'Switching',
    name: 'VLAN Access Port',
    description: 'Configure an access switchport in a target VLAN',
    examplePrompt: 'Assign GigabitEthernet1/0/5 to VLAN 20',
    fields: [
      { key: 'interface', label: 'Interface', type: 'text', required: true, placeholder: 'Gi1/0/5' },
      { key: 'vlan_id', label: 'VLAN ID', type: 'number', required: true, defaultValue: 10 },
      { key: 'portfast', label: 'Enable PortFast', type: 'boolean', defaultValue: true },
    ],
  },
];

const SAMPLE_CONFIG = {
  id: 'cfg-101',
  device_name: 'Core-SW-01',
  device_type: 'switch',
  status: 'generated',
  ai_model: 'gemini-2.5-flash',
  generated_config: 'vlan 20\n  name CORP_DATA\nexit',
  explanation: 'Creates VLAN 20 named CORP_DATA.',
  execution_time: 1200,
  created_at: new Date().toISOString(),
};

describe('Phase 3 Config Studio Workbench', () => {
  describe('promptTranslation helpers', () => {
    it('builds default parameters from template schema', () => {
      const defaults = buildDefaultTemplateParams(SAMPLE_TEMPLATES[0]);
      expect(defaults).toEqual({
        interface: '',
        vlan_id: 10,
        portfast: true,
      });
    });

    it('translates network keywords between EN and TH', () => {
      const th = translatePromptText('Configure trunk port with VLAN 10', 'en');
      expect(th).toContain('ตั้งค่า');
      expect(th).toContain('ด้วย');

      const backToEn = translatePromptText('สร้าง VLAN 100 ชื่อ PROD', 'th');
      expect(backToEn).toContain('create');
      expect(backToEn).toContain('named');
    });
  });

  describe('PromptComposer', () => {
    it('switches modes via accessible Headless UI tabs and renders TemplateParamForm fields', async () => {
      const user = userEvent.setup();
      const onChangeMode = vi.fn();
      const onChangePrompt = vi.fn();

      const { rerender } = renderWithRouter(
        <PromptComposer
          devices={[createMockDevice({ id: 'dev-1', name: 'Core-SW-01' })]}
          selectedDevices={['dev-1']}
          onSelectDevices={vi.fn()}
          generationMode="freeform"
          onChangeMode={onChangeMode}
          templates={SAMPLE_TEMPLATES}
          selectedTemplate={SAMPLE_TEMPLATES[0]}
          onSelectTemplate={vi.fn()}
          templateParams={{ interface: 'Gi1/0/5', vlan_id: 20, portfast: true }}
          onChangeTemplateParam={vi.fn()}
          prompt=""
          onChangePrompt={onChangePrompt}
          promptLanguage="en"
          isTranslating={false}
          onTranslatePrompt={vi.fn()}
          isGenerating={false}
          canGenerate={true}
          role="operator"
          formStyles={{ formGap: 'space-y-3', labelSize: 'text-sm' }}
          onSubmit={vi.fn()}
        />
      );

      // Click Golden Template tab
      await user.click(screen.getByRole('tab', { name: /golden template/i }));
      expect(onChangeMode).toHaveBeenCalledWith('template');

      // Rerender in Golden Template mode to verify TemplateParamForm renders fields
      rerender(
        <PromptComposer
          devices={[createMockDevice({ id: 'dev-1', name: 'Core-SW-01' })]}
          selectedDevices={['dev-1']}
          onSelectDevices={vi.fn()}
          generationMode="template"
          onChangeMode={onChangeMode}
          templates={SAMPLE_TEMPLATES}
          selectedTemplate={SAMPLE_TEMPLATES[0]}
          onSelectTemplate={vi.fn()}
          templateParams={{ interface: 'Gi1/0/5', vlan_id: 20, portfast: true }}
          onChangeTemplateParam={vi.fn()}
          prompt=""
          onChangePrompt={onChangePrompt}
          promptLanguage="en"
          isTranslating={false}
          onTranslatePrompt={vi.fn()}
          isGenerating={false}
          canGenerate={true}
          role="operator"
          formStyles={{ formGap: 'space-y-3', labelSize: 'text-sm' }}
          onSubmit={vi.fn()}
        />
      );

      expect(screen.getByLabelText(/golden config template/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/interface/i)).toHaveValue('Gi1/0/5');
      expect(screen.getByLabelText(/enable portfast/i)).toBeChecked();
      expect(screen.queryByText(/example prompts:/i)).not.toBeInTheDocument();
    });
  });

  describe('ConfigInspectorWorkbench', () => {
    const baseProps = {
      generatedConfig: SAMPLE_CONFIG,
      validation: { isValid: true },
      multiDeviceResults: [],
      activeResultTab: 0,
      onSelectResultTab: vi.fn(),
      dryRunResult: null,
      onDismissDryRun: vi.fn(),
      postCheckState: null,
      onDismissPostCheck: vi.fn(),
      isEditing: false,
      editedConfig: SAMPLE_CONFIG.generated_config,
      isEdited: false,
      isSavingEdit: false,
      onStartEdit: vi.fn(),
      onChangeEditedConfig: vi.fn(),
      onSaveEdit: vi.fn(),
      onCancelEdit: vi.fn(),
      isRunningDryRun: false,
      isApplying: false,
      isApplyingAll: false,
      isRequestingApproval: false,
      canEditConfig: true,
      canDryRun: true,
      canDeployAll: true,
      canDeployCurrent: true,
      needsApprovalToDeploy: false,
      onDryRun: vi.fn(),
      onDeploy: vi.fn(),
      onDeployAll: vi.fn(),
      onRequestApproval: vi.fn(),
      onReset: vi.fn(),
      enableRevertTimer: true,
      onChangeEnableRevertTimer: vi.fn(),
      revertTimerMinutes: 3,
      onChangeRevertTimerMinutes: vi.fn(),
      runPostCheck: true,
      onChangeRunPostCheck: vi.fn(),
      autoRollbackEnabled: true,
      onChangeAutoRollbackEnabled: vi.fn(),
      batchStrategy: 'canary',
      onChangeBatchStrategy: vi.fn(),
      canaryCount: 1,
      onChangeCanaryCount: vi.fn(),
      haltOnError: true,
      onChangeHaltOnError: vi.fn(),
      activeBatchJob: null,
      onOpenBatchDrawer: vi.fn(),
    };

    it('renders onboarding empty state when no config is generated', () => {
      renderWithRouter(
        <ConfigInspectorWorkbench {...baseProps} generatedConfig={null} />
      );
      expect(screen.getByText(/ready to compose configuration/i)).toBeInTheDocument();
      expect(screen.getByText('01. COMPOSE')).toBeInTheDocument();
    });

    it('renders Headless UI inspector tabs, sticky deploy bar, and auto-focuses Dry-Run tab when results arrive', async () => {
      const user = userEvent.setup();
      const onDryRun = vi.fn();
      const onDeploy = vi.fn();

      const { rerender } = renderWithRouter(
        <ConfigInspectorWorkbench
          {...baseProps}
          onDryRun={onDryRun}
          onDeploy={onDeploy}
        />
      );

      // CLI tab active with 3L badge + sticky safety bar controls
      expect(screen.getByRole('tab', { name: /cli config/i })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('3L')).toBeInTheDocument();
      expect(screen.getByText(/ios revert timer/i)).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /^dry-run \/ diff$/i }));
      expect(onDryRun).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: /^deploy$/i }));
      expect(onDeploy).toHaveBeenCalledTimes(1);

      // When dryRunResult arrives, workbench automatically switches to Dry-Run / Diff tab with summary badge
      rerender(
        <ConfigInspectorWorkbench
          {...baseProps}
          dryRunResult={{
            safety: { allowed: true, violations: [], warnings: [] },
            interfaces: { blocked: false, mismatches: [] },
            diff: {
              summary: { additions: 2, removals: 1, unchanged: 5 },
              rows: [],
            },
          }}
        />
      );

      const diffTab = screen.getByRole('tab', { name: /dry-run \/ diff/i });
      expect(diffTab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByText('+2/-1')).toBeInTheDocument();
    });

    it('renders Request Approval CTA for 4-Eyes Operator when approval is required', async () => {
      const user = userEvent.setup();
      const onRequestApproval = vi.fn();

      renderWithRouter(
        <ConfigInspectorWorkbench
          {...baseProps}
          canDeployCurrent={false}
          needsApprovalToDeploy={true}
          onRequestApproval={onRequestApproval}
        />
      );

      const reqBtn = screen.getByRole('button', { name: /request approval/i });
      await user.click(reqBtn);
      expect(onRequestApproval).toHaveBeenCalledTimes(1);
    });
  });
});
