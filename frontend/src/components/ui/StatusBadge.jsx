import { memo } from 'react';

const VARIANT_CONFIG = {
  success: { badge: 'badge-success', dot: 'bg-green-500' },
  danger: { badge: 'badge-danger', dot: 'bg-red-500' },
  warning: { badge: 'badge-warning', dot: 'bg-amber-500' },
  info: { badge: 'badge-info', dot: 'bg-blue-500' },
  orange: { badge: 'badge-orange', dot: 'bg-orange-500' },
  purple: { badge: 'badge-purple', dot: 'bg-purple-500' },
  cyan: { badge: 'badge-cyan', dot: 'bg-cyan-500' },
  gray: { badge: 'badge-gray', dot: 'bg-gray-400' },
};

const STATUS_TO_VARIANT = {
  active: 'success',
  connected: 'success',
  deployed: 'success',
  success: 'success',
  inactive: 'danger',
  error: 'danger',
  failed: 'danger',
  disconnected: 'danger',
  maintenance: 'warning',
  warning: 'warning',
  blocked: 'warning',
  rolled_back: 'warning',
  checking: 'warning',
  generated: 'info',
  manual: 'info',
  info: 'info',
  pre_change: 'orange',
  auto: 'purple',
  scheduled: 'purple',
};

const SIZE_CLASSES = {
  sm: 'badge-sm',
  md: '',
  lg: 'badge-lg',
};

function formatStatusLabel(status) {
  if (!status) return 'Unknown';
  const normalized = String(status).toLowerCase();
  if (normalized === 'rolled_back') return 'Rolled Back';
  if (normalized === 'pre_change') return 'Pre-Change';
  return normalized
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

const StatusBadge = memo(function StatusBadge({
  status,
  label,
  variant,
  size = 'md',
  dot = false,
  icon = null,
  className = '',
}) {
  const normalizedStatus = status ? String(status).toLowerCase() : '';
  const resolvedVariant =
    variant && VARIANT_CONFIG[variant]
      ? variant
      : STATUS_TO_VARIANT[normalizedStatus] || 'gray';
  const style = VARIANT_CONFIG[resolvedVariant];
  const sizeClass = SIZE_CLASSES[size] || '';
  const displayLabel = label ?? formatStatusLabel(status);

  return (
    <span className={`${style.badge} ${sizeClass} gap-1.5 ${className}`.trim()}>
      {dot && (
        <span
          className={`h-1.5 w-1.5 rounded-full flex-shrink-0 ${style.dot}`}
          aria-hidden="true"
        />
      )}
      {icon && <span className="inline-flex shrink-0">{icon}</span>}
      <span>{displayLabel}</span>
    </span>
  );
});

export default StatusBadge;
