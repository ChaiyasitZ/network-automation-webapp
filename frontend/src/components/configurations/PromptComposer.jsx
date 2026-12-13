import { memo, useCallback } from 'react';
import { Tab, TabGroup, TabList } from '@headlessui/react';
import {
  BrainCircuitIcon,
  SendIcon,
  Sparkles,
  FileCode2,
  Languages,
} from 'lucide-react';
import DeviceMultiSelector from './DeviceMultiSelector';
import TemplateParamForm from './TemplateParamForm';
import { EXAMPLE_PROMPTS } from '../../utils/promptTranslation';
import { useLanguage } from '../../i18n/languageContextValue';

const GENERATION_MODES = [
  { id: 'freeform', labelKey: 'configurations.modeFreeform', icon: BrainCircuitIcon },
  { id: 'template-ai', labelKey: 'configurations.modeTemplateAi', icon: Sparkles },
  { id: 'template', labelKey: 'configurations.modeGolden', icon: FileCode2 },
];

/**
 * Left Workbench Panel (38% width on desktop):
 * Mode selector (Headless UI Tabs), Device multi-selector, Golden Template form,
 * bilingual prompt input, and curated example prompts.
 */
const PromptComposer = memo(function PromptComposer({
  devices,
  selectedDevices,
  onSelectDevices,
  generationMode,
  onChangeMode,
  templates,
  selectedTemplate,
  onSelectTemplate,
  templateParams,
  onChangeTemplateParam,
  prompt,
  onChangePrompt,
  promptLanguage,
  isTranslating,
  onTranslatePrompt,
  isGenerating,
  canGenerate,
  role,
  formStyles,
  onSubmit,
}) {
  const { t } = useLanguage();

  const selectedModeIndex = Math.max(
    0,
    GENERATION_MODES.findIndex((m) => m.id === generationMode)
  );

  const handleModeIndexChange = useCallback(
    (index) => {
      const nextMode = GENERATION_MODES[index];
      if (nextMode) {
        onChangeMode(nextMode.id);
      }
    },
    [onChangeMode]
  );

  const isSubmitDisabled =
    !canGenerate ||
    isGenerating ||
    selectedDevices.length === 0 ||
    (generationMode === 'freeform' && (!prompt || prompt.length < 10)) ||
    (generationMode === 'template-ai' && (!selectedTemplate || !prompt || prompt.trim().length < 5)) ||
    (generationMode === 'template' && !selectedTemplate);

  return (
    <div className="card">
      <div className="card-header space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            {t('configurations.formTitle')}
          </h2>
          {selectedDevices.length > 0 && (
            <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/70 tabular-nums">
              {selectedDevices.length} target{selectedDevices.length > 1 ? 's' : ''}
            </span>
          )}
        </div>

        {/* Accessible Headless UI Mode TabList */}
        <TabGroup selectedIndex={selectedModeIndex} onChange={handleModeIndexChange}>
          <TabList
            aria-label="Configuration generation mode"
            className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 p-1 text-xs"
          >
            {GENERATION_MODES.map((mode) => {
              const ModeIcon = mode.icon;
              return (
                <Tab
                  key={mode.id}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all data-[selected]:bg-white dark:data-[selected]:bg-slate-950 data-[selected]:text-blue-600 dark:data-[selected]:text-blue-400 data-[selected]:shadow-sm"
                >
                  <ModeIcon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t(mode.labelKey)}</span>
                </Tab>
              );
            })}
          </TabList>
        </TabGroup>
      </div>

      <div className="card-body">
        <form onSubmit={onSubmit} className={formStyles.formGap}>
          <DeviceMultiSelector
            devices={devices}
            selectedDevices={selectedDevices}
            onChange={onSelectDevices}
            labelSize={formStyles.labelSize}
          />

          {generationMode !== 'freeform' && selectedDevices.length > 1 && (
            <div className="p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/80 text-xs text-blue-700 dark:text-blue-300">
              {t('configurations.templateMultiHint')}
            </div>
          )}

          {generationMode !== 'freeform' && (
            <TemplateParamForm
              templates={templates}
              selectedTemplate={selectedTemplate}
              onSelectTemplate={onSelectTemplate}
              templateParams={templateParams}
              onChangeParam={onChangeTemplateParam}
              showFields={generationMode === 'template'}
            />
          )}

          {generationMode !== 'template' && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <label
                  htmlFor="config-prompt-textarea"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  {generationMode === 'template-ai'
                    ? t('configurations.templateAiPromptLabel')
                    : t('configurations.promptLabel')}
                </label>
                <button
                  type="button"
                  onClick={onTranslatePrompt}
                  disabled={!prompt.trim() || isTranslating}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg border shrink-0 transition-colors ${
                    !prompt.trim() || isTranslating
                      ? 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                  title={
                    promptLanguage === 'en'
                      ? t('configurations.translateToThai')
                      : t('configurations.translateToEnglish')
                  }
                >
                  {isTranslating ? (
                    <>
                      <div className="animate-spin h-3 w-3 border-2 border-current border-t-transparent rounded-full" />
                      <span>...</span>
                    </>
                  ) : (
                    <>
                      <Languages className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      <span>{promptLanguage === 'en' ? 'EN → TH' : 'TH → EN'}</span>
                    </>
                  )}
                </button>
              </div>

              <div className="relative">
                <textarea
                  id="config-prompt-textarea"
                  value={prompt}
                  onChange={(e) => onChangePrompt(e.target.value)}
                  placeholder={
                    generationMode === 'template-ai' && selectedTemplate?.examplePrompt
                      ? selectedTemplate.examplePrompt
                      : promptLanguage === 'th'
                        ? "ใส่คำสั่งเครือข่าย เช่น 'ตั้งค่า interface fe0/1 ด้วย IP 192.168.1.1/24'"
                        : "Enter Cisco commands. Example: 'interface fe0/1 ip 192.168.1.1/24'"
                  }
                  className="input pr-12"
                  rows="4"
                  required
                  minLength={generationMode === 'template-ai' ? 5 : 10}
                />
                {prompt && (
                  <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono font-semibold text-slate-600 dark:text-slate-400">
                    {promptLanguage.toUpperCase()}
                  </span>
                )}
              </div>

              {generationMode === 'template-ai' && selectedTemplate?.examplePrompt && (
                <button
                  type="button"
                  onClick={() => onChangePrompt(selectedTemplate.examplePrompt)}
                  className="mt-1.5 text-xs text-blue-600 dark:text-blue-400 hover:underline text-left"
                >
                  Use example: “{selectedTemplate.examplePrompt}”
                </button>
              )}
            </div>
          )}

          {!canGenerate && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
              {t('configurations.readOnlyNotice', { role })}
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitDisabled}
            className="btn btn-primary btn-md w-full"
          >
            {isGenerating ? (
              <>
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
                {generationMode === 'template'
                  ? 'Rendering Template...'
                  : selectedDevices.length > 1 && generationMode === 'freeform'
                    ? `Generating for ${selectedDevices.length} devices...`
                    : t('configurations.generating')}
              </>
            ) : (
              <>
                {generationMode === 'template' ? (
                  <FileCode2 className="h-4 w-4 mr-2" />
                ) : generationMode === 'template-ai' ? (
                  <Sparkles className="h-4 w-4 mr-2" />
                ) : (
                  <SendIcon className="h-4 w-4 mr-2" />
                )}
                {generationMode === 'template'
                  ? `Render ${selectedTemplate?.name || 'Golden Template'}`
                  : generationMode === 'template-ai'
                    ? `Extract & Render (${selectedTemplate?.name || 'Template'})`
                    : selectedDevices.length > 1
                      ? `Generate for ${selectedDevices.length} Devices`
                      : t('configurations.generateBtn')}
              </>
            )}
          </button>
        </form>

        {/* Curated Example Prompts (Freeform AI mode only) */}
        {generationMode === 'freeform' && (
          <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2">
              {t('configurations.examplePrompts')}
            </h3>
            <div className="space-y-1 max-h-36 overflow-y-auto custom-scrollbar pr-1">
              {EXAMPLE_PROMPTS.map((example, index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => onChangePrompt(example)}
                  className="text-left text-xs block w-full px-2.5 py-1.5 rounded-lg transition-colors text-slate-700 dark:text-slate-300 hover:text-blue-700 dark:hover:text-blue-300 hover:bg-blue-50/80 dark:hover:bg-blue-950/50"
                >
                  • {example}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export default PromptComposer;
