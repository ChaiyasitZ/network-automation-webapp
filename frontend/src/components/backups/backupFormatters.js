export const formatFileSize = (bytes) => {
  if (!bytes || bytes === 0) return '0 B';
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${Math.round((bytes / Math.pow(1024, i)) * 100) / 100} ${sizes[i]}`;
};

export const formatDate = (dateValue) => {
  if (!dateValue) {
    return 'No date available';
  }

  try {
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

export const getBackupTypeLabel = (type) => {
  const labels = {
    manual: 'Manual',
    pre_change: 'Pre-Change',
    auto: 'Auto',
    scheduled: 'Scheduled',
  };
  return labels[type] || type || 'Manual';
};

export const getBackupTypeBadge = (type) => {
  const styles = {
    manual: 'bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-300',
    pre_change: 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300',
    auto: 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300',
    scheduled: 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300',
  };
  return styles[type] || 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-300';
};
