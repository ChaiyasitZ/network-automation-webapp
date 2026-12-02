import express from 'express';
import AuditLog from '../models/AuditLog.js';
import Device from '../models/Device.js';
import { authenticateToken } from '../middleware/auth.js';

const router = express.Router();

router.use(authenticateToken);

// GET /api/audit-logs - List audit events for authenticated user
router.get('/', async (req, res) => {
  try {
    const { action, device_id, status, limit = 50, offset = 0 } = req.query;

    const [{ logs, total, tableReady }, userDevices] = await Promise.all([
      AuditLog.findAllByUser(req.userId, {
        action,
        deviceId: device_id,
        status,
        limit,
        offset,
      }),
      Device.findAllSimpleByUser(req.userId),
    ]);

    const deviceMap = new Map(userDevices.map((d) => [d.id, d]));

    const enrichedLogs = logs.map((entry) => {
      const dev = entry.device_id ? deviceMap.get(entry.device_id) : null;
      return {
        ...entry,
        device_name: dev?.name || entry.details?.device_name || null,
        device_ip: dev?.ip_address || entry.details?.device_ip || null,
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
