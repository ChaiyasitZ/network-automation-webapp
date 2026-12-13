import { memo } from 'react';
import { FileCode2 } from 'lucide-react';
import { useLanguage } from '../../i18n/languageContextValue';

/**
 * Deterministic Golden Config Template picker and parameter form.
 * Shared by both "Golden Template" (direct render) and "Template AI" (AI-extracted JSON) modes.
 */
const TemplateParamForm = memo(function TemplateParamForm({
  templates = [],
  selectedTemplate = null,
  onSelectTemplate,
  templateParams = {},
  onChangeParam,
  showFields = true,
}) {
  const { t } = useLanguage();

  return (
    <div className="space-y-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
      <div>
        <label
          htmlFor="golden-template-select"
          className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400 mb-1.5"
        >
          <FileCode2 className="h-3.5 w-3.5 text-blue-500" />
          <span>{t('configurations.goldenTemplateLabel')}</span>
        </label>
        <select
          id="golden-template-select"
          value={selectedTemplate?.id || ''}
          onChange={(e) => onSelectTemplate(e.target.value)}
          className="input text-sm"
        >
          {templates.map((tpl) => (
            <option key={tpl.id} value={tpl.id}>
              [{tpl.category}] {tpl.name}
            </option>
          ))}
        </select>
        {selectedTemplate?.description && (
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {selectedTemplate.description}
          </p>
        )}
      </div>

      {showFields && selectedTemplate && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200/80 dark:border-slate-800">
          {(selectedTemplate.fields || []).map((field) => {
            const inputId = `tpl-field-${field.key}`;
            return (
              <div
                key={field.key}
                className={
                  field.type === 'boolean'
                    ? 'sm:col-span-2 flex items-center gap-2 pt-1'
                    : ''
                }
              >
                {field.type === 'boolean' ? (
                  <label
                    htmlFor={inputId}
                    className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    <input
                      id={inputId}
                      type="checkbox"
                      checked={Boolean(templateParams[field.key])}
                      onChange={(e) => onChangeParam(field.key, e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                    />
                    <span>{field.label}</span>
                  </label>
                ) : (
                  <>
                    <label
                      htmlFor={inputId}
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      {field.label}
                      {field.required && <span className="text-rose-500 ml-0.5">*</span>}
                    </label>
                    {field.type === 'select' ? (
                      <select
                        id={inputId}
                        value={templateParams[field.key] ?? field.defaultValue ?? ''}
                        onChange={(e) => onChangeParam(field.key, e.target.value)}
                        className="input text-sm"
                      >
                        {(field.options || []).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={inputId}
                        type={field.type === 'number' ? 'number' : 'text'}
                        value={templateParams[field.key] ?? ''}
                        onChange={(e) => onChangeParam(field.key, e.target.value)}
                        placeholder={field.placeholder || ''}
                        min={field.min}
                        max={field.max}
                        required={Boolean(field.required)}
                        className="input text-sm font-mono"
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export default TemplateParamForm;
