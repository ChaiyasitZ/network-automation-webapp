import { useState, useEffect, useMemo, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  ShieldCheck,
  RefreshCw,
  Search,
  ChevronRight,
  AlertTriangle,
} from 'lucide-react';
import PageLoader from '../components/PageLoader';
import VirtualizedCodeViewer from '../components/VirtualizedCodeViewer';
import { PageHeader, StatusBadge, DataTable } from '../components/ui';
import { useAuditLogsQuery } from '../hooks/useApiQueries';
import { useLanguage } from '../i18n/languageContextValue';

function AuditLogs() {
  const { t } = useLanguage();
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [expandedRows, setExpandedRows] = useState({});
  const [sortConfig, setSortConfig] = useState({ key: 'created_at', direction: 'desc' });
  const limit = 50;

  const {
    data,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
  } = useAuditLogsQuery({ status: statusFilter, limit, offset });

  useEffect(() => {
    if (isError) {
      console.error('Error fetching audit logs:', error);
      toast.error(error?.response?.data?.message || 'Failed to load audit logs');
    }
  }, [isError, error]);

  const logs = useMemo(() => data?.logs || [], [data?.logs]);
  const total = data?.total ?? 0;
  const tableReady = data?.tableReady !== false;
  const initialLoad = isLoading;
  const loading = isFetching;

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((log) => (
      (log.action || '').toLowerCase().includes(q) ||
      (log.summary || '').toLowerCase().includes(q) ||
      (log.device_name || '').toLowerCase().includes(q) ||
      (log.device_ip || '').toLowerCase().includes(q) ||
      (log.actor_name || '').toLowerCase().includes(q) ||
      (log.actor_email || '').toLowerCase().includes(q) ||
      (log.request_id || '').toLowerCase().includes(q) ||
      (log.resource_type || '').toLowerCase().includes(q)
    ));
  }, [logs, searchQuery]);

  const sortedLogs = useMemo(() => {
    const items = [...filteredLogs];
    const { key, direction } = sortConfig;
    const multiplier = direction === 'asc' ? 1 : -1;

    items.sort((a, b) => {
      if (key === 'created_at') {
        const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
        return (tA - tB) * multiplier;
      }
      const valA =
        key === 'device_name'
          ? (a.device_name || a.device_ip || '')
          : (a[key] || '');
      const valB =
        key === 'device_name'
          ? (b.device_name || b.device_ip || '')
          : (b[key] || '');
      return String(valA).localeCompare(String(valB)) * multiplier;
    });

    return items;
  }, [filteredLogs, sortConfig]);

  const handleSort = useCallback((key) => {
    setSortConfig((prev) =>
      prev.key === key
        ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' }
    );
  }, []);

  const toggleExpand = useCallback((id) => {
    setExpandedRows((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }, []);

  const columns = useMemo(
    () => [
      {
        key: 'expand',
        header: '',
        headerClassName: 'w-10',
        className: 'w-10 align-top',
        render: (log) => {
          const isExpanded = Boolean(expandedRows[log.id]);
          return (
            <button
              type="button"
              onClick={() => toggleExpand(log.id)}
              aria-label={isExpanded ? 'Collapse details' : 'Expand details'}
              aria-expanded={isExpanded}
              className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <ChevronRight
                className={`h-4 w-4 transition-transform duration-200 ${
                  isExpanded ? 'rotate-90' : ''
                }`}
              />
            </button>
          );
        },
      },
      {
        key: 'created_at',
        header: 'Time',
        sortable: true,
        className: 'whitespace-nowrap text-xs text-gray-500 dark:text-gray-400 tabular-nums align-top',
        render: (log) => (log.created_at ? new Date(log.created_at).toLocaleString() : '-'),
      },
      {
        key: 'action',
        header: 'Action & Summary',
        sortable: true,
        className: 'min-w-[240px] max-w-md align-top',
        render: (log) => (
          <div className="min-w-0">
            <div className="font-mono text-xs font-semibold text-gray-900 dark:text-white">
              {log.action}
            </div>
            {log.summary && (
              <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300 break-words">
                {log.summary}
              </p>
            )}
          </div>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        className: 'whitespace-nowrap align-top',
        render: (log) => <StatusBadge status={log.status} size="sm" dot />,
      },
      {
        key: 'device_name',
        header: 'Device',
        sortable: true,
        className: 'whitespace-nowrap text-xs align-top',
        render: (log) =>
          log.device_name || log.device_ip ? (
            <span className="text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 px-2 py-0.5 rounded font-mono">
              {log.device_name || log.device_ip}
              {log.device_name && log.device_ip ? ` (${log.device_ip})` : ''}
            </span>
          ) : (
            <span className="text-gray-400">-</span>
          ),
      },
      {
        key: 'actor_name',
        header: 'Actor',
        sortable: true,
        className: 'whitespace-nowrap text-xs align-top',
        render: (log) =>
          log.actor_name || log.actor_email ? (
            <div className="min-w-0">
              <div className="font-medium text-gray-800 dark:text-gray-200 truncate max-w-[160px]">
                {log.actor_name || log.actor_email}
              </div>
              {log.actor_role && (
                <span className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  {log.actor_role}
                </span>
              )}
            </div>
          ) : (
            <span className="text-gray-400">System</span>
          ),
      },
      {
        key: 'ip_address',
        header: 'Client IP',
        sortable: true,
        align: 'right',
        className: 'whitespace-nowrap font-mono text-xs text-gray-500 dark:text-gray-400 tabular-nums align-top',
        render: (log) => log.ip_address || '-',
      },
    ],
    [expandedRows, toggleExpand]
  );

  const renderExpandedRow = useCallback((log) => (
    <div className="ml-6 pl-4 border-l-2 border-gray-200 dark:border-gray-700 space-y-2 text-xs">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-gray-600 dark:text-gray-400">
        <span>
          <span className="font-medium">Resource:</span>{' '}
          <span className="font-mono">{log.resource_type || '-'}</span>
          {log.resource_id ? ` (${log.resource_id})` : ''}
        </span>
        {log.request_id && (
          <span>
            <span className="font-medium">Request ID:</span>{' '}
            <span className="font-mono">{log.request_id}</span>
          </span>
        )}
      </div>
      {log.details && Object.keys(log.details).length > 0 && (
        <VirtualizedCodeViewer
          text={JSON.stringify(log.details, null, 2)}
          syntaxHighlight={false}
          maxHeight={260}
          copyLabel="Copy JSON"
        />
      )}
    </div>
  ), []);

  if (initialLoad) {
    return <PageLoader message="Loading audit logs..." />;
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <PageHeader
        title={t('audit.title')}
        subtitle={t('audit.subtitle')}
        icon={ShieldCheck}
        iconColor="indigo"
        actions={
          <button
            type="button"
            onClick={() => refetch()}
            disabled={loading}
            className="btn btn-secondary btn-md"
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            {t('common.refresh')}
          </button>
        }
      />

      {/* Migration Banner when audit_logs table is not yet created */}
      {!tableReady && (
        <div className="bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-yellow-600 dark:text-yellow-400 shrink-0 mt-0.5" />
          <div className="text-sm text-yellow-800 dark:text-yellow-200">
            <p className="font-semibold">Audit logs table is not initialized in Supabase yet</p>
            <p className="mt-1 text-xs leading-relaxed">
              Run <code className="font-mono bg-yellow-100 dark:bg-yellow-900/60 px-1.5 py-0.5 rounded">backend/supabase/migration_package_b.sql</code> in
              Supabase Dashboard → SQL Editor to enable persistent audit logging and Pre-Change Auto-Backup tracking.
            </p>
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="card p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {['all', 'success', 'warning', 'failed', 'blocked'].map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => {
                  setStatusFilter(status);
                  setOffset(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors ${
                  statusFilter === status
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                }`}
              >
                {status}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter action, device, summary..."
              className="input pl-9 text-sm w-full"
            />
          </div>
        </div>
      </div>

      {/* Audit Logs DataTable */}
      <DataTable
        columns={columns}
        data={sortedLogs}
        rowKey="id"
        loading={loading && logs.length === 0}
        sortConfig={sortConfig}
        onSort={handleSort}
        expandedRowIds={expandedRows}
        renderExpandedRow={renderExpandedRow}
        dense
        emptyState={
          <div className="p-8 text-center text-gray-500 dark:text-gray-400">
            <ShieldCheck className="h-10 w-10 mx-auto mb-2 opacity-40" />
            <p className="text-sm font-medium">No audit events found</p>
            <p className="text-xs mt-1">
              {tableReady
                ? 'Actions such as deployments, dry-runs, backups, rollbacks, and SSH sessions will appear here.'
                : 'Initialize the audit_logs table in Supabase to start recording events.'}
            </p>
          </div>
        }
      />

      {/* Pagination Controls */}
      {total > limit && (
        <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400 px-1 tabular-nums">
          <span>
            Showing {offset + 1}–{Math.min(offset + logs.length, total)} of {total}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - limit))}
              className="btn btn-secondary btn-sm disabled:opacity-50"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={offset + limit >= total || loading}
              onClick={() => setOffset(offset + limit)}
              className="btn btn-secondary btn-sm disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default AuditLogs;
