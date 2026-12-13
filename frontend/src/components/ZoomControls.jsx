import { ZoomInIcon, ZoomOutIcon } from 'lucide-react';
import { useZoom } from '../hooks/useZoom';

function ZoomControls() {
  const { zoom, zoomIn, zoomOut, resetZoom, canZoomIn, canZoomOut } = useZoom();

  return (
    <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 p-0.5">
      <button
        type="button"
        onClick={zoomOut}
        disabled={!canZoomOut}
        className="p-1 rounded-md hover:bg-white dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-600 dark:text-slate-300 transition-colors"
        title="Zoom Out"
        aria-label="Zoom out"
      >
        <ZoomOutIcon className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={resetZoom}
        disabled={zoom === 100}
        className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white disabled:hover:text-slate-600 dark:disabled:hover:text-slate-300 min-w-[38px] text-center tabular-nums rounded py-0.5 transition-colors"
        title="Reset zoom to 100%"
        aria-label="Reset zoom to 100%"
      >
        {zoom}%
      </button>
      <button
        type="button"
        onClick={zoomIn}
        disabled={!canZoomIn}
        className="p-1 rounded-md hover:bg-white dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-600 dark:text-slate-300 transition-colors"
        title="Zoom In"
        aria-label="Zoom in"
      >
        <ZoomInIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default ZoomControls;
