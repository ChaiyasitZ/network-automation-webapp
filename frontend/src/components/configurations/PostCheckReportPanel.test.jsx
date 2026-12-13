import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PostCheckReportPanel from './PostCheckReportPanel';

describe('PostCheckReportPanel', () => {
  it('renders nothing when neither report nor autoRollback is provided', () => {
    const { container } = render(<PostCheckReportPanel report={null} autoRollback={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders passed operational health metrics and revert timer protection badge', () => {
    const onDismiss = vi.fn();
    render(
      <PostCheckReportPanel
        report={{
          passed: true,
          regressionCount: 0,
          regressions: [],
          improvements: [{ category: 'interface', message: 'Interface Vlan100 came up (up/up)' }],
          metrics: {
            interfacesUpBefore: 4,
            interfacesUpAfter: 5,
            managementUpBefore: true,
            managementUpAfter: true,
            ospfFullBefore: 2,
            ospfFullAfter: 2,
            bgpEstablishedBefore: 1,
            bgpEstablishedAfter: 1,
          },
          checkedAt: '2026-12-13T00:00:00.000Z',
        }}
        protection={{ revert_timer_used: true, revert_timer_minutes: 3 }}
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByText('Passed')).toBeInTheDocument();
    expect(screen.getByText('Revert Timer 3m')).toBeInTheDocument();
    expect(screen.getByText('Interfaces Up/Up')).toBeInTheDocument();
    expect(screen.getByText('OSPF FULL')).toBeInTheDocument();
    expect(screen.getByText('BGP Established')).toBeInTheDocument();
    expect(screen.getByText('Interface Vlan100 came up (up/up)')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Dismiss Post-Check Report'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('renders regressions and auto-rollback banner on failed post-check', () => {
    render(
      <PostCheckReportPanel
        report={{
          passed: false,
          regressionCount: 1,
          regressions: [
            {
              severity: 'high',
              category: 'ospf',
              message: 'OSPF neighbor 2.2.2.2 (Gi0/1) lost FULL adjacency (now missing)',
            },
          ],
          improvements: [],
          metrics: {
            interfacesUpBefore: 3,
            interfacesUpAfter: 2,
            managementUpBefore: true,
            managementUpAfter: true,
            ospfFullBefore: 2,
            ospfFullAfter: 1,
            bgpEstablishedBefore: 0,
            bgpEstablishedAfter: 0,
          },
        }}
        autoRollback={{
          triggered: true,
          success: true,
          method: 'configure_revert_now',
          reason: 'Post-check operational validation failed (1 regression(s))',
        }}
      />
    );

    expect(screen.getByText('1 Regression(s)')).toBeInTheDocument();
    expect(screen.getByText('Auto-Rolled Back')).toBeInTheDocument();
    expect(screen.getByText(/Automatic Rollback Succeeded/)).toBeInTheDocument();
    expect(screen.getByText(/OSPF neighbor 2.2.2.2/)).toBeInTheDocument();
  });
});
