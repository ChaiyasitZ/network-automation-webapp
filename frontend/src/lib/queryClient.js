import { QueryClient } from '@tanstack/react-query';

export const queryKeys = {
  health: ['health'],
  devices: (status = 'all') => ['devices', status],
  deviceStats: ['devices', 'stats'],
  configurations: (filter = 'all', limit) => ['configurations', filter, limit ?? 'all'],
  backups: (params = {}) => ['backups', params],
  auditLogs: (params = {}) => ['auditLogs', params],
  users: ['users'],
  templates: ['templates'],
  jobs: (limit = 10) => ['jobs', limit],
  driftAlerts: (limit = 10) => ['auditLogs', 'drift', limit],
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
    },
  });
}
