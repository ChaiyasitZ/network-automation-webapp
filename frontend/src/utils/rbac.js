export const VALID_ROLES = ['viewer', 'operator', 'approver', 'admin'];

export const ROLE_META = {
  viewer: {
    label: 'Viewer',
    description: 'Read-only access to dashboards, devices, history, backups, and audit logs.',
    badgeClass: 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300',
  },
  operator: {
    label: 'Operator',
    description: 'Can generate/edit configs, run Dry-Run, create backups, test SSH, and deploy (subject to approval policy).',
    badgeClass: 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300',
  },
  approver: {
    label: 'Approver',
    description: 'All Operator abilities plus approving/rejecting change requests, deploying, and rolling back.',
    badgeClass: 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300',
  },
  admin: {
    label: 'Admin',
    description: 'Full access including device inventory CRUD, backup restore/delete, history deletion, and team role management.',
    badgeClass: 'bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300',
  },
};

export function normalizeRole(role) {
  if (!role) return 'viewer';
  const normalized = String(role).toLowerCase().trim();
  if (normalized === 'user') return 'operator';
  return VALID_ROLES.includes(normalized) ? normalized : 'viewer';
}

export function hasRole(userRole, ...allowedRoles) {
  const current = normalizeRole(userRole);
  const flat = allowedRoles.flat().map((r) => normalizeRole(r));
  return flat.includes(current);
}

const STATIC_PERMISSIONS = {
  'devices:read': ['viewer', 'operator', 'approver', 'admin'],
  'devices:ssh': ['operator', 'approver', 'admin'],
  'devices:write': ['admin'],

  'configs:read': ['viewer', 'operator', 'approver', 'admin'],
  'configs:generate': ['operator', 'approver', 'admin'],
  'configs:edit': ['operator', 'approver', 'admin'],
  'configs:dry_run': ['operator', 'approver', 'admin'],
  'configs:request_approval': ['operator', 'approver', 'admin'],
  'configs:approve': ['approver', 'admin'],
  'configs:delete': ['admin'],

  'backups:read': ['viewer', 'operator', 'approver', 'admin'],
  'backups:create': ['operator', 'approver', 'admin'],
  'backups:restore': ['admin'],
  'backups:delete': ['admin'],

  'audit:read': ['viewer', 'operator', 'approver', 'admin'],
  'users:manage': ['admin'],
};

export function canPerform(userRole, permission, policy = {}) {
  const current = normalizeRole(userRole);
  const requireApproval = Boolean(policy?.requireChangeApproval);

  if (permission === 'configs:deploy' || permission === 'configs:rollback') {
    if (current === 'approver' || current === 'admin') return true;
    if (current === 'operator') return !requireApproval;
    return false;
  }

  const allowed = STATIC_PERMISSIONS[permission];
  if (!allowed) return false;
  return allowed.includes(current);
}

export function canDeployConfiguration(userRole, configuration, policy = {}) {
  const current = normalizeRole(userRole);
  if (current === 'approver' || current === 'admin') return true;
  if (current !== 'operator') return false;
  if (!policy?.requireChangeApproval) return true;
  return configuration?.approval_status === 'approved';
}
