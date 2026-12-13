import { Fragment, memo } from 'react';
import { Menu, MenuButton, MenuItems, MenuItem } from '@headlessui/react';
import { MoreVertical } from 'lucide-react';

/**
 * Accessible overflow action menu built on Headless UI v2.
 * Uses portal anchoring so menus are never clipped by card hover transforms or overflow containers,
 * and keeps destructive actions (Delete, Clear All) calm and separated from primary workflows.
 */
const ActionMenu = memo(function ActionMenu({
  items = [],
  label = 'More actions',
  buttonLabel = null,
  buttonClassName = '',
  size = 'sm',
  anchor = 'bottom end',
}) {
  const visibleItems = items.filter((item) => item && !item.hidden);
  if (visibleItems.length === 0) return null;

  const sizeClass = size === 'md' ? 'btn-md' : 'btn-sm';

  return (
    <Menu as="div" className="relative inline-block text-left">
      <MenuButton
        type="button"
        aria-label={label}
        title={label}
        className={
          buttonLabel
            ? `btn btn-secondary ${sizeClass} ${buttonClassName}`.trim()
            : `inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${
                size === 'md' ? 'h-9 w-9' : 'h-8 w-8'
              } ${buttonClassName}`.trim()
        }
      >
        <MoreVertical className="h-4 w-4 shrink-0" />
        {buttonLabel && <span className="ml-1.5">{buttonLabel}</span>}
      </MenuButton>

      <MenuItems
        transition
        anchor={anchor}
        className="z-50 mt-1.5 min-w-[11.5rem] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/90 shadow-xl ring-1 ring-black/5 dark:ring-white/5 p-1.5 focus:outline-none origin-top-right transition duration-150 ease-out data-[closed]:scale-95 data-[closed]:opacity-0"
      >
        {visibleItems.map((item, idx) => {
          const Icon = item.icon;
          const isDanger = item.variant === 'danger';
          const isWarning = item.variant === 'warning';

          return (
            <Fragment key={item.key || item.label}>
              {item.dividerBefore && idx > 0 && (
                <div
                  role="separator"
                  className="my-1 border-t border-slate-100 dark:border-slate-800"
                />
              )}
              <MenuItem disabled={item.disabled}>
                {({ focus, disabled }) => (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={item.onClick}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-left transition-colors ${
                      disabled
                        ? 'opacity-45 cursor-not-allowed text-slate-400 dark:text-slate-500'
                        : isDanger
                          ? focus
                            ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                            : 'text-rose-600 dark:text-rose-400'
                          : isWarning
                            ? focus
                              ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                              : 'text-amber-700 dark:text-amber-400'
                            : focus
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                              : 'text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {Icon && (
                      <Icon
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isDanger
                            ? 'text-rose-500 dark:text-rose-400'
                            : isWarning
                              ? 'text-amber-500 dark:text-amber-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      />
                    )}
                    <span className="truncate">{item.label}</span>
                  </button>
                )}
              </MenuItem>
            </Fragment>
          );
        })}
      </MenuItems>
    </Menu>
  );
});

export default ActionMenu;
