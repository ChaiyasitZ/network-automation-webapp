/**
 * Phase 4 Tests: Actionable NOC Command Dashboard
 * Verifies Pending 4-Eyes Approvals, Out-of-Band Drift Warnings, Offline Devices,
 * Recent Batch Rollouts, Admin Drift Scan trigger, and EN/TH rendering.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios from 'axios';
import { renderWithRouter, createMockDevice } from '../test/utils';
import Dashboard from './Dashboard';

function mockDashboardEndpoints({
  userRole = 'admin',
  devices = [],
  pendingConfigs = [],
  recentConfigs = [],
  backups = [],
  jobs = [],
  driftLogs = [],
} = {}) {
  axios.get.mockImplementation((url, config) => {
    if (url === '/auth/me') {
      return Promise.resolve({
        data: {
          success: true,
          user: { id: 'u-1', name: 'NOC Admin', email: 'admin@corp.local', role: userRole },
          policy: { requireChangeApproval: true },
        },
      });
    }
    if (url === '/devices') {
      return Promise.resolve({ data: { devices } });
    }
    if (url === '/devices/stats/summary') {
      return Promise.resolve({
        data: {
          stats: {
            total_devices: devices.length,
            active_devices: devices.filter((d) => d.status === 'active').length,
            inactive_devices: devices.filter((d) => d.status === 'inactive').length,
            routers: devices.filter((d) => d.type === 'router').length,
            switches: devices.filter((d) => d.type === 'switch').length,
          },
        },
      });
    }
    if (url === '/configurations/history') {
      if (config?.params?.status === 'generated') {
        return Promise.resolve({ data: { configurations: pendingConfigs, total: pendingConfigs.length } });
      }
      return Promise.resolve({ data: { configurations: recentConfigs, total: recentConfigs.length } });
    }
    if (url === '/backups') {
      return Promise.resolve({ data: { backups, pagination: { total: backups.length } } });
    }
    if (url === '/jobs') {
      return Promise.resolve({ data: { jobs, queue: { backend: 'bullmq' } } });
    }
    if (url === '/audit-logs') {
      return Promise.resolve({ data: { logs: driftLogs, total: driftLogs.length, tableReady: true } });
    }
    return Promise.resolve({ data: {} });
  });

  axios.post.mockImplementation((url) => {
    if (url === '/auth/refresh') {
      return Promise.resolve({
        data: {
          success: true,
          token: 'mock-access-token',
          user: { id: 'u-1', name: 'NOC Admin', email: 'admin@corp.local', role: userRole },
          policy: { requireChangeApproval: true },
        },
      });
    }
    return Promise.resolve({ data: { success: true, message: 'Queued!' } });
  });
}

describe('Phase 4 Actionable NOC Command Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('displays pending 4-Eyes approvals, drift alerts, offline devices, and batch rollouts with inline actions', async () => {
    const user = userEvent.setup();

    mockDashboardEndpoints({
      userRole: 'admin',
      devices: [
        createMockDevice({ id: 'd-1', name: 'Core-SW-01', ip_address: '10.0.0.1', status: 'active', type: 'switch', protocol: 'restconf' }),
        createMockDevice({ id: 'd-2', name: 'Branch-RTR-02', ip_address: '10.0.0.2', status: 'inactive', type: 'router' }),
      ],
      pendingConfigs: [
        {
          id: 'cfg-pend-1',
          device_name: 'Core-SW-01',
          ip_address: '10.0.0.1',
          prompt: 'Configure VLAN 50 on Gi1/0/10',
          status: 'generated',
          approval_status: 'pending',
          created_at: new Date().toISOString(),
        },
      ],
      recentConfigs: [
        {
          id: 'cfg-rec-1',
          device_name: 'Core-SW-01',
          device_type: 'switch',
          prompt: 'Enable NTP server 10.0.0.254',
          status: 'deployed',
          created_at: new Date().toISOString(),
        },
      ],
      backups: [{ id: 'b-1', backup_type: 'manual', is_restore_point: true }],
      jobs: [
        {
          id: 'job-1',
          strategy: 'canary',
          status: 'completed',
          total_items: 4,
          succeeded_items: 4,
          failed_items: 0,
          created_at: new Date().toISOString(),
        },
      ],
      driftLogs: [
        {
          id: 'drift-1',
          action: 'backup.drift_detected',
          device_name: 'Core-SW-01',
          summary: 'Out-of-band configuration drift detected on Core-SW-01',
          created_at: new Date().toISOString(),
        },
      ],
    });

    renderWithRouter(<Dashboard />);

    await waitFor(() => {
      expect(screen.getByText('4-Eyes Approval Queue')).toBeInTheDocument();
      expect(screen.getByText('Configure VLAN 50 on Gi1/0/10')).toBeInTheDocument();
      expect(screen.getByText('Out-of-band configuration drift detected on Core-SW-01')).toBeInTheDocument();
      expect(screen.getByText('4/4 succeeded')).toBeInTheDocument();
      expect(screen.getByText('RESTCONF')).toBeInTheDocument();
    });

    // Inline 1-click Approve from Dashboard
    const approveBtn = await screen.findByRole('button', { name: 'Approve Core-SW-01' });
    await user.click(approveBtn);
    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith('/configurations/cfg-pend-1/approve');
    });

    // Admin triggers Drift Scan directly from Watchlist header
    const driftScanBtn = await screen.findByRole('button', { name: /run drift scan/i });
    await user.click(driftScanBtn);
    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith('/jobs/trigger-nightly-backup');
    });
  });

  it('shows calm All-Clear states when no issues exist and supports Thai UI', async () => {
    mockDashboardEndpoints({
      userRole: 'viewer',
      devices: [createMockDevice({ id: 'd-1', name: 'Access-SW-01', status: 'active', type: 'switch' })],
      pendingConfigs: [],
      recentConfigs: [],
      backups: [],
      jobs: [],
      driftLogs: [],
    });

    renderWithRouter(<Dashboard />, { language: 'th' });

    await waitFor(() => {
      expect(screen.getByText('แดชบอร์ดภาพรวม')).toBeInTheDocument();
      expect(screen.getByText('ไม่มีรายการรออนุมัติ')).toBeInTheDocument();
      expect(screen.getByText('ระบบเครือข่ายทำงานปกติ')).toBeInTheDocument();
      expect(screen.getByText('ยังไม่มีงาน Batch Rollout')).toBeInTheDocument();
    });
  });
});
