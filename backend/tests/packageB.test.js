import { jest, describe, test, expect, afterEach } from '@jest/globals';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config as appConfig } from '../config/config.js';
import app from '../server.js';
import User from '../models/User.js';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import AuditLog from '../models/AuditLog.js';
import defaultSshService, { SSHService } from '../services/sshService.js';
import {
  cleanBackupForRestore,
  parseConfigSections,
  computeCiscoConfigDiff,
  detectArchiveAndRollbackSupport,
} from '../utils/configDiff.js';
import {
  sanitizeMeta,
  requestCorrelationMiddleware,
  getClientIp,
} from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createMockSshConnection(responder) {
  const writtenLines = [];
  const stream = new EventEmitter();
  stream.destroyed = false;
  stream.write = (chunk) => {
    const text = String(chunk).replace(/\r?\n$/, '');
    if (text) writtenLines.push(text);
    queueMicrotask(() => {
      responder(text, stream);
    });
  };
  stream.end = () => {
    stream.destroyed = true;
    queueMicrotask(() => stream.emit('close'));
  };

  const connection = {
    _isReady: true,
    shell: (_opts, cb) => cb(null, stream),
    end: () => {},
  };

  return { connection, stream, writtenLines };
}

describe('Cisco Config Diff & Backup Sanitization (configDiff.js)', () => {
  test('cleanBackupForRestore should strip show running-config metadata headers and retain CLI lines', () => {
    const rawBackup = [
      'Building configuration...',
      '',
      'Current configuration : 1420 bytes',
      '!',
      '! Last configuration change at 10:15:02 UTC Mon Jan 1 2026',
      '! NVRAM config last updated at 10:16:00 UTC Mon Jan 1 2026',
      'version 15.2',
      'boot-start-marker',
      'boot-end-marker',
      '!',
      'hostname R1-EDGE',
      '!',
      'interface GigabitEthernet0/1',
      ' description Uplink',
      ' ip address 10.0.0.1 255.255.255.252',
      '!',
      'end',
      '--More--',
    ].join('\n');

    const cleaned = cleanBackupForRestore(rawBackup);

    expect(cleaned).not.toContain('Building configuration');
    expect(cleaned).not.toContain('Current configuration');
    expect(cleaned).not.toContain('Last configuration change');
    expect(cleaned).not.toContain('NVRAM config last updated');
    expect(cleaned).not.toContain('version 15.2');
    expect(cleaned).not.toContain('boot-start-marker');
    expect(cleaned).not.toContain('--More--');
    expect(cleaned.split('\n')).not.toContain('!');
    expect(cleaned.split('\n')).not.toContain('end');

    expect(cleaned).toContain('hostname R1-EDGE');
    expect(cleaned).toContain('interface GigabitEthernet0/1');
    expect(cleaned).toContain(' ip address 10.0.0.1 255.255.255.252');
  });

  test('parseConfigSections should scope indented subcommands under lowercase section headers and global commands', () => {
    const cfg = [
      'hostname SW-CORE',
      'interface GigabitEthernet0/1',
      ' description Uplink',
      ' switchport mode trunk',
      'exit',
      'ip route 0.0.0.0 0.0.0.0 10.0.0.254',
    ].join('\n');

    const parsed = parseConfigSections(cfg);

    expect(parsed.global.has('hostname sw-core')).toBe(true);
    expect(parsed.global.has('ip route 0.0.0.0 0.0.0.0 10.0.0.254')).toBe(true);
    expect(parsed.sections.has('interface gigabitethernet0/1')).toBe(true);

    const gi01 = parsed.sections.get('interface gigabitethernet0/1');
    expect(gi01.has('description uplink')).toBe(true);
    expect(gi01.has('switchport mode trunk')).toBe(true);
  });

  test('computeCiscoConfigDiff should produce additions (+), removals (-), and unchanged (=) with accurate summary', () => {
    const baseline = [
      'hostname R1',
      'interface GigabitEthernet0/1',
      ' description Old Desc',
      ' ip address 10.1.1.1 255.255.255.0',
      ' shutdown',
    ].join('\n');

    const proposed = [
      'configure terminal',
      'interface GigabitEthernet0/1',
      ' no shutdown',
      ' description New Core Link',
      ' ip address 10.1.1.1 255.255.255.0',
      'end',
    ].join('\n');

    const diff = computeCiscoConfigDiff(baseline, proposed);

    expect(diff.hasBaseline).toBe(true);
    expect(diff.summary).toEqual({
      additions: 1,
      removals: 1,
      unchanged: 2,
      totalProposed: 4,
    });

    const removeLine = diff.lines.find((l) => l.type === 'remove');
    expect(removeLine).toBeDefined();
    expect(removeLine.symbol).toBe('-');
    expect(removeLine.existingLine).toBe('shutdown');
    expect(diff.unifiedText).toContain('= interface GigabitEthernet0/1');
    expect(diff.unifiedText).toContain('-  no shutdown');
    expect(diff.unifiedText).toContain('+  description New Core Link');
    expect(diff.unifiedText).toContain('=  ip address 10.1.1.1 255.255.255.0');
  });

  test('computeCiscoConfigDiff should set hasBaseline false when baseline is empty', () => {
    const diff = computeCiscoConfigDiff('', 'hostname R2\nvlan 10');

    expect(diff.hasBaseline).toBe(false);
    expect(diff.summary.additions).toBe(2);
    expect(diff.summary.unchanged).toBe(0);
  });

  test('detectArchiveAndRollbackSupport should identify NX-OS checkpoint, IOS configure replace, and snapshot fallback', () => {
    const nexusRes = detectArchiveAndRollbackSupport('', 'nexus');
    expect(nexusRes.recommendedMethod).toBe('nxos_checkpoint');
    expect(nexusRes.supportsNxosCheckpoint).toBe(true);

    const iosArchiveCfg = 'archive\n path flash:archive\n maximum 5';
    const iosArchiveRes = detectArchiveAndRollbackSupport(iosArchiveCfg, 'router');
    expect(iosArchiveRes.hasArchiveConfig).toBe(true);
    expect(iosArchiveRes.recommendedMethod).toBe('configure_replace');

    const iosNoArchiveRes = detectArchiveAndRollbackSupport('hostname R1', 'switch');
    expect(iosNoArchiveRes.hasArchiveConfig).toBe(false);
    expect(iosNoArchiveRes.recommendedMethod).toBe('pre_change_snapshot');
  });
});

describe('Structured Logger, Correlation & Sanitization (logger.js)', () => {
  test('sanitizeMeta should recursively redact sensitive keys and mask Cisco CLI secrets in strings', () => {
    const input = {
      password: 'top-secret-password',
      nested: {
        enable_password: 'enable-pw',
        apiKey: 'AIza-test-key',
        authorization: 'Bearer abc.def',
        token: 'jwt-token',
        secret: 'oauth-secret',
        cli: 'enable secret 5 $1$hash$val\nsnmp-server community publicRO RO',
      },
      items: ['normal', { password: 'hidden' }],
    };

    const sanitized = sanitizeMeta(input);

    expect(sanitized.password).toBe('[REDACTED]');
    expect(sanitized.nested.enable_password).toBe('[REDACTED]');
    expect(sanitized.nested.apiKey).toBe('[REDACTED]');
    expect(sanitized.nested.authorization).toBe('[REDACTED]');
    expect(sanitized.nested.token).toBe('[REDACTED]');
    expect(sanitized.nested.secret).toBe('[REDACTED]');
    expect(sanitized.nested.cli).not.toContain('$1$hash$val');
    expect(sanitized.nested.cli).not.toContain('publicRO');
    expect(sanitized.items[0]).toBe('normal');
    expect(sanitized.items[1].password).toBe('[REDACTED]');
  });

  test('requestCorrelationMiddleware should preserve incoming x-request-id or generate a UUID', () => {
    const headersSet = {};
    const res = {
      setHeader: (k, v) => {
        headersSet[k] = v;
      },
    };

    let nextCalled = 0;
    const reqWithId = { headers: { 'x-request-id': 'req-custom-123' } };
    requestCorrelationMiddleware(reqWithId, res, () => {
      nextCalled++;
    });

    expect(reqWithId.requestId).toBe('req-custom-123');
    expect(headersSet['X-Request-Id']).toBe('req-custom-123');
    expect(nextCalled).toBe(1);

    const reqWithoutId = { headers: {} };
    requestCorrelationMiddleware(reqWithoutId, res, () => {
      nextCalled++;
    });

    expect(reqWithoutId.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(headersSet['X-Request-Id']).toBe(reqWithoutId.requestId);
    expect(nextCalled).toBe(2);
  });

  test('getClientIp should extract first x-forwarded-for entry and fall back cleanly', () => {
    expect(
      getClientIp({ headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' }, ip: '127.0.0.1' })
    ).toBe('203.0.113.10');

    expect(getClientIp({ headers: {}, ip: '192.168.1.50' })).toBe('192.168.1.50');
    expect(getClientIp({ headers: {}, socket: { remoteAddress: '10.10.10.2' } })).toBe('10.10.10.2');
  });
});

describe('SSHService Atomic Rollback & Safe Backup Restore (Mocked Stream)', () => {
  test('rollbackViaConfigureReplace should execute IOS configure replace with confirm and save via write memory', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('Router# '));
      } else if (cmd === 'configure replace flash:archive-1 force') {
        stream.emit('data', Buffer.from('This will apply all necessary additions and deletions [confirm] '));
      } else if (cmd === 'y') {
        stream.emit('data', Buffer.from('Total number of passes: 1\r\nRollback Done\r\nRouter# '));
      } else if (cmd === 'write memory') {
        stream.emit('data', Buffer.from('[OK]\r\nRouter# '));
      }
    });

    const result = await ssh.rollbackViaConfigureReplace(
      { id: 'ios-1', type: 'router', ip_address: '10.0.0.10', username: 'admin', password: 'pw' },
      'flash:archive-1',
      { connection }
    );

    ssh.shutdown();

    expect(result.success).toBe(true);
    expect(result.method).toBe('configure_replace');
    expect(result.command).toBe('configure replace flash:archive-1 force');
    expect(writtenLines).toContain('configure replace flash:archive-1 force');
    expect(writtenLines).toContain('y');
    expect(writtenLines).toContain('write memory');
  });

  test('rollbackViaConfigureReplace should execute NX-OS checkpoint rollback and copy running-config startup-config', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('Nexus9k# '));
      } else if (cmd === 'rollback running-config checkpoint cp1') {
        stream.emit('data', Buffer.from('Rollback completed successfully.\r\nNexus9k# '));
      } else if (cmd === 'copy running-config startup-config') {
        stream.emit('data', Buffer.from('[########################################] 100%\r\nNexus9k# '));
      }
    });

    const result = await ssh.rollbackViaConfigureReplace(
      { id: 'nx-1', type: 'nexus', ip_address: '10.0.0.11', username: 'admin', password: 'pw' },
      'cp1',
      { connection }
    );

    ssh.shutdown();

    expect(result.success).toBe(true);
    expect(result.method).toBe('nxos_checkpoint');
    expect(result.command).toBe('rollback running-config checkpoint cp1');
    expect(writtenLines).toContain('rollback running-config checkpoint cp1');
    expect(writtenLines).toContain('copy running-config startup-config');
    expect(writtenLines).not.toContain('write memory');
  });

  test('rollbackViaConfigureReplace should reject on CLI error/rollback aborted without saving NVRAM', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('Router# '));
      } else if (cmd.startsWith('configure replace')) {
        stream.emit('data', Buffer.from('%Rollback aborted - unable to open archive\r\nRouter# '));
      }
    });

    await expect(
      ssh.rollbackViaConfigureReplace(
        { id: 'ios-err', type: 'router', ip_address: '10.0.0.12', username: 'admin', password: 'pw' },
        'flash:missing',
        { connection }
      )
    ).rejects.toThrow(/Atomic rollback failed/i);

    ssh.shutdown();

    expect(writtenLines).not.toContain('write memory');
    expect(writtenLines).not.toContain('copy running-config startup-config');
  });

  test('restoreBackupSafely should sanitize metadata headers before applying commands and delegate when checkpointPath is set', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const rawBackup = [
      'Building configuration...',
      'Current configuration : 300 bytes',
      'version 15.2',
      '!',
      'hostname R1-RESTORED',
      'vlan 50',
      'end',
    ].join('\n');

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('Switch# '));
      } else if (cmd === 'configure terminal') {
        stream.emit('data', Buffer.from('Switch(config)# '));
      } else if (cmd === 'end' || cmd === 'write memory') {
        stream.emit('data', Buffer.from('Switch# '));
      } else {
        stream.emit('data', Buffer.from('Switch(config)# '));
      }
    });

    const restoreResult = await ssh.restoreBackupSafely(
      { id: 'sw-1', type: 'switch', ip_address: '10.0.0.13', username: 'admin', password: 'pw' },
      rawBackup,
      { connection }
    );

    expect(restoreResult.success).toBe(true);
    expect(restoreResult.method).toBe('cleaned_backup_restore');
    expect(restoreResult.cleanedLineCount).toBe(2);
    expect(writtenLines).toContain('hostname R1-RESTORED');
    expect(writtenLines).toContain('vlan 50');
    expect(writtenLines).not.toContain('Building configuration...');
    expect(writtenLines).not.toContain('version 15.2');

    // Empty/metadata-only backup should reject cleanly
    await expect(
      ssh.restoreBackupSafely(
        { id: 'sw-1', type: 'switch', ip_address: '10.0.0.13', username: 'admin', password: 'pw' },
        'Building configuration...\n!\nend',
        { connection }
      )
    ).rejects.toThrow(/no valid CLI commands/i);

    // Checkpoint delegation path
    let cpInit = false;
    const { connection: cpConn, writtenLines: cpWritten } = createMockSshConnection((cmd, stream) => {
      if (!cpInit) {
        cpInit = true;
        stream.emit('data', Buffer.from('Router# '));
      } else if (cmd.startsWith('configure replace') || cmd === 'write memory') {
        stream.emit('data', Buffer.from('Router# '));
      }
    });

    const cpResult = await ssh.restoreBackupSafely(
      { id: 'ios-cp', type: 'router', ip_address: '10.0.0.14', username: 'admin', password: 'pw' },
      rawBackup,
      { checkpointPath: 'flash:cp-safe', connection: cpConn }
    );

    ssh.shutdown();

    expect(cpResult.success).toBe(true);
    expect(cpResult.method).toBe('configure_replace');
    expect(cpWritten).toContain('configure replace flash:cp-safe force');
  });
});

describe('Package B Supabase SQL Schema & Migration Scripts', () => {
  test('migration_package_b.sql and schema.sql should define pre_change backups, rollback tracking, audit_logs, and RLS', () => {
    const supabaseDir = path.resolve(__dirname, '../supabase');
    const migrationSql = fs.readFileSync(path.join(supabaseDir, 'migration_package_b.sql'), 'utf8');
    const schemaSql = fs.readFileSync(path.join(supabaseDir, 'schema.sql'), 'utf8');

    for (const sql of [migrationSql, schemaSql]) {
      expect(sql).toContain('pre_change');
      expect(sql).toContain('pre_change_backup_id');
      expect(sql).toContain('rollback_checkpoint');
      expect(sql).toContain('public.audit_logs');
      expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    }
  });
});

describe('Configuration Edit & Deploy Override Sync (routes/configurations.js)', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const deviceId = '22222222-2222-4222-8222-222222222222';
  const configId = '33333333-3333-4333-8333-333333333333';

  function signTestToken() {
    return jwt.sign({ userId, email: 'netops@example.com' }, appConfig.auth.jwtSecret, {
      expiresIn: '1h',
    });
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('PUT /api/configurations/:id should validate input and persist edited configuration', async () => {
    const token = signTestToken();
    jest.spyOn(User, 'findById').mockResolvedValue({
      id: userId,
      email: 'netops@example.com',
      isActive: true,
      role: 'user',
    });
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    const invalidUuidRes = await request(app)
      .put('/api/configurations/not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .send({ generated_config: 'hostname R1' });
    expect(invalidUuidRes.status).toBe(400);

    const emptyBodyRes = await request(app)
      .put(`/api/configurations/${configId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ generated_config: '   ' });
    expect(emptyBodyRes.status).toBe(400);

    jest.spyOn(ConfigurationHistory, 'findOneByWorkspace').mockResolvedValue({
      id: configId,
      user_id: userId,
      device_id: deviceId,
      status: 'generated',
      generated_config: 'hostname OLD',
    });
    jest.spyOn(Device, 'findOneByWorkspace').mockResolvedValue({
      id: deviceId,
      name: 'R1-CORE',
      ip_address: '10.0.0.1',
      type: 'router',
    });
    const updateSpy = jest.spyOn(ConfigurationHistory, 'updateById').mockResolvedValue({
      id: configId,
      generated_config: 'hostname R1-EDITED',
      deployment_config: 'hostname R1-EDITED',
      status: 'generated',
    });

    const validRes = await request(app)
      .put(`/api/configurations/${configId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ generated_config: '  hostname R1-EDITED  ' });

    expect(validRes.status).toBe(200);
    expect(validRes.body.success).toBe(true);
    expect(validRes.body.safety.allowed).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(configId, {
      generated_config: 'hostname R1-EDITED',
      deployment_config: 'hostname R1-EDITED',
    });
  });

  test('POST /api/configurations/apply with override_config should deploy and persist the edited config', async () => {
    const token = signTestToken();
    jest.spyOn(User, 'findById').mockResolvedValue({
      id: userId,
      email: 'netops@example.com',
      isActive: true,
      role: 'user',
    });
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);
    jest.spyOn(ConfigurationHistory, 'findOneByWorkspace').mockResolvedValue({
      id: configId,
      user_id: userId,
      device_id: deviceId,
      status: 'generated',
      generated_config: 'hostname STALE-AI-CONFIG',
      deployment_config: 'hostname STALE-AI-CONFIG',
    });
    jest.spyOn(Device, 'findOneByWorkspace').mockResolvedValue({
      id: deviceId,
      name: 'R1-CORE',
      ip_address: '10.0.0.1',
      type: 'router',
    });
    const updateSpy = jest.spyOn(ConfigurationHistory, 'updateById').mockResolvedValue({
      id: configId,
      status: 'deployed',
    });
    const sshSpy = jest.spyOn(defaultSshService, 'sendConfigCommands').mockResolvedValue({
      success: true,
      output: 'OK',
      sessionReused: false,
    });

    const applyRes = await request(app)
      .post('/api/configurations/apply')
      .set('Authorization', `Bearer ${token}`)
      .send({
        configuration_id: configId,
        skip_backup: true,
        override_config: 'hostname R1-EDITED-FINAL',
      });

    expect(applyRes.status).toBe(200);
    expect(applyRes.body.success).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(configId, {
      generated_config: 'hostname R1-EDITED-FINAL',
      deployment_config: 'hostname R1-EDITED-FINAL',
    });
    expect(sshSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: deviceId }),
      'hostname R1-EDITED-FINAL'
    );
  });
});
