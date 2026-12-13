/**
 * Phase 2 Tests: ActionMenu (Headless UI) & Calm Action Hierarchy on DeviceCardRow / BackupCard
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PencilIcon, TrashIcon } from 'lucide-react';
import { renderWithRouter, createMockDevice, createMockBackup } from '../../test/utils';
import ActionMenu from './ActionMenu';
import DeviceCardRow from '../devices/DeviceCardRow';
import BackupCard from '../backups/BackupCard';

describe('ActionMenu & Calm Action Hierarchy', () => {
  it('returns null when all menu items are hidden (Viewer RBAC safety)', () => {
    const { container } = renderWithRouter(
      <ActionMenu
        items={[
          { key: 'edit', label: 'Edit', onClick: vi.fn(), hidden: true },
          { key: 'delete', label: 'Delete', onClick: vi.fn(), hidden: true },
        ]}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('opens menu, invokes enabled action, ignores disabled action, and closes on Escape', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onDelete = vi.fn();

    renderWithRouter(
      <ActionMenu
        label="Row actions"
        items={[
          { key: 'edit', label: 'Edit Item', icon: PencilIcon, onClick: onEdit },
          { key: 'delete', label: 'Delete Item', icon: TrashIcon, onClick: onDelete, variant: 'danger', disabled: true, dividerBefore: true },
        ]}
      />
    );

    const trigger = screen.getByRole('button', { name: 'Row actions' });
    await user.click(trigger);

    expect(screen.getByRole('menuitem', { name: /edit item/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /delete item/i })).toBeDisabled();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('menuitem', { name: /edit item/i })).not.toBeInTheDocument();
    });

    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: /edit item/i }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('keeps DeviceCardRow Edit and Delete inside overflow menu', async () => {
    const user = userEvent.setup();
    const device = createMockDevice({ name: 'Core-SW-01', type: 'switch', layer: 'layer-3' });
    const onEdit = vi.fn();
    const onDelete = vi.fn();

    renderWithRouter(
      <DeviceCardRow
        device={device}
        isTesting={false}
        isConnecting={false}
        onTestConnection={vi.fn()}
        onSshConnect={vi.fn()}
        onSshDisconnect={vi.fn()}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    );

    // Primary operational actions visible directly; Delete is NOT exposed on the row
    expect(screen.getByRole('button', { name: /test ssh connection/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete device/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /more actions - core-sw-01/i }));
    await user.click(screen.getByRole('menuitem', { name: /delete device/i }));
    expect(onDelete).toHaveBeenCalledWith(device);
  });

  it('keeps BackupCard Set Restore Point and Delete inside overflow menu', async () => {
    const user = userEvent.setup();
    const backup = createMockBackup({ backup_name: 'Nightly-Core-SW', is_restore_point: false });
    const onPreview = vi.fn();
    const onRestore = vi.fn();
    const onSetRestorePoint = vi.fn();
    const onDelete = vi.fn();

    renderWithRouter(
      <BackupCard
        backup={backup}
        onPreview={onPreview}
        onRestore={onRestore}
        onSetRestorePoint={onSetRestorePoint}
        onDelete={onDelete}
      />
    );

    expect(screen.getByRole('button', { name: /preview nightly-core-sw/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete backup/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /more actions - nightly-core-sw/i }));
    await user.click(screen.getByRole('menuitem', { name: /mark as restore point/i }));
    expect(onSetRestorePoint).toHaveBeenCalledWith(backup);
  });
});
