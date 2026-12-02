import { memo, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

const VIRTUALIZE_THRESHOLD = 80;
const ROW_HEIGHT = 24;

function getCellStyle(cellType) {
  if (cellType === 'remove') return 'bg-red-950/40 text-red-300';
  if (cellType === 'add') return 'bg-green-950/40 text-green-300';
  if (cellType === 'empty') return 'bg-gray-950/70 text-gray-600';
  return 'text-gray-400';
}

function getCellPrefix(cellType) {
  if (cellType === 'remove') return '-';
  if (cellType === 'add') return '+';
  return ' ';
}

const SideBySideDiffViewer = memo(function SideBySideDiffViewer({
  rows = [],
  leftTitle = 'Current / Baseline',
  rightTitle = 'Proposed / Target',
  maxHeight = 340,
  emptyMessage = 'No differences detected.',
  defaultOnlyChanges = false,
}) {
  const parentRef = useRef(null);
  const [onlyChanges, setOnlyChanges] = useState(defaultOnlyChanges);

  const summary = useMemo(() => {
    let added = 0;
    let removed = 0;
    let unchanged = 0;
    for (const row of rows) {
      if (row.type === 'unchanged') {
        unchanged++;
      } else {
        if (row.leftType === 'remove') removed++;
        if (row.rightType === 'add') added++;
      }
    }
    return { added, removed, unchanged };
  }, [rows]);

  const visibleRows = useMemo(
    () => (onlyChanges ? rows.filter((row) => row.type !== 'unchanged') : rows),
    [rows, onlyChanges]
  );

  const shouldVirtualize = visibleRows.length > VIRTUALIZE_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? visibleRows.length : 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    initialRect: { width: 900, height: maxHeight },
  });

  const renderSplitRow = (row) => (
    <div className="grid grid-cols-1 md:grid-cols-2 border-b border-gray-800/60 font-mono text-xs leading-6">
      {/* Left Cell */}
      <div
        className={`flex items-center px-2 min-w-0 ${getCellStyle(row.leftType)}`}
        title={row.leftText || undefined}
      >
        <span className="select-none w-9 pr-2 text-right text-gray-600 tabular-nums shrink-0">
          {row.leftLineNo ?? ''}
        </span>
        <span className="select-none w-4 font-bold shrink-0 text-center">
          {getCellPrefix(row.leftType)}
        </span>
        <span className="truncate whitespace-pre flex-1 min-w-0">
          {row.leftText || ' '}
        </span>
      </div>

      {/* Right Cell */}
      <div
        className={`flex items-center px-2 min-w-0 md:border-l border-gray-800 ${getCellStyle(row.rightType)}`}
        title={row.rightText || undefined}
      >
        <span className="select-none w-9 pr-2 text-right text-gray-600 tabular-nums shrink-0">
          {row.rightLineNo ?? ''}
        </span>
        <span className="select-none w-4 font-bold shrink-0 text-center">
          {getCellPrefix(row.rightType)}
        </span>
        <span className="truncate whitespace-pre flex-1 min-w-0">
          {row.rightText || ' '}
        </span>
      </div>
    </div>
  );

  return (
    <div className="bg-gray-900 rounded-lg border border-gray-800 overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-gray-950/70 border-b border-gray-800 text-[11px] text-gray-400">
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
          <span>
            {visibleRows.length} {visibleRows.length === 1 ? 'row' : 'rows'}
            {shouldVirtualize ? ' • virtualized' : ''}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-green-950/60 text-green-300">
            +{summary.added}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-red-950/60 text-red-300">
            -{summary.removed}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-gray-800 text-gray-300">
            ={summary.unchanged}
          </span>
        </div>

        <button
          type="button"
          aria-pressed={onlyChanges}
          onClick={() => setOnlyChanges((prev) => !prev)}
          className={`px-2 py-0.5 rounded font-medium transition-colors ${
            onlyChanges
              ? 'bg-blue-600 text-white'
              : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
          }`}
        >
          Changes only
        </button>
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-1 md:grid-cols-2 bg-gray-950 border-b border-gray-800 text-xs font-medium text-gray-300">
        <div className="px-3 py-1.5 truncate">{leftTitle}</div>
        <div className="px-3 py-1.5 md:border-l border-gray-800 truncate">{rightTitle}</div>
      </div>

      {/* Diff Rows */}
      {visibleRows.length === 0 ? (
        <div className="p-4 text-xs font-mono text-gray-400 text-center">
          {onlyChanges && rows.length > 0
            ? 'No changes found between the two configurations.'
            : emptyMessage}
        </div>
      ) : shouldVirtualize ? (
        <div
          ref={parentRef}
          style={{ maxHeight }}
          className="overflow-auto code-scrollbar"
          data-testid="sbs-virtualized-scroll"
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = visibleRows[virtualRow.index];
              return (
                <div
                  key={virtualRow.index}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  {renderSplitRow(row)}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          style={{ maxHeight }}
          className="overflow-auto code-scrollbar"
          data-testid="sbs-plain-scroll"
        >
          {visibleRows.map((row, idx) => (
            <div key={idx}>{renderSplitRow(row)}</div>
          ))}
        </div>
      )}
    </div>
  );
});

export default SideBySideDiffViewer;
