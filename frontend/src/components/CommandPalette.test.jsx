import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import CommandPalette from './CommandPalette';

const toggleThemeMock = vi.fn();
const invalidateAllMock = vi.fn();
const toggleSidebarMock = vi.fn();

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({
    isDark: false,
    toggleTheme: toggleThemeMock,
  }),
}));

vi.mock('../hooks/useApiQueries', () => ({
  useDevicesQuery: () => ({
    data: [
      { id: 'dev-1', name: 'Core-SW-01', ip_address: '10.10.1.1', type: 'switch', status: 'active' },
      { id: 'dev-2', name: 'Edge-R1', ip_address: '10.10.2.1', type: 'router', status: 'inactive' },
    ],
  }),
  useInvalidateNetworkQueries: () => ({
    invalidateAll: invalidateAllMock,
  }),
}));

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="current-route">{`${location.pathname}${location.search}`}</div>;
}

function TestHarness({ initialOpen = false }) {
  const [isOpen, setIsOpen] = useState(initialOpen);
  return (
    <MemoryRouter initialEntries={['/dashboard']}>
      <LocationDisplay />
      <CommandPalette
        isOpen={isOpen}
        onOpen={() => setIsOpen(true)}
        onClose={() => setIsOpen(false)}
        onToggleSidebar={toggleSidebarMock}
      />
    </MemoryRouter>
  );
}

describe('CommandPalette', () => {
  beforeEach(() => {
    toggleThemeMock.mockClear();
    invalidateAllMock.mockClear();
    toggleSidebarMock.mockClear();
  });

  it('opens on Ctrl+K shortcut and renders navigation, actions, and devices', async () => {
    render(<TestHarness initialOpen={false} />);

    expect(screen.queryByRole('textbox', { name: 'Command palette search' })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    const input = await screen.findByRole('textbox', { name: 'Command palette search' });
    expect(input).toBeInTheDocument();
    expect(screen.getByText('Navigation')).toBeInTheDocument();
    expect(screen.getByText('Quick Actions')).toBeInTheDocument();
    expect(screen.getAllByText('Devices').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Core-SW-01')).toBeInTheDocument();
    expect(screen.getByText('Edge-R1')).toBeInTheDocument();
  });

  it('filters devices by name/IP and navigates to /devices?search=... on Enter', async () => {
    render(<TestHarness initialOpen={true} />);

    const input = await screen.findByRole('textbox', { name: 'Command palette search' });
    fireEvent.change(input, { target: { value: 'Edge-R1' } });

    expect(screen.getByText('Edge-R1')).toBeInTheDocument();
    expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('current-route')).toHaveTextContent('/devices?search=Edge-R1');
      expect(screen.queryByRole('textbox', { name: 'Command palette search' })).not.toBeInTheDocument();
    });
  });

  it('supports ArrowDown keyboard navigation across grouped results', async () => {
    render(<TestHarness initialOpen={true} />);

    const input = await screen.findByRole('textbox', { name: 'Command palette search' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('current-route')).toHaveTextContent('/devices');
    });
  });

  it('invokes toggleTheme action and closes on Escape', async () => {
    render(<TestHarness initialOpen={true} />);

    const themeBtn = await screen.findByText('Switch to Dark Mode');
    fireEvent.click(themeBtn);

    await waitFor(() => {
      expect(toggleThemeMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('textbox', { name: 'Command palette search' })).not.toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByRole('textbox', { name: 'Command palette search' });
    fireEvent.keyDown(input, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: 'Command palette search' })).not.toBeInTheDocument();
    });
  });
});
