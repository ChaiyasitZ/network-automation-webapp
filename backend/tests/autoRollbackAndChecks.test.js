import { describe, test, expect, jest, afterEach } from '@jest/globals';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../server.js';
import { config as appConfig } from '../config/config.js';
import { clearUserAuthCache } from '../middleware/auth.js';
import defaultSshService, { SSHService } from '../services/sshService.js';
import llmService from '../services/llmService.js';
import User from '../models/User.js';
import Device from '../models/Device.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import AuditLog from '../models/AuditLog.js';
import {
  parseIpInterfaceBrief,
  parseOspfNeighbors,
  parseBgpSummary,
  compareOperationalSnapshots,
} from '../utils/operationalChecks.js';
import { listTemplates, renderTemplate } from '../templates/ciscoTemplates.js';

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

describe('Milestone 3 — SSH Revert Timer (Dead-Man\'s Switch) & Rollback Helpers', () => {
  test('sendConfigCommands uses configure terminal revert timer, confirms, and saves to NVRAM', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('R1# '));
      } else if (cmd === 'configure terminal revert timer 3') {
        stream.emit('data', Buffer.from('Rollback Confirmed Change: Backing up config\r\nR1(config)# '));
      } else if (cmd === 'end' || cmd === 'configure confirm' || cmd === 'write memory') {
        stream.emit('data', Buffer.from('[OK]\r\nR1# '));
      } else {
        stream.emit('data', Buffer.from('R1(config)# '));
      }
    });

    const result = await ssh.sendConfigCommands(
      { id: 'r1', type: 'router', ip_address: '10.10.0.1', username: 'admin', password: 'pw' },
      'hostname R1-SAFE',
      { connection, revertTimerMinutes: 3 }
    );

    ssh.shutdown();
    expect(result.success).toBe(true);
    expect(result.revertTimerActive).toBe(true);
    expect(result.revertConfirmed).toBe(true);
    expect(result.pendingConfirm).toBe(false);
    expect(result.savedToNvram).toBe(true);
    expect(writtenLines).toContain('configure terminal revert timer 3');
    expect(writtenLines).toContain('configure confirm');
    expect(writtenLines).toContain('write memory');
  });

  test('sendConfigCommands with deferConfirm/deferSave leaves revert timer pending for post-check', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('R1# '));
      } else if (cmd === 'configure terminal revert timer 5') {
        stream.emit('data', Buffer.from('R1(config)# '));
      } else if (cmd === 'end') {
        stream.emit('data', Buffer.from('R1# '));
      } else {
        stream.emit('data', Buffer.from('R1(config)# '));
      }
    });

    const result = await ssh.sendConfigCommands(
      { id: 'r1', type: 'router', ip_address: '10.10.0.1', username: 'admin', password: 'pw' },
      'hostname R1-DEFERRED',
      { connection, revertTimerMinutes: 5, deferConfirm: true, deferSave: true }
    );

    ssh.shutdown();
    expect(result.success).toBe(true);
    expect(result.revertTimerActive).toBe(true);
    expect(result.pendingConfirm).toBe(true);
    expect(result.savedToNvram).toBe(false);
    expect(writtenLines).toContain('configure terminal revert timer 5');
    expect(writtenLines).not.toContain('configure confirm');
    expect(writtenLines).not.toContain('write memory');
  });

  test('sendConfigCommands falls back cleanly to configure terminal when archive is not enabled', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('SW1# '));
      } else if (cmd === 'configure terminal revert timer 3') {
        stream.emit('data', Buffer.from('% Archive is not enabled\r\nSW1# '));
      } else if (cmd === 'configure terminal') {
        stream.emit('data', Buffer.from('SW1(config)# '));
      } else if (cmd === 'end' || cmd === 'write memory') {
        stream.emit('data', Buffer.from('SW1# '));
      } else {
        stream.emit('data', Buffer.from('SW1(config)# '));
      }
    });

    const result = await ssh.sendConfigCommands(
      { id: 'sw1', type: 'switch', ip_address: '10.10.0.2', username: 'admin', password: 'pw' },
      'vlan 100',
      { connection, revertTimerMinutes: 3 }
    );

    ssh.shutdown();
    expect(result.success).toBe(true);
    expect(result.revertTimerActive).toBe(false);
    expect(writtenLines).toContain('configure terminal revert timer 3');
    expect(writtenLines).toContain('configure terminal');
    expect(writtenLines).toContain('write memory');
  });

  test('sendConfigCommands sends configure revert now on mid-push CLI error when revert timer is active', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('R2# '));
      } else if (cmd === 'configure terminal revert timer 3') {
        stream.emit('data', Buffer.from('R2(config)# '));
      } else if (cmd === 'bad cli command') {
        stream.emit('data', Buffer.from("% Invalid input detected at '^' marker.\r\nR2(config)# "));
      } else {
        stream.emit('data', Buffer.from('R2# '));
      }
    });

    let caughtError = null;
    try {
      await ssh.sendConfigCommands(
        { id: 'r2', type: 'router', ip_address: '10.10.0.3', username: 'admin', password: 'pw' },
        'bad cli command\nhostname NEVER-RUN',
        { connection, revertTimerMinutes: 3 }
      );
    } catch (err) {
      caughtError = err;
    }

    ssh.shutdown();
    expect(caughtError).not.toBeNull();
    expect(caughtError.revertedImmediately).toBe(true);
    expect(writtenLines).toContain('configure revert now');
    expect(writtenLines).not.toContain('write memory');
    expect(writtenLines).not.toContain('configure confirm');
  });

  test('createNxosCheckpoint, confirmAndSaveConfig, and triggerImmediateRevert run exact EXEC commands', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();

    const makeExecMock = (prompt) => {
      let init = false;
      return createMockSshConnection((_cmd, stream) => {
        if (!init) {
          init = true;
          stream.emit('data', Buffer.from(`${prompt}# `));
        } else {
          stream.emit('data', Buffer.from(`OK\r\n${prompt}# `));
        }
      });
    };

    const cpMock = makeExecMock('N9K');
    const cpRes = await ssh.createNxosCheckpoint(
      { id: 'nx1', type: 'nexus', ip_address: '10.10.0.4' },
      'netauto_pre_123',
      { connection: cpMock.connection }
    );
    expect(cpRes.success).toBe(true);
    expect(cpRes.checkpointName).toBe('netauto_pre_123');
    expect(cpMock.writtenLines).toContain('checkpoint netauto_pre_123');

    const confirmMock = makeExecMock('R1');
    const confirmRes = await ssh.confirmAndSaveConfig(
      { id: 'r1', type: 'router', ip_address: '10.10.0.1' },
      { confirmRevert: true, connection: confirmMock.connection }
    );
    expect(confirmRes.confirmed).toBe(true);
    expect(confirmMock.writtenLines).toEqual(['configure confirm', 'write memory']);

    const revertMock = makeExecMock('R1');
    const revertRes = await ssh.triggerImmediateRevert(
      { id: 'r1', type: 'router', ip_address: '10.10.0.1' },
      { connection: revertMock.connection }
    );
    expect(revertRes.method).toBe('configure_revert_now');
    expect(revertMock.writtenLines).toEqual(['configure revert now']);

    ssh.shutdown();
  });
});

describe('Milestone 3 — Operational Pre/Post-Check Parsers & Comparator (operationalChecks.js)', () => {
  const iosIntfBefore = [
    'Interface              IP-Address      OK? Method Status                Protocol',
    'GigabitEthernet0/0     10.10.0.1       YES NVRAM  up                    up',
    'GigabitEthernet0/1     10.20.0.1       YES manual up                    up',
    'GigabitEthernet0/2     unassigned      YES unset  administratively down down',
  ].join('\n');

  const nxosIntfOutput = [
    'IP Interface Status for VRF "default"(1)',
    'Interface            IP Address      Interface Status',
    'mgmt0                10.10.0.10      protocol-up/link-up/admin-up',
    'Ethernet1/1          10.30.0.1       protocol-up/link-up/admin-up',
    'Ethernet1/2          10.30.1.1       protocol-down/link-down/admin-down',
  ].join('\n');

  const ospfBefore = [
    'Neighbor ID     Pri   State           Dead Time   Address         Interface',
    '2.2.2.2           1   FULL/DR         00:00:34    10.20.0.2       GigabitEthernet0/1',
    '3.3.3.3           0   FULL/  -        00:00:38    10.20.1.2       GigabitEthernet0/3',
    '4.4.4.4           1   2WAY/DROTHER    00:00:31    10.20.2.2       GigabitEthernet0/4',
  ].join('\n');

  const bgpBefore = [
    'Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd',
    '10.99.0.2       4        65001     412     408       20    0    0 04:12:01       15',
    '10.99.0.3       4        65002      10      12        1    0    0 00:01:12 Active',
  ].join('\n');

  test('parsers accurately parse IOS/NX-OS interfaces, OSPF neighbors, and BGP summary', () => {
    const ios = parseIpInterfaceBrief(iosIntfBefore, '10.10.0.1');
    expect(ios.total).toBe(3);
    expect(ios.upCount).toBe(2);
    expect(ios.managementUp).toBe(true);

    const nx = parseIpInterfaceBrief(nxosIntfOutput, '10.10.0.10');
    expect(nx.total).toBe(3);
    expect(nx.upCount).toBe(2);
    expect(nx.managementUp).toBe(true);

    const ospf = parseOspfNeighbors(ospfBefore);
    expect(ospf.total).toBe(3);
    expect(ospf.fullCount).toBe(2);

    const bgp = parseBgpSummary(bgpBefore);
    expect(bgp.total).toBe(2);
    expect(bgp.establishedCount).toBe(1);
    expect(bgp.peers[0].prefixes).toBe(15);
    expect(bgp.peers[1].isEstablished).toBe(false);
  });

  test('compareOperationalSnapshots passes when healthy and catches interface, OSPF, BGP, and reachability drops', () => {
    const before = {
      reachable: true,
      managementIp: '10.10.0.1',
      interfaces: parseIpInterfaceBrief(iosIntfBefore, '10.10.0.1'),
      ospf: parseOspfNeighbors(ospfBefore),
      bgp: parseBgpSummary(bgpBefore),
    };

    const healthyReport = compareOperationalSnapshots(before, before);
    expect(healthyReport.passed).toBe(true);
    expect(healthyReport.regressionCount).toBe(0);
    expect(healthyReport.metrics.interfacesUpBefore).toBe(2);
    expect(healthyReport.metrics.ospfFullAfter).toBe(2);
    expect(healthyReport.metrics.bgpEstablishedAfter).toBe(1);

    const afterDegraded = {
      reachable: true,
      managementIp: '10.10.0.1',
      interfaces: parseIpInterfaceBrief(
        [
          'GigabitEthernet0/0     10.10.0.1       YES NVRAM  up                    up',
          'GigabitEthernet0/1     10.20.0.1       YES manual down                  down',
        ].join('\n'),
        '10.10.0.1'
      ),
      ospf: parseOspfNeighbors(
        '3.3.3.3           0   FULL/  -        00:00:38    10.20.1.2       GigabitEthernet0/3'
      ),
      bgp: parseBgpSummary(
        '10.99.0.2       4        65001     412     408       20    0    0 00:00:02 Idle'
      ),
    };

    const failedReport = compareOperationalSnapshots(before, afterDegraded);
    expect(failedReport.passed).toBe(false);
    expect(failedReport.regressionCount).toBe(3);
    const categories = failedReport.regressions.map((r) => r.category);
    expect(categories).toEqual(expect.arrayContaining(['interface', 'ospf', 'bgp']));

    const unreachableReport = compareOperationalSnapshots(before, {
      reachable: false,
      errors: { interfaces: 'Connection timed out' },
    });
    expect(unreachableReport.passed).toBe(false);
    expect(unreachableReport.regressions.some((r) => r.category === 'reachability')).toBe(true);
  });
});

describe('Milestone 3 — 3-Tier Auto-Rollback Integration (POST /api/configurations/apply)', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const deviceId = '22222222-2222-4222-8222-222222222222';
  const configId = '33333333-3333-4333-8333-333333333333';
  const backupId = '44444444-4444-4444-8444-444444444444';

  function signOperatorToken() {
    return jwt.sign({ userId, email: 'ops@example.com' }, appConfig.auth.jwtSecret, {
      expiresIn: '1h',
    });
  }

  function mockCommonDeps(device, runningConfigWithOrWithoutArchive) {
    jest.spyOn(User, 'findById').mockResolvedValue({
      id: userId,
      email: 'ops@example.com',
      isActive: true,
      role: 'operator',
      workspaceId: 'default',
    });
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);
    jest.spyOn(ConfigurationHistory, 'findOneByWorkspace').mockResolvedValue({
      id: configId,
      user_id: userId,
      device_id: device.id,
      status: 'generated',
      approval_status: 'approved',
      generated_config: 'hostname R1-NEW',
      deployment_config: 'hostname R1-NEW',
    });
    jest.spyOn(Device, 'findOneByWorkspace').mockResolvedValue(device);
    jest.spyOn(defaultSshService, 'createFullBackup').mockResolvedValue({
      success: true,
      runningConfig: runningConfigWithOrWithoutArchive,
    });
    jest.spyOn(ConfigurationBackup, 'findDuplicateHash').mockResolvedValue(null);
    jest.spyOn(ConfigurationBackup, 'create').mockResolvedValue({
      id: backupId,
      backup_name: 'Pre-Change: Test',
      running_config: runningConfigWithOrWithoutArchive,
    });
    return jest.spyOn(ConfigurationHistory, 'updateById').mockResolvedValue({
      id: configId,
      status: 'deployed',
    });
  }

  afterEach(() => {
    clearUserAuthCache();
    jest.restoreAllMocks();
  });

  test('Tier 1 (IOS with archive): defers confirm until post-check passes, then confirms & saves', async () => {
    const token = signOperatorToken();
    const updateSpy = mockCommonDeps(
      { id: deviceId, name: 'R1', ip_address: '10.10.0.1', type: 'router' },
      'hostname R1\narchive\n path flash:backup\nend'
    );

    const execSpy = jest.spyOn(defaultSshService, 'executeCommand').mockImplementation(async (_dev, cmd) => {
      if (cmd === 'show ip interface brief') {
        return { output: 'GigabitEthernet0/0 10.10.0.1 YES NVRAM up up' };
      }
      return { output: '' };
    });

    const sendSpy = jest.spyOn(defaultSshService, 'sendConfigCommands').mockResolvedValue({
      success: true,
      output: 'OK',
      revertTimerActive: true,
      pendingConfirm: true,
      savedToNvram: false,
    });
    const confirmSpy = jest.spyOn(defaultSshService, 'confirmAndSaveConfig').mockResolvedValue({
      success: true,
      confirmed: true,
      saved: true,
    });

    const res = await request(app)
      .post('/api/configurations/apply')
      .set('Authorization', `Bearer ${token}`)
      .send({
        configuration_id: configId,
        enable_revert_timer: true,
        revert_timer_minutes: 3,
        run_post_check: true,
        rollback_on_post_check_fail: true,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.protection.revert_timer_used).toBe(true);
    expect(res.body.post_check_report.passed).toBe(true);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: deviceId }),
      'hostname R1-NEW',
      expect.objectContaining({ revertTimerMinutes: 3, deferConfirm: true, deferSave: true })
    );
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: deviceId }),
      { confirmRevert: true }
    );
    expect(execSpy).toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledWith(
      configId,
      expect.objectContaining({
        status: 'deployed',
        post_check_report: expect.objectContaining({ passed: true }),
      })
    );
  });

  test('Tier 1 Regression (IOS with archive): triggers configure revert now and returns 422', async () => {
    const token = signOperatorToken();
    const updateSpy = mockCommonDeps(
      { id: deviceId, name: 'R1', ip_address: '10.10.0.1', type: 'router' },
      'hostname R1\narchive\n path flash:backup\nend'
    );

    let intfCall = 0;
    jest.spyOn(defaultSshService, 'executeCommand').mockImplementation(async (_dev, cmd) => {
      if (cmd === 'show ip interface brief') {
        intfCall++;
        return {
          output:
            intfCall === 1
              ? 'GigabitEthernet0/0 10.10.0.1 YES NVRAM up up\nGigabitEthernet0/1 10.20.0.1 YES manual up up'
              : 'GigabitEthernet0/0 10.10.0.1 YES NVRAM up up\nGigabitEthernet0/1 10.20.0.1 YES manual down down',
        };
      }
      return { output: '' };
    });

    jest.spyOn(defaultSshService, 'sendConfigCommands').mockResolvedValue({
      success: true,
      output: 'OK',
      revertTimerActive: true,
      pendingConfirm: true,
      savedToNvram: false,
    });
    const revertSpy = jest.spyOn(defaultSshService, 'triggerImmediateRevert').mockResolvedValue({
      success: true,
      method: 'configure_revert_now',
    });

    const res = await request(app)
      .post('/api/configurations/apply')
      .set('Authorization', `Bearer ${token}`)
      .send({
        configuration_id: configId,
        enable_revert_timer: true,
        run_post_check: true,
        rollback_on_post_check_fail: true,
      });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('POST_CHECK_FAILED_ROLLED_BACK');
    expect(res.body.auto_rollback).toMatchObject({
      triggered: true,
      success: true,
      method: 'configure_revert_now',
    });
    expect(revertSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(
      configId,
      expect.objectContaining({ status: 'rolled_back' })
    );
  });

  test('Tier 2 Regression (NX-OS): creates checkpoint before push and rolls back via rollbackViaConfigureReplace', async () => {
    const token = signOperatorToken();
    mockCommonDeps(
      { id: deviceId, name: 'N9K-CORE', ip_address: '10.10.0.10', type: 'nexus' },
      'hostname N9K-CORE\nfeature ospf\nend'
    );

    const cpSpy = jest.spyOn(defaultSshService, 'createNxosCheckpoint').mockResolvedValue({
      success: true,
      checkpointName: 'netauto_pre_999',
    });

    let bgpCall = 0;
    jest.spyOn(defaultSshService, 'executeCommand').mockImplementation(async (_dev, cmd) => {
      if (cmd === 'show ip interface brief') {
        return { output: 'mgmt0 10.10.0.10 protocol-up/link-up/admin-up' };
      }
      if (cmd === 'show ip bgp summary') {
        bgpCall++;
        return {
          output:
            bgpCall === 1
              ? '10.99.0.2 4 65001 100 100 10 0 0 01:00:00 24'
              : '10.99.0.2 4 65001 100 100 10 0 0 00:00:01 Active',
        };
      }
      return { output: '' };
    });

    jest.spyOn(defaultSshService, 'sendConfigCommands').mockResolvedValue({
      success: true,
      output: 'OK',
      revertTimerActive: false,
      pendingConfirm: false,
      savedToNvram: false,
    });
    const rollbackSpy = jest
      .spyOn(defaultSshService, 'rollbackViaConfigureReplace')
      .mockResolvedValue({ success: true });

    const res = await request(app)
      .post('/api/configurations/apply')
      .set('Authorization', `Bearer ${token}`)
      .send({
        configuration_id: configId,
        run_post_check: true,
        rollback_on_post_check_fail: true,
      });

    expect(res.status).toBe(422);
    expect(cpSpy).toHaveBeenCalledTimes(1);
    expect(rollbackSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: deviceId }),
      'netauto_pre_999'
    );
    expect(res.body.auto_rollback).toMatchObject({
      triggered: true,
      success: true,
      method: 'nxos_checkpoint',
      checkpoint: 'netauto_pre_999',
    });
  });

  test('Tier 3 Mid-Push Error (IOS without archive): auto-restores pre-change backup snapshot', async () => {
    const token = signOperatorToken();
    const updateSpy = mockCommonDeps(
      { id: deviceId, name: 'SW-EDGE', ip_address: '10.10.0.20', type: 'switch' },
      'hostname SW-EDGE\nvlan 10\nend'
    );

    jest
      .spyOn(defaultSshService, 'sendConfigCommands')
      .mockRejectedValue(new Error('Configuration deployment aborted due to CLI error'));
    const restoreSpy = jest.spyOn(defaultSshService, 'restoreBackupSafely').mockResolvedValue({
      success: true,
    });

    const res = await request(app)
      .post('/api/configurations/apply')
      .set('Authorization', `Bearer ${token}`)
      .send({
        configuration_id: configId,
        auto_rollback_on_error: true,
      });

    expect(res.status).toBe(500);
    expect(restoreSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: deviceId }),
      'hostname SW-EDGE\nvlan 10\nend',
      { tolerateErrors: true }
    );
    expect(res.body.auto_rollback).toMatchObject({
      triggered: true,
      success: true,
      method: 'pre_change_snapshot',
    });
    expect(updateSpy).toHaveBeenCalledWith(
      configId,
      expect.objectContaining({ status: 'rolled_back' })
    );
  });
});

describe('Milestone 3 — Cisco Golden Config Templates & Template-Guided AI', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const deviceId = '22222222-2222-4222-8222-222222222222';
  const configId = '55555555-5555-4555-8555-555555555555';

  function signToken(role = 'operator') {
    return jwt.sign({ userId, email: `${role}@example.com` }, appConfig.auth.jwtSecret, {
      expiresIn: '1h',
    });
  }

  afterEach(() => {
    clearUserAuthCache();
    jest.restoreAllMocks();
  });

  test('renders deterministic Cisco CLI across all 7 templates and adapts NX-OS syntax', () => {
    const templates = listTemplates();
    expect(templates.map((t) => t.id)).toEqual([
      'vlan',
      'access_port',
      'trunk_port',
      'svi',
      'ospf_area',
      'ntp_syslog',
      'standard_acl',
    ]);

    expect(renderTemplate('vlan', { vlan_id: 100, vlan_name: 'PROD' }).config).toContain('vlan 100\n name PROD');

    const nxAccess = renderTemplate(
      'access_port',
      { interface: 'Ethernet1/5', vlan_id: 20, portfast: true, bpduguard: true },
      'nexus'
    );
    expect(nxAccess.config).toContain('spanning-tree port type edge');

    const iosTrunk = renderTemplate(
      'trunk_port',
      { interface: 'GigabitEthernet0/24', allowed_vlans: '10, 20, 30', native_vlan: 99 },
      'switch'
    );
    expect(iosTrunk.config).toContain('switchport trunk encapsulation dot1q');
    expect(iosTrunk.config).toContain('switchport trunk allowed vlan 10,20,30');

    const nxSvi = renderTemplate(
      'svi',
      { vlan_id: 10, ip_address: '192.168.10.1', subnet_mask: '255.255.255.0', helper_address: '10.0.0.10' },
      'nexus'
    );
    expect(nxSvi.config).toContain('ip dhcp relay address 10.0.0.10');

    const ospf = renderTemplate('ospf_area', {
      process_id: 1,
      router_id: '1.1.1.1',
      network: '10.10.0.0',
      wildcard_mask: '0.0.255.255',
      area: 0,
      passive_interfaces: 'Vlan10, GigabitEthernet0/2',
    });
    expect(ospf.config).toContain('passive-interface Vlan10');

    const ntp = renderTemplate(
      'ntp_syslog',
      { ntp_servers: '10.0.0.100, 10.0.0.101', syslog_servers: '10.0.0.200', source_interface: 'Loopback0' },
      'nexus'
    );
    expect(ntp.config).toContain('logging server 10.0.0.200');
    expect(ntp.config).toContain('ntp source-interface Loopback0');

    const acl = renderTemplate('standard_acl', {
      acl_name: 'MGMT_ACCESS',
      action: 'permit',
      source: '10.10.0.0',
      wildcard: '0.0.255.255',
      log: true,
    });
    expect(acl.config).toContain('ip access-list standard MGMT_ACCESS');
    expect(acl.config).toContain('permit 10.10.0.0 0.0.255.255 log');
  });

  test('rejects invalid parameters and newline CLI injection attempts with 400', () => {
    expect(() => renderTemplate('vlan', { vlan_id: 5000, vlan_name: 'BAD' })).toThrow(/validation failed/i);
    expect(() =>
      renderTemplate('access_port', {
        interface: 'GigabitEthernet0/1\nreload',
        vlan_id: 10,
      })
    ).toThrow(/validation failed/i);
    expect(() =>
      renderTemplate('ntp_syslog', { ntp_servers: 'not-an-ip', syslog_servers: '10.0.0.1' })
    ).toThrow(/Invalid IPv4/i);
  });

  test('API endpoints enforce RBAC and execute Template-Guided AI extraction cleanly', async () => {
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    // Viewer can GET /api/templates but gets 403 on POST /render
    jest.spyOn(User, 'findById').mockResolvedValue({
      id: userId,
      email: 'viewer@example.com',
      isActive: true,
      role: 'viewer',
      workspaceId: 'default',
    });

    const listRes = await request(app)
      .get('/api/templates')
      .set('Authorization', `Bearer ${signToken('viewer')}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.templates).toHaveLength(7);

    const forbiddenRes = await request(app)
      .post('/api/templates/render')
      .set('Authorization', `Bearer ${signToken('viewer')}`)
      .send({ template_id: 'vlan', params: { vlan_id: 100, vlan_name: 'PROD' } });
    expect(forbiddenRes.status).toBe(403);

    // Operator can run POST /api/templates/generate-ai
    clearUserAuthCache();
    jest.spyOn(User, 'findById').mockResolvedValue({
      id: userId,
      email: 'operator@example.com',
      isActive: true,
      role: 'operator',
      workspaceId: 'default',
    });
    jest.spyOn(Device, 'findOneByWorkspace').mockResolvedValue({
      id: deviceId,
      name: 'SW-CORE',
      ip_address: '10.10.0.5',
      type: 'switch',
    });
    jest.spyOn(llmService, 'generateRawCompletion').mockResolvedValue(
      '```json\n{"vlan_id": 150, "vlan_name": "SERVERS", "state": "active"}\n```'
    );
    jest.spyOn(ConfigurationHistory, 'create').mockResolvedValue({
      id: configId,
      device_id: deviceId,
      generated_config: 'vlan 150\n name SERVERS\n state active\n no shutdown\nexit',
      status: 'generated',
    });

    const aiRes = await request(app)
      .post('/api/templates/generate-ai')
      .set('Authorization', `Bearer ${signToken('operator')}`)
      .send({
        template_id: 'vlan',
        device_id: deviceId,
        prompt: 'Create VLAN 150 named SERVERS and keep it active',
      });

    expect(aiRes.status).toBe(200);
    expect(aiRes.body.success).toBe(true);
    expect(aiRes.body.extracted_params).toEqual({
      vlan_id: 150,
      vlan_name: 'SERVERS',
      state: 'active',
    });
    expect(aiRes.body.configuration.generated_config).toContain('vlan 150');
  });
});

describe('Milestone 3 — Migration SQL & SSH Fingerprint Exclusion Hygiene', () => {
  test('migration_production_m3.sql and schema.sql define post_check_report and sshService keeps hostVerifier: () => true', () => {
    const supabaseDir = path.resolve(__dirname, '../supabase');
    const m3Sql = fs.readFileSync(path.join(supabaseDir, 'migration_production_m3.sql'), 'utf8');
    const schemaSql = fs.readFileSync(path.join(supabaseDir, 'schema.sql'), 'utf8');
    const sshSource = fs.readFileSync(path.resolve(__dirname, '../services/sshService.js'), 'utf8');

    expect(m3Sql).toContain('post_check_report');
    expect(schemaSql).toContain('post_check_report');
    expect(sshSource).toContain('hostVerifier: () => true');
  });
});
