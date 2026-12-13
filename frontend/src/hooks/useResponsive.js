import { useState, useEffect, useCallback, useMemo } from 'react';

function getBucketFromHeight() {
  if (typeof window === 'undefined') return 'desktop';
  const h = window.innerHeight;
  if (h <= 800) return 'notebook';
  if (h <= 1100) return 'desktop';
  return 'large';
}

/**
 * Hook to get responsive values based on viewport height buckets.
 * Uses matchMedia listeners so resizing only re-renders on breakpoint transitions.
 */
export function useResponsive() {
  const [deviceType, setDeviceType] = useState(getBucketFromHeight);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;

    const mqNotebook = window.matchMedia('(max-height: 800px)');
    const mqDesktop = window.matchMedia('(max-height: 1100px)');

    const updateBucket = () => {
      const next = mqNotebook.matches ? 'notebook' : mqDesktop.matches ? 'desktop' : 'large';
      setDeviceType((prev) => (prev === next ? prev : next));
    };

    mqNotebook.addEventListener('change', updateBucket);
    mqDesktop.addEventListener('change', updateBucket);

    return () => {
      mqNotebook.removeEventListener('change', updateBucket);
      mqDesktop.removeEventListener('change', updateBucket);
    };
  }, []);

  // Get items per page tuned for 10-30+ device fleets (avoids 3-row pagination on 125%-scaled Windows laptops)
  const getItemsPerPage = useCallback((type = 'default') => {
    const itemsConfig = {
      list: {
        notebook: 10,
        desktop: 12,
        large: 15,
      },
      grid: {
        notebook: 9,
        desktop: 12,
        large: 15,
      },
      dashboard: {
        notebook: 12,
        desktop: 16,
        large: 24,
      },
      default: {
        notebook: 10,
        desktop: 12,
        large: 15,
      }
    };

    return itemsConfig[type]?.[deviceType] || itemsConfig.default[deviceType];
  }, [deviceType]);

  // Get spacing classes based on screen size
  const getSpacing = useCallback(() => ({
    gap: deviceType === 'notebook' ? 'gap-1' : deviceType === 'desktop' ? 'gap-1.5' : 'gap-2',
    padding: deviceType === 'notebook' ? 'p-2' : deviceType === 'desktop' ? 'p-3' : 'p-4',
    margin: deviceType === 'notebook' ? 'space-y-3' : deviceType === 'desktop' ? 'space-y-4' : 'space-y-5',
  }), [deviceType]);

  // Get form-specific responsive values
  const getFormStyles = useCallback(() => ({
    inputSize: 'input',
    inputPadding: deviceType === 'notebook' ? 'px-2 py-1.5' : deviceType === 'desktop' ? 'px-3 py-2' : 'px-4 py-2.5',
    buttonSize: deviceType === 'notebook' ? 'btn-sm' : 'btn-md',
    labelSize: deviceType === 'notebook' ? 'text-xs' : 'text-sm',
    formGap: deviceType === 'notebook' ? 'space-y-2' : deviceType === 'desktop' ? 'space-y-3' : 'space-y-4',
    gridGap: deviceType === 'notebook' ? 'gap-2' : deviceType === 'desktop' ? 'gap-3' : 'gap-4',
    modalWidth: deviceType === 'notebook' ? 'max-w-md' : deviceType === 'desktop' ? 'max-w-lg' : 'max-w-xl',
    modalPadding: deviceType === 'notebook' ? 'p-4' : deviceType === 'desktop' ? 'p-5' : 'p-6',
    textareaRows: deviceType === 'notebook' ? 2 : deviceType === 'desktop' ? 3 : 4,
  }), [deviceType]);

  return useMemo(() => ({
    deviceType,
    getItemsPerPage,
    getSpacing,
    getFormStyles,
    isNotebook: deviceType === 'notebook',
    isDesktop: deviceType === 'desktop',
    isLarge: deviceType === 'large',
  }), [deviceType, getItemsPerPage, getSpacing, getFormStyles]);
}

export default useResponsive;
