import { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  ShieldCheck,
  RefreshCw,
  Search,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ShieldAlert
} from 'lucide-react';
import PageLoader from '../components/PageLoader';
import ZoomControls from '../components/ZoomControls';

const STATUS_BADGE = {
  success: 'badge-success',
  warning: 'badge-warning',
  failed: 'badge-danger',
  blocked: 'badge-warning'
};

function AuditLogs() {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [tableReady, setTableReady] = useState(true);
  const [loading, setLoading] = useState(false);
  const [initialLoad, setInitialLoad] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [expandedRows, setExpandedRows] = useState({});
  const limit = 50;

  const fetchAuditLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = { limit, offset };
      if (statusFilter !== 'all') {
        params.status = statusFilter;
      }

      const response = await axios.get('/audit-logs', { params });
      setLogs(response.data?.logs || []);
      setTotal(response.data?.total ?? 0);
      setTableReady(response.data?.tableReady !== false);
    } catch (error) {
      console.error('Error fetching audit logs:', error);
      toast.error(error.response?.data?.message || 'Failed to load audit logs');
    } finally {
      setLoading(false);
      setInitialLoad(false);
    }
  }, [limit, offset, statusFilter]);

  useEffect(() => {
    fetchAuditLogs();
  }, [fetchAuditLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((log) => (
      (log.action || '').toLowerCase().includes(q) ||
      (log.summary || '').toLowerCase().includes(q) ||
      (log.device_name || '').toLowerCase().includes(q) ||
      (log.device_ip || '').toLowerCase().includes(q) ||
      (log.request_id || '').toLowerCase().includes(q) ||
      (log.resource_type || '').toLowerCase().includes(q)
    ));
  }, [logs, searchQuery]);

  const toggleExpand = (id) => {
    setExpandedRows((prev) => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  const renderStatusIcon = (status) => {
    if (status === 'success') {
      return <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400 shrink-0" />;
    }
    if (status === 'warning') {
      return <AlertTriangle className="h-4 w-4 text-yellow-600 dark:text-yellow-400 shrink-0" />;
    }
    if (status === 'blocked') {
      return <ShieldAlert className="h-4 w-4 text-yellow-600 dark:text-yellow-400 shrink-0" />;
    }
    return <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />;
  };

  if (initialLoad) {
    return <PageLoader message="Loading audit logs..." />;
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <div className="p-1.5 bg-indigo-100 dark:bg-indigo-900/50 rounded-lg">
              <ShieldCheck className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />
            </div>
            Audit Logs
          </h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            Immutable record of device actions, configuration deployments, rollbacks, and auth events
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ZoomControls />
          <button
            onClick={fetchAuditLogs}
            disabled={loading}
            className="btn btn-secondary btn-md"
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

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
                    ? 'bg-primary-600 text-white'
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
              className="form-input pl-9 text-sm w-full"
            />
          </div>
        </div>
      </div>

      {/* Logs List */}
      <div className="card overflow-hidden">
        {filteredLogs.length === 0 ? (
          <div className="p-8 text-center text-gray-500 dark:text-gray-400">
            <ShieldCheck className="h-10 w-10 mx-auto mb-2 opacity-40" />
            <p className="text-sm font-medium">No audit events found</p>
            <p className="text-xs mt-1">
              {tableReady
                ? 'Actions such as deployments, dry-runs, backups, rollbacks, and SSH sessions will appear here.'
                : 'Initialize the audit_logs table in Supabase to start recording events.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-gray-200 dark:divide-gray-700">
            {filteredLogs.map((log) => {
              const isExpanded = !!expandedRows[log.id];
              return (
                <div key={log.id} className="p-4 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => toggleExpand(log.id)}
                      className="flex items-start gap-3 text-left flex-1 min-w-0"
                    >
                      <span className="mt-0.5 text-gray-400">
                        {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </span>
                      {renderStatusIcon(log.status)}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-gray-900 dark:text-white">
                            {log.action}
                          </span>
                          <span className={`badge ${STATUS_BADGE[log.status] || 'badge-info'} text-xs capitalize`}>
                            {log.status}
                          </span>
                          {(log.device_name || log.device_ip) && (
                            <span className="text-xs text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 px-2 py-0.5 rounded">
                              {log.device_name || log.device_ip}
                              {log.device_name && log.device_ip ? ` (${log.device_ip})` : ''}
                            </span>
                          )}
                        </div>
                        {log.summary && (
                          <p className="mt-1 text-sm text-gray-700 dark:text-gray-300 break-words">
                            {log.summary}
                          </p>
                        )}
                      </div>
                    </button>

                    <div className="text-right shrink-0 text-xs text-gray-500 dark:text-gray-400">
                      <div>{log.created_at ? new Date(log.created_at).toLocaleString() : '-'}</div>
                      {log.ip_address && (
                        <div className="font-mono mt-0.5">{log.ip_address}</div>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-3 ml-7 pl-4 border-l-2 border-gray-200 dark:border-gray-700 space-y-2 text-xs">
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
                        <pre className="bg-gray-900 text-gray-200 rounded p-3 overflow-x-auto font-mono text-xs">
                          {JSON.stringify(log.details, null, 2)}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination Controls */}
      {total > limit && (
        <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400 px-1">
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
