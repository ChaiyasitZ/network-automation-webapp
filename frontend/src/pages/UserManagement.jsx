import { useState, useCallback, useMemo } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  Users,
  ShieldCheck,
  RefreshCw,
  Trash2,
  UserCheck,
  UserX,
  Lock,
} from 'lucide-react';
import PageLoader from '../components/PageLoader';
import ConfirmationModal from '../components/ConfirmationModal';
import { PageHeader, StatusBadge } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/languageContextValue';
import { useConfirmation } from '../hooks/useConfirmation';
import { useWorkspaceUsersQuery, useInvalidateNetworkQueries } from '../hooks/useApiQueries';
import { VALID_ROLES, ROLE_META, normalizeRole } from '../utils/rbac';

const PERMISSION_MATRIX = [
  { capability: 'View Dashboard, Devices, History, Backups & Audit Logs', viewer: true, operator: true, approver: true, admin: true },
  { capability: 'Generate / Edit Config, Dry-Run, Manual Backup & SSH Test', viewer: false, operator: true, approver: true, admin: true },
  { capability: 'Approve / Reject Change Requests, Deploy & Rollback', viewer: false, operator: 'conditional', approver: true, admin: true },
  { capability: 'Add / Edit / Delete Devices, Restore / Delete Backups, Manage Team', viewer: false, operator: false, approver: false, admin: true },
];

function UserManagement() {
  const { user: currentUser, fetchUser } = useAuth();
  const { t } = useLanguage();
  const { confirmationState, showConfirmation } = useConfirmation();
  const { invalidateUsers, invalidateAuditLogs } = useInvalidateNetworkQueries();
  const [busyUserId, setBusyUserId] = useState(null);

  const usersQuery = useWorkspaceUsersQuery();
  const users = useMemo(() => usersQuery.data?.users || [], [usersQuery.data]);
  const workspaceId = usersQuery.data?.workspaceId || currentUser?.workspaceId || 'default';
  const requireChangeApproval = Boolean(usersQuery.data?.policy?.requireChangeApproval);

  const stats = useMemo(() => {
    const counts = { total: users.length, admin: 0, approver: 0, operator: 0, viewer: 0 };
    for (const u of users) {
      const r = normalizeRole(u.role);
      if (counts[r] !== undefined) counts[r] += 1;
    }
    return counts;
  }, [users]);

  const handleRoleChange = useCallback(
    async (targetUser, nextRole) => {
      if (normalizeRole(targetUser.role) === nextRole) return;
      setBusyUserId(targetUser.id);
      try {
        await axios.put(`/users/${targetUser.id}/role`, { role: nextRole });
        toast.success(`Updated ${targetUser.name} to ${ROLE_META[nextRole]?.label || nextRole}`);
        await Promise.all([invalidateUsers(), invalidateAuditLogs()]);
        if (targetUser.id === currentUser?.id) {
          await fetchUser();
        }
      } catch (err) {
        toast.error(err.response?.data?.message || 'Failed to update role');
      } finally {
        setBusyUserId(null);
      }
    },
    [currentUser?.id, fetchUser, invalidateAuditLogs, invalidateUsers]
  );

  const handleToggleActive = useCallback(
    async (targetUser) => {
      const nextActive = !targetUser.isActive;
      const confirmed = await showConfirmation({
        title: nextActive ? 'Activate User' : 'Deactivate User',
        message: nextActive
          ? `Re-activate "${targetUser.name}" (${targetUser.email}) so they can sign in again?`
          : `Deactivate "${targetUser.name}" (${targetUser.email})? All active refresh sessions will be revoked immediately.`,
        confirmText: nextActive ? 'Activate' : 'Deactivate',
        cancelText: 'Cancel',
        type: nextActive ? 'info' : 'warning',
      });
      if (!confirmed) return;

      setBusyUserId(targetUser.id);
      try {
        await axios.put(`/users/${targetUser.id}/status`, { is_active: nextActive });
        toast.success(`User ${targetUser.name} ${nextActive ? 'activated' : 'deactivated'}`);
        await Promise.all([invalidateUsers(), invalidateAuditLogs()]);
      } catch (err) {
        toast.error(err.response?.data?.message || 'Failed to update user status');
      } finally {
        setBusyUserId(null);
      }
    },
    [invalidateAuditLogs, invalidateUsers, showConfirmation]
  );

  const handleDeleteUser = useCallback(
    async (targetUser) => {
      const confirmed = await showConfirmation({
        title: 'Remove Team Member',
        message: `Remove "${targetUser.name}" (${targetUser.email}) from workspace "${workspaceId}"?\n\nTeam devices, backups, and configuration history created by this user will remain preserved.`,
        confirmText: 'Remove User',
        cancelText: 'Cancel',
        type: 'danger',
      });
      if (!confirmed) return;

      setBusyUserId(targetUser.id);
      try {
        await axios.delete(`/users/${targetUser.id}`);
        toast.success(`Removed ${targetUser.email} (team inventory preserved)`);
        await Promise.all([invalidateUsers(), invalidateAuditLogs()]);
      } catch (err) {
        toast.error(err.response?.data?.message || 'Failed to remove user');
      } finally {
        setBusyUserId(null);
      }
    },
    [invalidateAuditLogs, invalidateUsers, showConfirmation, workspaceId]
  );

  if (usersQuery.isLoading) {
    return <PageLoader message="Loading team members..." />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('users.title')}
        subtitle={`${t('users.subtitle')} (${workspaceId})`}
        icon={Users}
        iconColor="purple"
        actions={
          <button
            type="button"
            onClick={() => usersQuery.refetch()}
            disabled={usersQuery.isFetching}
            className="btn btn-secondary btn-md"
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${usersQuery.isFetching ? 'animate-spin' : ''}`} />
            {t('common.refresh')}
          </button>
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="stat-card">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Total Members</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1 tabular-nums">{stats.total}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs font-medium text-purple-600 dark:text-purple-400">Admins</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1 tabular-nums">{stats.admin}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs font-medium text-amber-600 dark:text-amber-400">Approvers / Operators</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1 tabular-nums">
            {stats.approver} / {stats.operator}
          </p>
        </div>
        <div className="stat-card">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Viewers</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1 tabular-nums">{stats.viewer}</p>
        </div>
      </div>

      {/* Change Approval Policy Banner */}
      <div className="card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-semibold text-gray-900 dark:text-white">
              4-Eyes Change Approval Policy
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {requireChangeApproval
                ? 'Enabled — Operators must get Approver/Admin sign-off before deploying or rolling back configs.'
                : 'Disabled (default) — Operators can deploy directly. Set REQUIRE_CHANGE_APPROVAL=true in backend/.env to enforce 4-eyes review.'}
            </p>
          </div>
        </div>
        <StatusBadge
          status={requireChangeApproval ? 'active' : 'inactive'}
          label={requireChangeApproval ? '4-Eyes Enforced' : 'Direct Deploy'}
          dot
        />
      </div>

      {/* Members Table */}
      <div className="card overflow-hidden">
        <div className="card-header flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">
            Workspace Members ({users.length})
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 text-sm">
            <thead className="bg-gray-50 dark:bg-gray-800/60 text-xs uppercase tracking-wider text-gray-500 dark:text-gray-400">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">User</th>
                <th className="px-4 py-3 text-left font-semibold">Role</th>
                <th className="px-4 py-3 text-left font-semibold">Status</th>
                <th className="px-4 py-3 text-left font-semibold">Last Login</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
              {users.map((member) => {
                const isSelf = member.id === currentUser?.id;
                const isBusy = busyUserId === member.id;
                const memberRole = normalizeRole(member.role);

                return (
                  <tr
                    key={member.id}
                    className="hover:bg-gray-50/70 dark:hover:bg-gray-800/50 transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        {member.picture ? (
                          <img
                            src={member.picture}
                            alt={member.name}
                            className="w-8 h-8 rounded-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 text-white text-xs font-semibold flex items-center justify-center">
                            {(member.name || member.email || 'U').slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-gray-900 dark:text-white flex items-center gap-2">
                            <span className="truncate">{member.name}</span>
                            {isSelf && (
                              <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 font-medium">
                                You
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                            {member.email}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        aria-label={`Role for ${member.email}`}
                        value={memberRole}
                        disabled={isBusy}
                        onChange={(e) => handleRoleChange(member, e.target.value)}
                        className="input py-1 px-2 text-xs w-36"
                      >
                        {VALID_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_META[r].label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge
                        status={member.isActive ? 'active' : 'inactive'}
                        label={member.isActive ? 'Active' : 'Deactivated'}
                        size="sm"
                        dot
                      />
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500 dark:text-gray-400 tabular-nums whitespace-nowrap">
                      {member.lastLogin ? new Date(member.lastLogin).toLocaleString() : '-'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy || isSelf}
                          onClick={() => handleToggleActive(member)}
                          title={
                            isSelf
                              ? 'Cannot deactivate yourself'
                              : member.isActive
                                ? 'Deactivate user & revoke sessions'
                                : 'Re-activate user'
                          }
                          className="btn btn-secondary btn-sm disabled:opacity-40"
                        >
                          {member.isActive ? (
                            <UserX className="h-3.5 w-3.5" />
                          ) : (
                            <UserCheck className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || isSelf}
                          onClick={() => handleDeleteUser(member)}
                          title={isSelf ? 'Cannot delete yourself' : 'Remove user from workspace'}
                          className="btn btn-outline-danger btn-sm disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* RBAC Matrix Reference */}
      <div className="card overflow-hidden">
        <div className="card-header flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-purple-600 dark:text-purple-400" />
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">
            RBAC Permission Matrix
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 text-xs">
            <thead className="bg-gray-50 dark:bg-gray-800/60 text-gray-500 dark:text-gray-400 uppercase">
              <tr>
                <th className="px-4 py-2.5 text-left font-semibold">Capability</th>
                <th className="px-4 py-2.5 text-center font-semibold">Viewer</th>
                <th className="px-4 py-2.5 text-center font-semibold">Operator</th>
                <th className="px-4 py-2.5 text-center font-semibold">Approver</th>
                <th className="px-4 py-2.5 text-center font-semibold">Admin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-700 text-gray-700 dark:text-gray-300">
              {PERMISSION_MATRIX.map((row) => (
                <tr key={row.capability}>
                  <td className="px-4 py-2.5 font-medium">{row.capability}</td>
                  {['viewer', 'operator', 'approver', 'admin'].map((col) => (
                    <td key={col} className="px-4 py-2.5 text-center">
                      {row[col] === true
                        ? '✅'
                        : row[col] === 'conditional'
                          ? '⚙️*'
                          : '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-2.5 bg-gray-50 dark:bg-gray-800/40 text-[11px] text-gray-500 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700">
          * Operator can deploy directly when <code className="font-mono">REQUIRE_CHANGE_APPROVAL=false</code>, or submit for Approver/Admin approval when enabled.
        </div>
      </div>

      <ConfirmationModal
        isOpen={confirmationState.isOpen}
        onClose={confirmationState.onCancel}
        onConfirm={confirmationState.onConfirm}
        title={confirmationState.title}
        message={confirmationState.message}
        confirmText={confirmationState.confirmText}
        cancelText={confirmationState.cancelText}
        type={confirmationState.type}
      />
    </div>
  );
}

export default UserManagement;
