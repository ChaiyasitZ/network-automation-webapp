import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import VirtualizedCodeViewer from './VirtualizedCodeViewer';

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('VirtualizedCodeViewer', () => {
  const writeTextMock = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    writeTextMock.mockClear();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders empty message when no text or diffLines are provided', () => {
    render(<VirtualizedCodeViewer text="" emptyMessage="Nothing to preview" />);
    expect(screen.getByText('Nothing to preview')).toBeInTheDocument();
  });

  it('renders plain CLI config lines with line numbers and Cisco syntax highlighting', () => {
    const cli = ['hostname Core-R1', 'interface GigabitEthernet0/0', ' ip address 10.0.0.1 255.255.255.0'].join('\n');
    const { container } = render(<VirtualizedCodeViewer text={cli} copyLabel="Copy CLI" />);

    expect(screen.getByTestId('plain-code-scroll')).toBeInTheDocument();
    expect(screen.queryByTestId('virtualized-code-scroll')).not.toBeInTheDocument();
    expect(screen.getByText('3 lines')).toBeInTheDocument();

    const codeLines = Array.from(container.querySelectorAll('[data-code-line="true"]')).map((el) => el.textContent);
    expect(codeLines).toEqual([
      'hostname Core-R1',
      'interface GigabitEthernet0/0',
      ' ip address 10.0.0.1 255.255.255.0',
    ]);

    expect(screen.getByText('interface').className).toContain('text-sky-400');
    expect(screen.getByText('GigabitEthernet0/0').className).toContain('text-cyan-300');
    expect(screen.getByText('10.0.0.1').className).toContain('text-emerald-300');
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy CLI/i })).toBeInTheDocument();
  });

  it('renders unstyled raw text when syntaxHighlight is disabled', () => {
    render(<VirtualizedCodeViewer text={'{\n  "interface": "Gi0/1"\n}'} syntaxHighlight={false} />);
    expect(screen.getByText('"interface": "Gi0/1"')).toBeInTheDocument();
  });

  it('copies a single line when per-line copy button is clicked', async () => {
    render(<VirtualizedCodeViewer text={'hostname Core-R1\nno shutdown'} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy line 1' }));

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith('hostname Core-R1');
    });
  });

  it('renders diff mode lines with symbols and color classes', () => {
    const diffLines = [
      { type: 'unchanged', symbol: ' ', text: 'hostname Core-R1' },
      { type: 'remove', symbol: '-', text: 'shutdown' },
      { type: 'add', symbol: '+', text: 'no shutdown' },
    ];

    render(<VirtualizedCodeViewer diffLines={diffLines} />);

    expect(screen.getByTestId('plain-code-scroll')).toBeInTheDocument();
    expect(screen.getByText('no shutdown')).toBeInTheDocument();
    expect(screen.getByText('shutdown')).toBeInTheDocument();
    expect(screen.getByText('+')).toBeInTheDocument();
    expect(screen.getByText('-')).toBeInTheDocument();
  });

  it('virtualizes large outputs (> 80 lines) and avoids mounting every DOM row', () => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(260);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800);

    const lines = Array.from({ length: 250 }, (_, idx) => `interface Loopback${idx}`);
    render(<VirtualizedCodeViewer text={lines.join('\n')} maxHeight={260} />);

    const scrollEl = screen.getByTestId('virtualized-code-scroll');
    expect(scrollEl).toBeInTheDocument();
    expect(screen.queryByTestId('plain-code-scroll')).not.toBeInTheDocument();
    expect(screen.getByText('250 lines • virtualized')).toBeInTheDocument();

    const renderedLineTexts = Array.from(scrollEl.querySelectorAll('[data-code-line="true"]')).map((el) => el.textContent);
    expect(renderedLineTexts).toContain('interface Loopback0');
    expect(renderedLineTexts).not.toContain('interface Loopback249');
  });

  it('copies full text to clipboard including when virtualized', async () => {
    const lines = Array.from({ length: 120 }, (_, idx) => `line-${idx + 1}`);
    const fullText = lines.join('\n');
    render(<VirtualizedCodeViewer text={fullText} copyLabel="Copy Full" />);

    fireEvent.click(screen.getByRole('button', { name: /Copy Full/i }));

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(fullText);
      expect(screen.getByText('Copied')).toBeInTheDocument();
    });
  });
});
