import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import axios from 'axios';
import BatchDeployDrawer from './BatchDeployDrawer';

vi.mock('axios');
vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('BatchDeployDrawer', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    axios.defaults = { baseURL: '/api', headers: { common: {} } };
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false });
    axios.get = vi.fn().mockResolvedValue({ data: {} });
    axios.post = vi.fn().mockResolvedValue({
      data: {
        success: true,
        message: 'Cancelled 1 remaining queued item(s)',
        job: {
          id: 'job-1',
          status: 'cancelled',
          phase: 'cancelled',
          strategy: 'canary',
          halt_on_error: true,
          total_items: 2,
          items: [],
        },
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('renders canary and rollout phases plus halt warning banner', () => {
    render(
      <BatchDeployDrawer
        isOpen={true}
        onClose={vi.fn()}
        queueBackend="bullmq"
        initialJob={{
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          status: 'halted',
          phase: 'halted',
          strategy: 'canary',
          halt_on_error: true,
          total_items: 2,
          error_message: 'Halted: Canary device "R1-CANARY" failed',
          items: [
            {
              id: 'item-1',
              device_name: 'R1-CANARY',
              device_ip: '10.10.0.1',
              phase: 'canary',
              status: 'rolled_back',
              error_message: 'Post-check OSPF drop',
            },
            {
              id: 'item-2',
              device_name: 'R2-ROLLOUT',
              device_ip: '10.10.0.2',
              phase: 'rollout',
              status: 'skipped',
              error_message: 'Halted: Canary phase failed',
            },
          ],
        }}
      />
    );

    expect(screen.getByText('Batch Deployment Progress')).toBeInTheDocument();
    expect(screen.getByText('Phase 1 — Canary Validation (1)')).toBeInTheDocument();
    expect(screen.getByText('Phase 2 — Full Rollout (1)')).toBeInTheDocument();
    expect(screen.getByText('Rollout Automatically Halted')).toBeInTheDocument();
    expect(screen.getByText('R1-CANARY')).toBeInTheDocument();
    expect(screen.getByText('R2-ROLLOUT')).toBeInTheDocument();
  });

  it('allows cancelling remaining queued devices while job is running', async () => {
    render(
      <BatchDeployDrawer
        isOpen={true}
        onClose={vi.fn()}
        initialJob={{
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          status: 'running',
          phase: 'canary',
          strategy: 'canary',
          halt_on_error: true,
          total_items: 2,
          items: [
            { id: 'i1', device_name: 'R1', phase: 'canary', status: 'running' },
            { id: 'i2', device_name: 'R2', phase: 'rollout', status: 'queued' },
          ],
        }}
      />
    );

    const cancelBtn = screen.getByRole('button', { name: /Cancel Remaining/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith(
        '/jobs/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/cancel'
      );
    });
  });
});
