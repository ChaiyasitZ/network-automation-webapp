/**
 * Phase 2 Tests: TopOperationalBar unified shell chrome
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios from 'axios';
import { renderWithRouter } from '../test/utils';
import TopOperationalBar from './TopOperationalBar';

describe('TopOperationalBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders search trigger, API status pill, zoom controls, and toggles EN/TH', async () => {
    axios.get.mockResolvedValue({ data: { configurations: [], jobs: [] } });
    const user = userEvent.setup();
    const onOpenCommandPalette = vi.fn();

    renderWithRouter(
      <TopOperationalBar
        connectionStatus={{ backend: 'connected', database: 'connected', version: '2.5.0' }}
        onOpenCommandPalette={onOpenCommandPalette}
        onInspectJob={vi.fn()}
      />
    );

    expect(screen.getByText('API Online')).toBeInTheDocument();
    expect(screen.getByText('v2.5.0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open command palette' }));
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /switch language/i }));
    expect(screen.getByText('API ออนไลน์')).toBeInTheDocument();
  });

  it('shows pending approvals pill and active rollout jobs dropdown with live inspect callback', async () => {
    const runningJob = {
      id: 'job-123',
      strategy: 'canary',
      status: 'running',
      total_items: 5,
      succeeded_items: 2,
    };

    axios.get.mockImplementation((url) => {
      if (url === '/configurations/history') {
        return Promise.resolve({
          data: {
            configurations: [
              { id: 'cfg-1', status: 'generated', approval_status: 'pending' },
              { id: 'cfg-2', status: 'generated', approval_status: 'pending' },
            ],
            total: 2,
          },
        });
      }
      if (url === '/jobs') {
        return Promise.resolve({
          data: {
            jobs: [runningJob],
            queue: { backend: 'bullmq' },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const user = userEvent.setup();
    const onInspectJob = vi.fn();

    renderWithRouter(
      <TopOperationalBar
        connectionStatus={{ backend: 'connected', database: 'connected', version: '2.5.0' }}
        onOpenCommandPalette={vi.fn()}
        onInspectJob={onInspectJob}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('2 Pending Approval')).toBeInTheDocument();
      expect(screen.getByText('1 Active')).toBeInTheDocument();
    });

    await user.click(screen.getByText('1 Active'));
    const jobOption = await screen.findByRole('menuitem', { name: /canary rollout/i });
    await user.click(jobOption);

    expect(onInspectJob).toHaveBeenCalledWith(runningJob, 'bullmq');
  });
});
