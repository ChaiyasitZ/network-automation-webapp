import { Fragment, memo } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

const ALIGN_CLASSES = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
};

const DataTable = memo(function DataTable({
  columns = [],
  data = [],
  rowKey = 'id',
  loading = false,
  emptyState = null,
  sortConfig = null,
  onSort = null,
  expandedRowIds = null,
  renderExpandedRow = null,
  dense = false,
}) {
  const cellPadding = dense ? 'px-3 py-2.5' : 'px-4 py-3.5';
  const headerPadding = dense ? 'px-3 py-2.5' : 'px-4 py-3';

  const getRowId = (row, index) => {
    if (typeof rowKey === 'function') return rowKey(row, index);
    return row?.[rowKey] ?? row?._id ?? index;
  };

  const isRowExpanded = (id) => {
    if (!expandedRowIds) return false;
    if (expandedRowIds instanceof Set) return expandedRowIds.has(id);
    return Boolean(expandedRowIds[id]);
  };

  if (loading && data.length === 0) {
    return (
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-gray-800/70">
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    className={`${headerPadding} text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 ${ALIGN_CLASSES[col.align || 'left']} ${col.headerClassName || ''}`}
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700 bg-white dark:bg-gray-800">
              {[0, 1, 2, 3, 4].map((rowIdx) => (
                <tr key={rowIdx} className="animate-pulse">
                  {columns.map((col) => (
                    <td key={col.key} className={cellPadding}>
                      <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-3/4" />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (!loading && data.length === 0) {
    return (
      <div className="card overflow-hidden">
        {emptyState || (
          <div className="p-8 text-center text-sm text-gray-500 dark:text-gray-400">
            No records available
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto custom-scrollbar">
        <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
          <thead className="bg-gray-50 dark:bg-gray-800/70">
            <tr>
              {columns.map((col) => {
                const alignClass = ALIGN_CLASSES[col.align || 'left'];
                const isSorted = sortConfig?.key === col.key;
                const ariaSort = col.sortable
                  ? isSorted
                    ? sortConfig.direction === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none'
                  : undefined;

                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={ariaSort}
                    className={`${headerPadding} text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 ${alignClass} ${col.headerClassName || ''}`}
                  >
                    {col.sortable && onSort ? (
                      <button
                        type="button"
                        onClick={() => onSort(col.key)}
                        className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider hover:text-gray-800 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded px-1 -mx-1 transition-colors"
                      >
                        <span>{col.header}</span>
                        {isSorted ? (
                          sortConfig.direction === 'asc' ? (
                            <ArrowUp className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3.5 w-3.5 opacity-50" />
                        )}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700 bg-white dark:bg-gray-800">
            {data.map((row, idx) => {
              const id = getRowId(row, idx);
              const expanded = isRowExpanded(id);

              return (
                <Fragment key={id}>
                  <tr className="hover:bg-gray-50/80 dark:hover:bg-gray-700/40 transition-colors">
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        className={`${cellPadding} text-sm ${ALIGN_CLASSES[col.align || 'left']} ${col.className || ''}`}
                      >
                        {col.render ? col.render(row, idx) : row?.[col.key]}
                      </td>
                    ))}
                  </tr>
                  {expanded && renderExpandedRow && (
                    <tr className="bg-gray-50/70 dark:bg-gray-900/40">
                      <td colSpan={columns.length} className={cellPadding}>
                        <div className="animate-panel-reveal">
                          {renderExpandedRow(row)}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
});

export default DataTable;
