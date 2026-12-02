import { memo, useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { CopyIcon, CheckIcon } from 'lucide-react';
import toast from 'react-hot-toast';
import { tokenizeCiscoLine } from '../utils/ciscoSyntax';

const VIRTUALIZE_THRESHOLD = 80;
const ROW_HEIGHT = 22;

function getRowColorClass(type, syntaxHighlight) {
  if (type === 'add') return 'text-green-400 bg-green-950/40';
  if (type === 'remove') return 'text-red-400 bg-red-950/40';
  if (type === 'unchanged') return 'text-gray-400';
  return syntaxHighlight ? 'text-gray-200' : 'text-green-400';
}

const VirtualizedCodeViewer = memo(function VirtualizedCodeViewer({
  text = '',
  diffLines = null,
  maxHeight = 320,
  emptyMessage = 'No content available',
  showLineNumbers = true,
  showCopy = true,
  copyLabel = 'Copy',
  syntaxHighlight = true,
  showLineCopy = true,
}) {
  const parentRef = useRef(null);
  const copyTimerRef = useRef(null);
  const lineCopyTimerRef = useRef(null);
  const [copied, setCopied] = useState(false);
  const [copiedLineIndex, setCopiedLineIndex] = useState(null);

  const isDiffMode = Array.isArray(diffLines);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      if (lineCopyTimerRef.current) {
        clearTimeout(lineCopyTimerRef.current);
      }
    };
  }, []);

  const rows = useMemo(() => {
    if (isDiffMode) {
      return diffLines.map((line, index) => ({
        index,
        type: line.type || 'unchanged',
        symbol: line.symbol ?? ' ',
        text: line.text ?? '',
      }));
    }
    const raw = typeof text === 'string' ? text : '';
    if (!raw) return [];
    return raw.split(/\r?\n/).map((line, index) => ({
      index,
      type: 'plain',
      symbol: '',
      text: line,
    }));
  }, [isDiffMode, diffLines, text]);

  const shouldVirtualize = rows.length > VIRTUALIZE_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    initialRect: { width: 800, height: maxHeight },
  });

  const handleCopy = useCallback(async () => {
    const contentToCopy = isDiffMode
      ? rows.map((r) => `${r.symbol} ${r.text}`).join('\n')
      : rows.map((r) => r.text).join('\n');

    if (!contentToCopy) return;
    try {
      await navigator.clipboard.writeText(contentToCopy);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
      toast.success('Copied to clipboard');
    } catch {
      toast.error('Unable to copy to clipboard');
    }
  }, [isDiffMode, rows]);

  const handleCopyLine = useCallback(async (row) => {
    if (!row?.text) return;
    try {
      await navigator.clipboard.writeText(row.text);
      setCopiedLineIndex(row.index);
      if (lineCopyTimerRef.current) clearTimeout(lineCopyTimerRef.current);
      lineCopyTimerRef.current = setTimeout(() => setCopiedLineIndex(null), 1500);
      toast.success(`Copied line ${row.index + 1}`);
    } catch {
      toast.error('Unable to copy line');
    }
  }, []);

  if (rows.length === 0) {
    return (
      <div className="bg-gray-900 rounded-lg p-3 font-mono text-xs text-gray-400">
        {emptyMessage}
      </div>
    );
  }

  const renderLineContent = (lineText) => {
    if (!lineText) return ' ';
    if (isDiffMode || !syntaxHighlight) {
      return lineText;
    }
    const tokens = tokenizeCiscoLine(lineText);
    return tokens.map((token, idx) =>
      token.className ? (
        <span key={idx} className={token.className}>
          {token.text}
        </span>
      ) : (
        token.text
      )
    );
  };

  const renderRowInner = (row) => (
    <>
      {showLineNumbers && (
        <span className="select-none w-9 pr-2 text-right text-gray-600 tabular-nums shrink-0">
          {row.index + 1}
        </span>
      )}
      {isDiffMode && (
        <span className="select-none mr-2 font-bold shrink-0">{row.symbol || ' '}</span>
      )}
      <span data-code-line="true" className="flex-1 min-w-0">
        {renderLineContent(row.text)}
      </span>
      {showLineCopy && row.text.trim() && (
        <button
          type="button"
          onClick={() => handleCopyLine(row)}
          aria-label={`Copy line ${row.index + 1}`}
          title={`Copy line ${row.index + 1}`}
          className="ml-2 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-gray-500 hover:text-gray-200 px-1 shrink-0 rounded"
        >
          {copiedLineIndex === row.index ? (
            <CheckIcon className="h-3 w-3 text-green-400" />
          ) : (
            <CopyIcon className="h-3 w-3" />
          )}
        </button>
      )}
    </>
  );

  return (
    <div className="bg-gray-900 rounded-lg border border-gray-800 overflow-hidden">
      {/* Compact toolbar */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-gray-950/60 border-b border-gray-800 text-[11px] text-gray-400">
        <span className="font-mono tabular-nums">
          {rows.length} {rows.length === 1 ? 'line' : 'lines'}
          {shouldVirtualize ? ' • virtualized' : ''}
        </span>
        {showCopy && (
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 text-gray-300 hover:text-white transition-colors px-1.5 py-0.5 rounded hover:bg-gray-800"
            title="Copy configuration to clipboard"
          >
            {copied ? (
              <>
                <CheckIcon className="h-3 w-3 text-green-400" />
                <span className="text-green-400">Copied</span>
              </>
            ) : (
              <>
                <CopyIcon className="h-3 w-3" />
                <span>{copyLabel}</span>
              </>
            )}
          </button>
        )}
      </div>

      {shouldVirtualize ? (
        <div
          ref={parentRef}
          style={{ maxHeight }}
          className="p-2 overflow-auto font-mono text-xs leading-relaxed code-scrollbar"
          data-testid="virtualized-code-scroll"
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              minWidth: 'max-content',
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index];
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
                  className={`group px-1.5 whitespace-pre flex items-center ${getRowColorClass(row.type, syntaxHighlight)}`}
                >
                  {renderRowInner(row)}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          style={{ maxHeight }}
          className="p-3 overflow-auto font-mono text-xs leading-relaxed code-scrollbar"
          data-testid="plain-code-scroll"
        >
          {rows.map((row) => (
            <div
              key={row.index}
              className={`group px-1.5 whitespace-pre flex items-center ${getRowColorClass(row.type, syntaxHighlight)}`}
            >
              {renderRowInner(row)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export default VirtualizedCodeViewer;
