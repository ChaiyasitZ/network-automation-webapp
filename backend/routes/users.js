import express from 'express';
import User, { VALID_ROLES } from '../models/User.js';
import RefreshSession from '../models/RefreshSession.js';
import AuditLog from '../models/AuditLog.js';
import {
  authenticateToken,
  requireRole,
  invalidateUserAuthCache,
} from '../middleware/auth.js';
import { isValidUuid } from '../lib/supabase.js';
import { getClientIp } from '../utils/logger.js';
import { config } from '../config/config.js';

const router = express.Router();

// All user management endpoints require authenticated admin
router.use(authenticateToken);
router.use(requireRole('admin'));

// GET /api/users - List users in current workspace
router.get('/', async (req, res) => {
  try {
    const users = await User.findAllByWorkspace(req.workspaceId);
    res.json({
      success: true,
      workspaceId: req.workspaceId,
      roles: VALID_ROLES,
      policy: {
        requireChangeApproval: Boolean(config.auth.requireChangeApproval),
      },
      users: users.map(User.toSafeObject),
    });
  } catch (error) {
    console.error('Error listing workspace users:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to load workspace users',
    });
  }
});

// PUT /api/users/:id/role - Update a team member's RBAC role
router.put('/:id/role', async (req, res) => {
  try {
    const { id } = req.params;
    const role = typeof req.body?.role === 'string' ? req.body.role.toLowerCase().trim() : '';

    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID format',
      });
    }

    if (!VALID_ROLES.includes(role)) {
      return res.status(400).json({
        success: false,
        message: `Invalid role. Allowed values: ${VALID_ROLES.join(', ')}`,
      });
    }

    const target = await User.findOneByWorkspace(id, req.workspaceId);
    if (!target) {
      return res.status(404).json({
        success: false,
        message: 'User not found in workspace',
      });
    }

    // Prevent locking out the workspace by demoting the last active admin
    if (target.role === 'admin' && role !== 'admin' && target.isActive) {
      const activeAdmins = await User.countActiveAdmins(req.workspaceId);
      if (activeAdmins <= 1) {
        return res.status(400).json({
          success: false,
          message: 'Cannot demote the last active admin in this workspace',
          code: 'LAST_ADMIN_PROTECTED',
        });
      }
    }

    const updated = await User.updateRole(id, req.workspaceId, role);
    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'User not found in workspace',
      });
    }

    invalidateUserAuthCache(id);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      action: 'user.role_updated',
      resourceType: 'user',
      resourceId: id,
      status: 'success',
      summary: `Changed role for ${updated.email} from ${target.role} to ${updated.role}`,
      details: {
        target_email: updated.email,
        previous_role: target.role,
        new_role: updated.role,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: `Updated ${updated.name}'s role to ${updated.role}`,
      user: User.toSafeObject(updated),
    });
  } catch (error) {
    console.error('Error updating user role:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to update user role',
    });
  }
});

// PUT /api/users/:id/status - Activate or deactivate a workspace user
router.put('/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { is_active: isActive } = req.body || {};

    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID format',
      });
    }

    if (typeof isActive !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'is_active boolean is required',
      });
    }

    if (id === req.userId && !isActive) {
      return res.status(400).json({
        success: false,
        message: 'You cannot deactivate your own account',
      });
    }

    const target = await User.findOneByWorkspace(id, req.workspaceId);
    if (!target) {
      return res.status(404).json({
        success: false,
        message: 'User not found in workspace',
      });
    }

    if (target.role === 'admin' && !isActive && target.isActive) {
      const activeAdmins = await User.countActiveAdmins(req.workspaceId);
      if (activeAdmins <= 1) {
        return res.status(400).json({
          success: false,
          message: 'Cannot deactivate the last active admin in this workspace',
          code: 'LAST_ADMIN_PROTECTED',
        });
      }
    }

    const updated = await User.updateActiveStatus(id, req.workspaceId, isActive);
    invalidateUserAuthCache(id);

    if (!isActive) {
      await RefreshSession.revokeAllForUser(id);
    }

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      action: 'user.status_updated',
      resourceType: 'user',
      resourceId: id,
      status: 'success',
      summary: `${isActive ? 'Activated' : 'Deactivated'} user ${updated.email}`,
      details: {
        target_email: updated.email,
        is_active: isActive,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: `User ${updated.name} ${isActive ? 'activated' : 'deactivated'}`,
      user: User.toSafeObject(updated),
    });
  } catch (error) {
    console.error('Error updating user status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update user status',
    });
  }
});

// DELETE /api/users/:id - Delete a workspace user (team devices/backups/history are preserved via ON DELETE SET NULL)
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID format',
      });
    }

    if (id === req.userId) {
      return res.status(400).json({
        success: false,
        message: 'You cannot delete your own account',
      });
    }

    const target = await User.findOneByWorkspace(id, req.workspaceId);
    if (!target) {
      return res.status(404).json({
        success: false,
        message: 'User not found in workspace',
      });
    }

    if (target.role === 'admin' && target.isActive) {
      const activeAdmins = await User.countActiveAdmins(req.workspaceId);
      if (activeAdmins <= 1) {
        return res.status(400).json({
          success: false,
          message: 'Cannot delete the last active admin in this workspace',
          code: 'LAST_ADMIN_PROTECTED',
        });
      }
    }

    await RefreshSession.revokeAllForUser(id);
    const deleted = await User.deleteByIdAndWorkspace(id, req.workspaceId);
    invalidateUserAuthCache(id);

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      action: 'user.deleted',
      resourceType: 'user',
      resourceId: id,
      status: 'success',
      summary: `Removed user ${deleted?.email || target.email} from workspace (team inventory preserved)`,
      details: {
        target_email: deleted?.email || target.email,
        target_role: target.role,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: `Removed user ${target.email}. Team devices, backups, and configuration history remain preserved.`,
    });
  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete user',
    });
  }
});

export default router;
