import { memo } from 'react';
import ZoomControls from '../ZoomControls';

const ICON_COLOR_MAP = {
  blue: 'bg-blue-100 dark:bg-blue-900/50 text-blue-600 dark:text-blue-400',
  purple: 'bg-purple-100 dark:bg-purple-900/50 text-purple-600 dark:text-purple-400',
  orange: 'bg-orange-100 dark:bg-orange-900/50 text-orange-600 dark:text-orange-400',
  indigo: 'bg-indigo-100 dark:bg-indigo-900/50 text-indigo-600 dark:text-indigo-400',
  emerald: 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-600 dark:text-emerald-400',
};

const PageHeader = memo(function PageHeader({
  title,
  subtitle,
  icon: Icon,
  iconColor = 'blue',
  actions = null,
  showZoom = false,
}) {
  const iconStyle = ICON_COLOR_MAP[iconColor] || ICON_COLOR_MAP.blue;

  return (
    <div className="flex flex-wrap justify-between items-start sm:items-center gap-3">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 dark:text-white flex items-center gap-2.5">
          {Icon && (
            <div className={`p-2 rounded-xl ${iconStyle}`}>
              <Icon className="h-5 w-5" />
            </div>
          )}
          <span>{title}</span>
        </h1>
        {subtitle && (
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {subtitle}
          </p>
        )}
      </div>
      {(showZoom || actions) && (
        <div className="flex flex-wrap items-center gap-2.5">
          {showZoom && <ZoomControls />}
          {actions}
        </div>
      )}
    </div>
  );
});

export default PageHeader;
