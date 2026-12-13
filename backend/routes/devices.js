import express from 'express';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AuditLog from '../models/AuditLog.js';
import sshService from '../services/sshService.js';
import { getDriverForDevice, listSupportedProtocols } from '../services/drivers/DriverFactory.js';
import { authenticateToken, requireRole } from '../middleware/auth.js';
import { getOrSetCache, invalidateCache, CacheKeys } from '../lib/cache.js';
import { isValidUuid } from '../lib/supabase.js';
import { deviceSchema, deviceUpdateSchema } from '../validators/deviceValidator.js';
import { getClientIp } from '../utils/logger.js';

const router = express.Router();

// Apply authentication to all routes
router.use(authenticateToken);

// GET /api/devices - Get all workspace devices (viewer, operator, approver, admin)
router.get('/', async (req, res) => {
  try {
    const { status, type, limit = 50, offset = 0, noCache } = req.query;
    const workspaceId = req.workspaceId;

    const cacheKey = `${CacheKeys.devices(workspaceId)}:${status || 'all'}:${type || 'all'}:${limit}:${offset}`;

    const fetchDevices = async () => {
      const { devices, total } = await Device.findAllByWorkspace(workspaceId, {
        status,
        type,
        limit,
        offset,
      });

      const deviceIds = devices.map((d) => d.id);
      const statsMap = await ConfigurationHistory.findStatsByDeviceIds(deviceIds);

      const enhancedDevices = devices.map((device) => {
        const stats = statsMap.get(device.id) || {
          total_configs: 0,
          deployed_configs: 0,
          last_config_date: null,
        };
        return {
          ...Device.stripSecrets(device),
          id: device.id,
          total_configs: stats.total_configs,
          deployed_configs: stats.deployed_configs,
          last_config_date: stats.last_config_date,
        };
      });

      return { devices: enhancedDevices, total };
    };

    const result = noCache
      ? await fetchDevices()
      : await getOrSetCache(cacheKey, fetchDevices, 30);

    res.json({
      success: true,
      devices: result.devices,
      total: result.total,
      limit: parseInt(limit),
      offset: parseInt(offset),
    });
  } catch (error) {
    console.error('Error fetching devices:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch devices',
    });
  }
});

// GET /api/devices/sessions/stats - Get SSH session statistics
router.get('/sessions/stats', async (req, res) => {
  try {
    const stats = sshService.getSessionStats();
    res.json({
      success: true,
      message: 'SSH session statistics retrieved',
      stats: {
        activePersistentSessions: stats.activePersistentSessions,
        pooledSessions: stats.pooledSessions,
        sessions: stats.sessions,
      },
    });
  } catch (error) {
    console.error('Error fetching session stats:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch session statistics',
    });
  }
});

// GET /api/devices/stats/summary - Get devices summary statistics
router.get('/stats/summary', async (req, res) => {
  try {
    const stats = await Device.getSummaryStatsByWorkspace(req.workspaceId);
    res.json({
      success: true,
      stats,
    });
  } catch (error) {
    console.error('Error fetching device stats:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch device statistics',
    });
  }
});

// GET /api/devices/ssh/status-all - Get SSH status for all workspace devices
router.get('/ssh/status-all', async (req, res) => {
  try {
    const devices = await Device.findAllSimpleByWorkspace(req.workspaceId);

    const statusList = devices.map((device) => {
      const sessionKey = `${device.id}_persistent`;
      const session = sshService.persistentSessions?.get(sessionKey);
      const isConnected = !!(session && sshService.isSessionValid?.(session));

      return {
        device_id: device.id,
        device_name: device.name,
        ssh_status: isConnected ? 'connected' : 'disconnected',
        is_connected: isConnected,
        connected_at: isConnected ? device.ssh_connected_at : null,
        session_id: isConnected ? device.ssh_session_id : null,
      };
    });

    res.json({
      success: true,
      devices: statusList,
    });
  } catch (error) {
    console.error('Error getting SSH status for all devices:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get SSH status',
    });
  }
});

// GET /api/devices/:id - Get single device
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const device = await Device.findOneByWorkspace(id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    res.json({
      success: true,
      device: Device.stripSecrets(device),
    });
  } catch (error) {
    console.error('Error fetching device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch device',
    });
  }
});

// POST /api/devices - Create new device (admin only)
router.post('/', requireRole('admin'), async (req, res) => {
  try {
    const { error, value } = deviceSchema.validate(req.body);

    if (error) {
      console.error('❌ Device validation error:', error.details);
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
        validationMessage: error.details.map((d) => d.message).join(', '),
      });
    }

    const existingDevice = await Device.findDuplicateIpInWorkspace(
      req.workspaceId,
      value.ip_address
    );
    if (existingDevice) {
      return res.status(400).json({
        success: false,
        message: 'Device with this IP address already exists in this workspace',
      });
    }

    const existingName = await Device.findDuplicateNameInWorkspace(req.workspaceId, value.name);
    if (existingName) {
      return res.status(400).json({
        success: false,
        message: 'Device with this name already exists in this workspace',
      });
    }

    const device = await Device.create({
      ...value,
      userId: req.userId,
      workspaceId: req.workspaceId,
    });
    invalidateCache(CacheKeys.devices(req.workspaceId));

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device.id,
      action: 'device.create',
      resourceType: 'device',
      resourceId: device.id,
      status: 'success',
      summary: `Added device "${device.name}" (${device.ip_address})`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        type: device.type,
        layer: device.layer || null,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.status(201).json({
      success: true,
      device: Device.stripSecrets(device),
      message: 'Device created successfully',
    });
  } catch (error) {
    console.error('Error creating device:', error);
    if (error.code === '23505') {
      return res.status(400).json({
        success: false,
        message: 'Device with this IP address or name already exists',
      });
    }
    res.status(500).json({
      success: false,
      message: 'Failed to create device',
    });
  }
});

// PUT /api/devices/:id - Update device (admin only)
router.put('/:id', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const { error, value } = deviceUpdateSchema.validate(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        details: error.details,
      });
    }

    if (value.password === '') {
      delete value.password;
    }

    if (value.type && value.type !== 'switch') {
      delete value.layer;
    }

    if (value.ip_address) {
      const existingDevice = await Device.findDuplicateIpInWorkspace(
        req.workspaceId,
        value.ip_address,
        id
      );
      if (existingDevice) {
        return res.status(400).json({
          success: false,
          message: 'Device with this IP address already exists in this workspace',
        });
      }
    }

    if (value.name) {
      const existingName = await Device.findDuplicateNameInWorkspace(
        req.workspaceId,
        value.name,
        id
      );
      if (existingName) {
        return res.status(400).json({
          success: false,
          message: 'Device with this name already exists in this workspace',
        });
      }
    }

    const device = await Device.updateByIdAndWorkspace(id, req.workspaceId, value);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    invalidateCache(CacheKeys.devices(req.workspaceId));

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: device.id,
      action: 'device.update',
      resourceType: 'device',
      resourceId: device.id,
      status: 'success',
      summary: `Updated device "${device.name}" (${device.ip_address})`,
      details: {
        device_name: device.name,
        device_ip: device.ip_address,
        updated_fields: Object.keys(value),
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      device: Device.stripSecrets(device),
      message: 'Device updated successfully',
    });
  } catch (error) {
    console.error('Error updating device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update device',
      details: error.message,
    });
  }
});

// DELETE /api/devices/:id - Delete device (admin only)
router.delete('/:id', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const device = await Device.deleteByIdAndWorkspace(id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    invalidateCache(CacheKeys.devices(req.workspaceId));

    await AuditLog.record({
      userId: req.userId,
      workspaceId: req.workspaceId,
      deviceId: null,
      action: 'device.delete',
      resourceType: 'device',
      resourceId: id,
      status: 'success',
      summary: `Deleted device "${device.name}"`,
      details: {
        device_id: id,
        device_name: device.name,
      },
      ipAddress: getClientIp(req),
      requestId: req.requestId,
    });

    res.json({
      success: true,
      message: 'Device deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting device:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete device',
    });
  }
});

// GET /api/devices/:id/status - Get device status
router.get('/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const device = await Device.findOneByWorkspace(id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    res.json({
      success: true,
      device: {
        id: device.id,
        _id: device.id,
        name: device.name,
        type: device.type,
        ip_address: device.ip_address,
        status: device.status,
        last_checked: new Date().toISOString(),
        connection_status: device.status,
      },
    });
  } catch (error) {
    console.error('Error checking device status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check device status',
    });
  }
});

// GET /api/devices/protocols - List supported transport protocols (viewer+)
router.get('/protocols', (req, res) => {
  res.json({
    success: true,
    protocols: listSupportedProtocols(),
  });
});

// POST /api/devices/:id/test - Test device connectivity via configured protocol driver (SSH / RESTCONF)
router.post('/:id/test', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const device = await Device.findOneByWorkspace(id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    let testResult;
    let activeProtocol = device.protocol || 'ssh';
    try {
      const driver = getDriverForDevice(device);
      activeProtocol = driver.protocol;
      testResult = await driver.testConnection(device);
    } catch (error) {
      testResult = {
        success: false,
        protocol: activeProtocol,
        message: error.message,
      };
    }

    if (!testResult || typeof testResult !== 'object') {
      testResult = {
        success: false,
        protocol: activeProtocol,
        message: 'Device driver returned invalid response',
      };
    }

    if (testResult.success === undefined) {
      testResult.success = false;
    }

    const newStatus = testResult.success ? 'active' : 'error';
    try {
      await Device.updateByIdAndWorkspace(id, req.workspaceId, { status: newStatus });
      invalidateCache(CacheKeys.devices(req.workspaceId));
    } catch (updateError) {
      console.warn('Failed to update device status:', updateError.message);
    }

    const protoLabel = activeProtocol.toUpperCase();
    res.json({
      success: testResult.success,
      protocol: activeProtocol,
      message: testResult.success
        ? `${protoLabel} connection test successful`
        : `${protoLabel} connection test failed`,
      connectionTest: testResult,
      deviceStatus: newStatus,
    });
  } catch (error) {
    console.error('Error testing device connection:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to test device connection',
      error: error.message,
    });
  }
});

// POST /api/devices/:id/ssh/connect - Connect SSH session (operator+)
router.post('/:id/ssh/connect', requireRole('operator', 'approver', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const device = await Device.findOneByWorkspace(id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    console.log(`🔌 Connecting persistent SSH session to ${device.name} (${device.ip_address})`);

    try {
      await Device.updateByIdAndWorkspace(id, req.workspaceId, { ssh_status: 'connecting' });
      invalidateCache(CacheKeys.devices(req.workspaceId));

      const session = await sshService.getOrCreatePersistentSession(device);

      await Device.updateByIdAndWorkspace(id, req.workspaceId, {
        status: 'active',
        ssh_status: 'connected',
        ssh_connected_at: new Date().toISOString(),
        ssh_session_id: session.sessionKey,
      });
      invalidateCache(CacheKeys.devices(req.workspaceId));

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'device.ssh_connect',
        resourceType: 'device',
        resourceId: device.id,
        status: 'success',
        summary: `Connected persistent SSH session to ${device.name}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
          is_privileged: session.isPrivileged,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      res.json({
        success: true,
        message: `SSH session connected to ${device.name}`,
        session: {
          session_id: session.sessionKey,
          device_name: device.name,
          device_ip: device.ip_address,
          is_privileged: session.isPrivileged,
          connected_at: new Date(session.createdAt).toISOString(),
          use_count: session.useCount,
        },
      });
    } catch (connectionError) {
      await Device.updateByIdAndWorkspace(id, req.workspaceId, {
        status: 'error',
        ssh_status: 'error',
      });
      invalidateCache(CacheKeys.devices(req.workspaceId));

      res.status(500).json({
        success: false,
        message: `Failed to connect SSH session: ${connectionError.message}`,
        error: connectionError.message,
      });
    }
  } catch (error) {
    console.error('Error connecting SSH session:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to connect SSH session',
    });
  }
});

// POST /api/devices/:id/ssh/disconnect - Disconnect SSH session (operator+)
router.post(
  '/:id/ssh/disconnect',
  requireRole('operator', 'approver', 'admin'),
  async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidUuid(id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid device ID format',
        });
      }

      const device = await Device.findOneByWorkspace(id, req.workspaceId);
      if (!device) {
        return res.status(404).json({
          success: false,
          message: 'Device not found',
        });
      }

      console.log(`🔌 Disconnecting SSH session from ${device.name} (${device.ip_address})`);

      const sessionKey = `${id}_persistent`;
      const session = sshService.persistentSessions?.get(sessionKey);
      if (session) {
        if (session.connection) session.connection.end();
        sshService.persistentSessions.delete(sessionKey);
      }

      await Device.updateByIdAndWorkspace(id, req.workspaceId, {
        status: 'inactive',
        ssh_status: 'disconnected',
        ssh_connected_at: null,
        ssh_session_id: null,
      });
      invalidateCache(CacheKeys.devices(req.workspaceId));

      await AuditLog.record({
        userId: req.userId,
        workspaceId: req.workspaceId,
        deviceId: device.id,
        action: 'device.ssh_disconnect',
        resourceType: 'device',
        resourceId: device.id,
        status: 'success',
        summary: `Disconnected SSH session from ${device.name}`,
        details: {
          device_name: device.name,
          device_ip: device.ip_address,
        },
        ipAddress: getClientIp(req),
        requestId: req.requestId,
      });

      res.json({
        success: true,
        message: `SSH session disconnected from ${device.name}`,
      });
    } catch (error) {
      console.error('Error disconnecting SSH session:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to disconnect SSH session',
      });
    }
  }
);

// GET /api/devices/:id/ssh/status - Get SSH session status with performance metrics
router.get('/:id/ssh/status', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid device ID format',
      });
    }

    const device = await Device.findOneByWorkspace(id, req.workspaceId);
    if (!device) {
      return res.status(404).json({
        success: false,
        message: 'Device not found',
      });
    }

    const sessionKey = `${id}_persistent`;
    const session = sshService.persistentSessions?.get(sessionKey);

    const deviceSessions = sshService.sessionPool?.get(id) || [];
    const poolSessions = deviceSessions.filter((s) => sshService.isSessionValid?.(s));

    const isConnected = !!(session && sshService.isSessionValid?.(session));

    res.json({
      success: true,
      device: {
        name: device.name,
        ip_address: device.ip_address,
        status: device.status,
      },
      ssh_session: {
        is_connected: isConnected,
        session_id: session?.sessionKey || null,
        connected_at: session ? new Date(session.createdAt).toISOString() : null,
        last_used: session ? new Date(session.lastUsed).toISOString() : null,
        use_count: session?.useCount || 0,
        is_privileged: session?.isPrivileged || false,
        user_mode_only: session?.userModeOnly || false,
        is_busy: session?.busy || false,
        connection_age: session ? Math.round((Date.now() - session.createdAt) / 1000) : 0,
        performance: session?.performance || null,
        recent_commands: session?.commandHistory?.slice(-3) || [],
      },
      session_pool: {
        total_sessions: poolSessions.length,
        available_sessions: poolSessions.filter((s) => !s.busy).length,
        busy_sessions: poolSessions.filter((s) => s.busy).length,
      },
    });
  } catch (error) {
    console.error('Error getting SSH session status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get SSH session status',
    });
  }
});

export default router;
