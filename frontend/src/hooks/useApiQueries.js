import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { queryKeys } from '../lib/queryClient';

export function useHealthStatusQuery() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: async () => {
      try {
        const response = await axios.get('/health');
        if (response.data?.success) {
          return {
            backend: 'connected',
            database: 'connected',
            version: response.data.version || '2.0.0',
          };
        }
        return {
          backend: 'connected',
          database: 'error',
          version: response.data?.version || '2.0.0',
        };
      } catch {
        return {
          backend: 'error',
          database: 'error',
          version: null,
        };
      }
    },
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    retry: 0,
  });
}

export function useDevicesQuery({ status, refetchInterval = false, enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.devices(status || 'all'),
    queryFn: async () => {
      const params = status ? { status } : undefined;
      const response = await axios.get('/devices', params ? { params } : undefined);
      return response.data?.devices || [];
    },
    refetchInterval,
    refetchIntervalInBackground: false,
    enabled,
  });
}

export function useDeviceStatsQuery() {
  return useQuery({
    queryKey: queryKeys.deviceStats,
    queryFn: async () => {
      try {
        const response = await axios.get('/devices/stats/summary');
        return response.data?.stats || {};
      } catch {
        return {};
      }
    },
  });
}

export function useConfigurationHistoryQuery({ filter = 'all', limit } = {}) {
  return useQuery({
    queryKey: queryKeys.configurations(filter, limit),
    queryFn: async () => {
      const params = {};
      if (filter && filter !== 'all') params.status = filter;
      if (limit) params.limit = limit;
      const response = await axios.get('/configurations/history', { params });
      return {
        configurations: response.data?.configurations || [],
        total: response.data?.total ?? 0,
      };
    },
  });
}

export function useBackupsQuery({ device_id, backup_type, limit = 50 } = {}) {
  const normalizedType = backup_type && backup_type !== 'all' ? backup_type : undefined;
  const normalizedDevice = device_id || undefined;

  return useQuery({
    queryKey: queryKeys.backups({
      device_id: normalizedDevice || '',
      backup_type: normalizedType || 'all',
      limit,
    }),
    queryFn: async () => {
      const response = await axios.get('/backups', {
        params: {
          device_id: normalizedDevice,
          backup_type: normalizedType,
          limit,
        },
      });
      const backupsData = response.data?.backups || response.data || [];
      const list = Array.isArray(backupsData) ? backupsData : [];
      return {
        backups: list,
        pagination: response.data?.pagination || null,
        total: response.data?.pagination?.total ?? list.length,
      };
    },
  });
}

export function useAuditLogsQuery({ status = 'all', limit = 50, offset = 0 } = {}) {
  return useQuery({
    queryKey: queryKeys.auditLogs({ status, limit, offset }),
    queryFn: async () => {
      const params = { limit, offset };
      if (status !== 'all') {
        params.status = status;
      }
      const response = await axios.get('/audit-logs', { params });
      return {
        logs: response.data?.logs || [],
        total: response.data?.total ?? 0,
        tableReady: response.data?.tableReady !== false,
      };
    },
    placeholderData: (prev) => prev,
  });
}

export function useDriftAlertsQuery({ limit = 10, enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.driftAlerts(limit),
    queryFn: async () => {
      try {
        const response = await axios.get('/audit-logs', {
          params: { action: 'backup.drift_detected', limit, offset: 0 },
        });
        return {
          logs: response.data?.logs || [],
          total: response.data?.total ?? 0,
          tableReady: response.data?.tableReady !== false,
        };
      } catch {
        return { logs: [], total: 0, tableReady: false };
      }
    },
    staleTime: 30_000,
    retry: 0,
    enabled,
  });
}

export function useWorkspaceUsersQuery({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.users,
    queryFn: async () => {
      const response = await axios.get('/users');
      return {
        users: response.data?.users || [],
        workspaceId: response.data?.workspaceId || 'default',
        policy: response.data?.policy || { requireChangeApproval: false },
      };
    },
    enabled,
  });
}

export function useTemplatesQuery({ enabled = true } = {}) {
  return useQuery({
    queryKey: queryKeys.templates,
    queryFn: async () => {
      const response = await axios.get('/templates');
      return response.data?.templates || [];
    },
    staleTime: 5 * 60_000,
    enabled,
  });
}

export function useJobsQuery({ limit = 10, enabled = true, refetchInterval = 30_000 } = {}) {
  return useQuery({
    queryKey: queryKeys.jobs(limit),
    queryFn: async () => {
      try {
        const response = await axios.get('/jobs', { params: { limit } });
        return {
          jobs: response.data?.jobs || [],
          queue: response.data?.queue || null,
        };
      } catch {
        return { jobs: [], queue: null };
      }
    },
    staleTime: 10_000,
    refetchInterval,
    refetchIntervalInBackground: false,
    retry: 0,
    enabled,
  });
}

export function useInvalidateNetworkQueries() {
  const qc = useQueryClient();

  const invalidateDevices = useCallback(() => {
    return qc.invalidateQueries({ queryKey: ['devices'] });
  }, [qc]);

  const invalidateConfigurations = useCallback(() => {
    return qc.invalidateQueries({ queryKey: ['configurations'] });
  }, [qc]);

  const invalidateBackups = useCallback(() => {
    return qc.invalidateQueries({ queryKey: ['backups'] });
  }, [qc]);

  const invalidateAuditLogs = useCallback(() => {
    return qc.invalidateQueries({ queryKey: ['auditLogs'] });
  }, [qc]);

  const invalidateUsers = useCallback(() => {
    return qc.invalidateQueries({ queryKey: ['users'] });
  }, [qc]);

  const invalidateAll = useCallback(() => {
    return Promise.all([
      qc.invalidateQueries({ queryKey: ['devices'] }),
      qc.invalidateQueries({ queryKey: ['configurations'] }),
      qc.invalidateQueries({ queryKey: ['backups'] }),
      qc.invalidateQueries({ queryKey: ['auditLogs'] }),
      qc.invalidateQueries({ queryKey: ['users'] }),
    ]);
  }, [qc]);

  return useMemo(() => ({
    invalidateDevices,
    invalidateConfigurations,
    invalidateBackups,
    invalidateAuditLogs,
    invalidateUsers,
    invalidateAll,
  }), [invalidateDevices, invalidateConfigurations, invalidateBackups, invalidateAuditLogs, invalidateUsers, invalidateAll]);
}
