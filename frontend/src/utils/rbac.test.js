import { describe, it, expect } from 'vitest';
import {
  normalizeRole,
  hasRole,
  canPerform,
  canDeployConfiguration,
} from './rbac';

describe('RBAC frontend permission helpers', () => {
  it('normalizes legacy user role to operator and unknown roles to viewer', () => {
    expect(normalizeRole('user')).toBe('operator');
    expect(normalizeRole('ADMIN')).toBe('admin');
    expect(normalizeRole('approver')).toBe('approver');
    expect(normalizeRole(null)).toBe('viewer');
    expect(normalizeRole('bogus')).toBe('viewer');
  });

  it('evaluates hasRole across single and array arguments', () => {
    expect(hasRole('operator', 'operator', 'admin')).toBe(true);
    expect(hasRole('viewer', ['operator', 'admin'])).toBe(false);
    expect(hasRole('user', 'operator')).toBe(true);
  });

  it('matches the 4-role RBAC matrix with and without 4-eyes approval', () => {
    // Viewer: read-only
    expect(canPerform('viewer', 'devices:read')).toBe(true);
    expect(canPerform('viewer', 'devices:ssh')).toBe(false);
    expect(canPerform('viewer', 'configs:generate')).toBe(false);
    expect(canPerform('viewer', 'users:manage')).toBe(false);

    // Operator: generate/edit/backup/ssh, conditional deploy/rollback, no admin actions
    expect(canPerform('operator', 'configs:generate')).toBe(true);
    expect(canPerform('operator', 'backups:create')).toBe(true);
    expect(canPerform('operator', 'backups:restore')).toBe(false);
    expect(canPerform('operator', 'devices:write')).toBe(false);
    expect(canPerform('operator', 'configs:approve')).toBe(false);
    expect(canPerform('operator', 'configs:deploy', { requireChangeApproval: false })).toBe(true);
    expect(canPerform('operator', 'configs:deploy', { requireChangeApproval: true })).toBe(false);
    expect(canPerform('operator', 'configs:rollback', { requireChangeApproval: true })).toBe(false);

    // Approver: can approve/deploy/rollback, cannot manage devices or users
    expect(canPerform('approver', 'configs:approve')).toBe(true);
    expect(canPerform('approver', 'configs:deploy', { requireChangeApproval: true })).toBe(true);
    expect(canPerform('approver', 'configs:rollback', { requireChangeApproval: true })).toBe(true);
    expect(canPerform('approver', 'devices:write')).toBe(false);
    expect(canPerform('approver', 'users:manage')).toBe(false);

    // Admin: full access
    expect(canPerform('admin', 'devices:write')).toBe(true);
    expect(canPerform('admin', 'backups:restore')).toBe(true);
    expect(canPerform('admin', 'backups:delete')).toBe(true);
    expect(canPerform('admin', 'configs:delete')).toBe(true);
    expect(canPerform('admin', 'users:manage')).toBe(true);
  });

  it('allows operator to deploy an explicitly approved config when 4-eyes approval is enforced', () => {
    const policy = { requireChangeApproval: true };
    expect(canDeployConfiguration('operator', { approval_status: 'pending' }, policy)).toBe(false);
    expect(canDeployConfiguration('operator', { approval_status: 'approved' }, policy)).toBe(true);
    expect(canDeployConfiguration('approver', { approval_status: 'pending' }, policy)).toBe(true);
    expect(canDeployConfiguration('viewer', { approval_status: 'approved' }, policy)).toBe(false);
  });
});
