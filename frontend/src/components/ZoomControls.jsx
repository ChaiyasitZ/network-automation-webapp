import { ZoomInIcon, ZoomOutIcon } from 'lucide-react';
import { useZoom } from '../hooks/useZoom';

function ZoomControls() {
  const { zoom, zoomIn, zoomOut, resetZoom, canZoomIn, canZoomOut } = useZoom();

  return (
    <div className="flex items-center gap-1 mr-2">
      <button
        type="button"
        onClick={zoomOut}
        disabled={!canZoomOut}
        className="p-1.5 rounded-lg border border-gray-300 dark:border-gray-600 
                   hover:bg-gray-100 dark:hover:bg-gray-700 
                   disabled:opacity-40 disabled:cursor-not-allowed
                   text-gray-600 dark:text-gray-400 transition-colors"
        title="Zoom Out"
        aria-label="Zoom out"
      >
        <ZoomOutIcon className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={resetZoom}
        disabled={zoom === 100}
        className="text-xs font-medium text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 disabled:hover:text-gray-500 min-w-[40px] text-center tabular-nums rounded py-1 transition-colors"
        title="Reset zoom to 100%"
        aria-label="Reset zoom to 100%"
      >
        {zoom}%
      </button>
      <button
        type="button"
        onClick={zoomIn}
        disabled={!canZoomIn}
        className="p-1.5 rounded-lg border border-gray-300 dark:border-gray-600 
                   hover:bg-gray-100 dark:hover:bg-gray-700 
                   disabled:opacity-40 disabled:cursor-not-allowed
                   text-gray-600 dark:text-gray-400 transition-colors"
        title="Zoom In"
        aria-label="Zoom in"
      >
        <ZoomInIcon className="h-4 w-4" />
      </button>
    </div>
  );
}

export default ZoomControls;
