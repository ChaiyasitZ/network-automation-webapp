import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SideBySideDiffViewer from './SideBySideDiffViewer';

describe('SideBySideDiffViewer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const sampleRows = [
    {
      type: 'unchanged',
      leftLineNo: 1,
      leftText: 'hostname R1',
      leftType: 'unchanged',
      rightLineNo: 1,
      rightText: 'hostname R1',
      rightType: 'unchanged',
    },
    {
      type: 'modified',
      leftLineNo: 2,
      leftText: 'ip address 10.0.0.1 255.255.255.0',
      leftType: 'remove',
      rightLineNo: 2,
      rightText: 'ip address 10.0.0.2 255.255.255.0',
      rightType: 'add',
    },
  ];

  it('renders column titles, summary counts, and split diff rows', () => {
    render(
      <SideBySideDiffViewer
        rows={sampleRows}
        leftTitle="Running Baseline"
        rightTitle="Target Config"
      />
    );

    expect(screen.getByText('Running Baseline')).toBeInTheDocument();
    expect(screen.getByText('Target Config')).toBeInTheDocument();
    expect(screen.getByTestId('sbs-plain-scroll')).toBeInTheDocument();
    expect(screen.getByText('+1')).toBeInTheDocument();
    expect(screen.getByText('-1')).toBeInTheDocument();
    expect(screen.getByText('=1')).toBeInTheDocument();
    expect(screen.getByText('ip address 10.0.0.1 255.255.255.0')).toBeInTheDocument();
    expect(screen.getByText('ip address 10.0.0.2 255.255.255.0')).toBeInTheDocument();
  });

  it('filters out unchanged rows when "Changes only" is toggled', () => {
    render(<SideBySideDiffViewer rows={sampleRows} />);

    expect(screen.getAllByText('hostname R1')).toHaveLength(2);
    const toggleBtn = screen.getByRole('button', { name: /Changes only/i });
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('hostname R1')).not.toBeInTheDocument();
    expect(screen.getByText('ip address 10.0.0.1 255.255.255.0')).toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(screen.getAllByText('hostname R1')).toHaveLength(2);
  });

  it('renders empty state when there are no rows or no changes', () => {
    render(<SideBySideDiffViewer rows={[]} emptyMessage="Nothing differs" />);
    expect(screen.getByText('Nothing differs')).toBeInTheDocument();

    render(
      <SideBySideDiffViewer
        rows={[sampleRows[0]]}
        defaultOnlyChanges={true}
      />
    );
    expect(screen.getByText('No changes found between the two configurations.')).toBeInTheDocument();
  });

  it('virtualizes large diffs (> 80 rows) and limits mounted DOM nodes', () => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(260);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900);

    const rows = Array.from({ length: 220 }, (_, i) => ({
      type: 'add',
      leftLineNo: null,
      leftText: '',
      leftType: 'empty',
      rightLineNo: i + 1,
      rightText: `interface Loopback${i}`,
      rightType: 'add',
    }));

    render(<SideBySideDiffViewer rows={rows} maxHeight={260} />);

    expect(screen.getByTestId('sbs-virtualized-scroll')).toBeInTheDocument();
    expect(screen.getByText('220 rows • virtualized')).toBeInTheDocument();
    expect(screen.getByText('interface Loopback0')).toBeInTheDocument();
    expect(screen.queryByText('interface Loopback219')).not.toBeInTheDocument();
  });
});
