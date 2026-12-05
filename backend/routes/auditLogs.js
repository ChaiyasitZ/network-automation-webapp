import express from 'express';
import AuditLog from '../models/AuditLog.js';
import Device from '../models/Device.js';
import User from '../models/User.js';
import { authenticateToken } from '../middleware/auth.js';

const router = express.Router();

router.use(authenticateToken);

// GET /api/audit-logs - List audit events for the team workspace (viewer+)
router.get('/', async (req, res) => {
  try {
    const { action, device_id, status, limit = 50, offset = 0 } = req.query;
    const workspaceId = req.workspaceId;

    const [{ logs, total, tableReady }, workspaceDevices, workspaceUsers] = await Promise.all([
      AuditLog.findAllByWorkspace(workspaceId, {
        action,
        deviceId: device_id,
        status,
        limit,
        offset,
      }),
      Device.findAllSimpleByWorkspace(workspaceId),
      User.findAllByWorkspace(workspaceId).catch(() => []),
    ]);

    const deviceMap = new Map(workspaceDevices.map((d) => [d.id, d]));
    const userMap = new Map(workspaceUsers.map((u) => [u.id, u]));

    const enrichedLogs = logs.map((entry) => {
      const dev = entry.device_id ? deviceMap.get(entry.device_id) : null;
      const actor = entry.userId ? userMap.get(entry.userId) : null;
      return {
        ...entry,
        device_name: dev?.name || entry.details?.device_name || null,
        device_ip: dev?.ip_address || entry.details?.device_ip || null,
        actor_name: actor?.name || null,
        actor_email: actor?.email || null,
        actor_role: actor?.role || null,
      };
    });

    res.json({
      success: true,
      logs: enrichedLogs,
      total,
      limit: Math.min(200, Math.max(1, parseInt(limit) || 50)),
      offset: Math.max(0, parseInt(offset) || 0),
      tableReady,
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch audit logs',
    });
  }
});

export default router;
