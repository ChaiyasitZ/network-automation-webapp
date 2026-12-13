import { describe, test, expect, jest, afterEach } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getDriverForDevice,
  registerDriver,
  listSupportedProtocols,
} from '../services/drivers/DriverFactory.js';
import { BaseDeviceDriver } from '../services/drivers/BaseDeviceDriver.js';
import { CiscoSshDriver } from '../services/drivers/CiscoSshDriver.js';
import {
  CiscoRestconfDriver,
  tryTranslateCliToIosXeYang,
} from '../services/drivers/CiscoRestconfDriver.js';
import DeploymentService from '../services/DeploymentService.js';
import BackupService from '../services/BackupService.js';
import RollbackService from '../services/RollbackService.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import AuditLog from '../models/AuditLog.js';
import { deviceSchema } from '../validators/deviceValidator.js';
import { compareOperationalSnapshots } from '../utils/operationalChecks.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Milestone 5 — Protocol DriverFactory & Extensibility', () => {
  test('selects CiscoSshDriver for ssh/default and CiscoRestconfDriver for restconf', () => {
    const defaultDriver = getDriverForDevice({ ip_address: '10.1.0.1', vendor: 'cisco' });
    expect(defaultDriver).toBeInstanceOf(CiscoSshDriver);
    expect(defaultDriver.protocol).toBe('ssh');

    const restconfDriver = getDriverForDevice({
      ip_address: '10.1.0.2',
      vendor: 'cisco',
      protocol: 'restconf',
      api_port: 443,
    });
    expect(restconfDriver).toBeInstanceOf(CiscoRestconfDriver);
    expect(restconfDriver.protocol).toBe('restconf');

    expect(() =>
      getDriverForDevice({ ip_address: '10.1.0.3', vendor: 'cisco', protocol: 'netconf' })
    ).toThrow(/NETCONF driver is not yet enabled/i);

    const protocols = listSupportedProtocols();
    expect(protocols.map((p) => p.protocol)).toEqual(['ssh', 'restconf', 'netconf']);
  });

  test('supports registering custom vendor drivers via registerDriver', () => {
    class AristaEapiDriver extends BaseDeviceDriver {
      constructor() {
        super({ protocol: 'restconf', vendor: 'arista' });
      }
    }

    registerDriver('restconf', 'arista', () => new AristaEapiDriver());
    const resolved = getDriverForDevice({
      ip_address: '10.2.0.1',
      vendor: 'arista',
      protocol: 'restconf',
    });
    expect(resolved).toBeInstanceOf(AristaEapiDriver);
    expect(resolved.vendor).toBe('arista');
  });
});

describe('Milestone 5 — CiscoRestconfDriver (RFC 8040 YANG/JSON Mocked HTTP)', () => {
  const iosXeDevice = {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'CSR1000v-1',
    type: 'ios-xe',
    vendor: 'cisco',
    protocol: 'restconf',
    ip_address: '10.50.0.10',
    api_port: 443,
    username: 'restadmin',
    password: 'restpassword',
  };

  test('testConnection probes IOS-XE hostname endpoint with yang-data+json and enforces SSRF guard', async () => {
    const calls = [];
    const driver = new CiscoRestconfDriver({
      httpRequest: async (req) => {
        calls.push(req);
        return {
          status: 200,
          text: '{"Cisco-IOS-XE-native:hostname":"CSR1000v-1"}',
          data: { 'Cisco-IOS-XE-native:hostname': 'CSR1000v-1' },
        };
      },
    });

    const okRes = await driver.testConnection(iosXeDevice);
    expect(okRes.success).toBe(true);
    expect(okRes.hostname).toBe('CSR1000v-1');
    expect(calls[0].path).toBe('/restconf/data/Cisco-IOS-XE-native:native/hostname');
    expect(calls[0].headers.Accept).toBe('application/yang-data+json');
    expect(calls[0].headers.Authorization).toMatch(/^Basic /);

    // SSRF guard must block cloud metadata IP before making any HTTP call
    const ssrfRes = await driver.testConnection({ ...iosXeDevice, ip_address: '169.254.169.254' });
    expect(ssrfRes.success).toBe(false);
    expect(ssrfRes.message).toMatch(/SSRF policy/i);
    expect(calls).toHaveLength(1);
  });

  test('getRunningConfig, applyConfig (YANG + CLI translation), save-config RPC, and rollback PUT work accurately', async () => {
    const calls = [];
    const baselineYang = {
      'Cisco-IOS-XE-native:native': {
        hostname: 'CSR1000v-OLD',
        interface: { GigabitEthernet: [{ name: '1', description: 'Mgmt' }] },
      },
    };

    const driver = new CiscoRestconfDriver({
      httpRequest: async (req) => {
        calls.push(req);
        if (req.method === 'GET' && req.path === '/restconf/data/Cisco-IOS-XE-native:native') {
          return { status: 200, text: JSON.stringify(baselineYang), data: baselineYang };
        }
        if (req.method === 'PATCH' || req.method === 'PUT') {
          return { status: 204, text: '', data: null };
        }
        if (req.method === 'POST' && req.path === '/restconf/operations/cisco-ia:save-config') {
          return { status: 200, text: '{"cisco-ia:output":{"result":"Save running-config successful"}}', data: {} };
        }
        return { status: 404, text: 'Not found', data: null };
      },
    });

    const backup = await driver.createFullBackup(iosXeDevice);
    expect(backup.success).toBe(true);
    expect(backup.format).toBe('yang-json');
    expect(JSON.parse(backup.runningConfig)).toEqual(baselineYang);

    // Apply via basic CLI translated to IOS-XE native YANG
    const translated = tryTranslateCliToIosXeYang(
      'hostname CSR1000v-NEW\ninterface GigabitEthernet2\n description Uplink\n ip address 10.60.0.1 255.255.255.0\n no shutdown'
    );
    expect(translated['Cisco-IOS-XE-native:native'].hostname).toBe('CSR1000v-NEW');

    const applyRes = await driver.applyConfig(
      iosXeDevice,
      JSON.stringify({ 'Cisco-IOS-XE-native:native': { hostname: 'CSR1000v-NEW' } })
    );
    expect(applyRes.success).toBe(true);
    expect(applyRes.savedToNvram).toBe(true);
    expect(calls.some((c) => c.method === 'PATCH' && c.path === '/restconf/data/Cisco-IOS-XE-native:native')).toBe(
      true
    );
    expect(
      calls.some((c) => c.method === 'POST' && c.path === '/restconf/operations/cisco-ia:save-config')
    ).toBe(true);

    // Reject unsupported arbitrary CLI cleanly
    await expect(
      driver.applyConfig(iosXeDevice, 'router eigrp 100\n network 10.0.0.0')
    ).rejects.toMatchObject({ code: 'RESTCONF_PAYLOAD_INVALID', status: 400 });

    // Rollback via PUT replace
    const rbRes = await driver.rollback(iosXeDevice, { runningConfig: backup.runningConfig });
    expect(rbRes.success).toBe(true);
    expect(rbRes.method).toBe('restconf_yang_replace');
    expect(calls.some((c) => c.method === 'PUT' && c.path === '/restconf/data/Cisco-IOS-XE-native:native')).toBe(
      true
    );
  });

  test('captureOperationalState normalizes RESTCONF YANG operational data for compareOperationalSnapshots', async () => {
    let phase = 'before';
    const driver = new CiscoRestconfDriver({
      httpRequest: async (req) => {
        if (req.path.includes('interfaces-state')) {
          return {
            status: 200,
            data: {
              'ietf-interfaces:interfaces-state': {
                interface: [
                  { name: 'GigabitEthernet1', 'oper-status': 'up', 'admin-status': 'up', ipv4: '10.50.0.10' },
                  {
                    name: 'GigabitEthernet2',
                    'oper-status': phase === 'before' ? 'up' : 'down',
                    'admin-status': 'up',
                  },
                ],
              },
            },
          };
        }
        if (req.path.includes('ospf-oper-data')) {
          return {
            status: 200,
            data: {
              'Cisco-IOS-XE-ospf-oper:ospf-oper-data': {
                'ospf-state': {
                  'ospf-instance': [
                    {
                      'ospf-area': [
                        {
                          'ospf-interface': [
                            {
                              name: 'GigabitEthernet2',
                              'ospf-neighbor':
                                phase === 'before'
                                  ? [{ 'neighbor-id': '2.2.2.2', state: 'ospf-nbr-full', address: '10.60.0.2' }]
                                  : [],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              },
            },
          };
        }
        if (req.path.includes('bgp-state-data')) {
          return {
            status: 200,
            data: {
              'Cisco-IOS-XE-bgp-oper:bgp-state-data': {
                neighbors: {
                  neighbor: [
                    {
                      'neighbor-id': '10.99.0.1',
                      as: 65001,
                      connection: { state: 'established' },
                      'prefix-activity': { received: { 'current-prefixes': 12 } },
                    },
                  ],
                },
              },
            },
          };
        }
        return { status: 404, data: null };
      },
    });

    const before = await driver.captureOperationalState(iosXeDevice);
    expect(before.reachable).toBe(true);
    expect(before.interfaces.upCount).toBe(2);
    expect(before.ospf.fullCount).toBe(1);
    expect(before.bgp.establishedCount).toBe(1);

    phase = 'after';
    const after = await driver.captureOperationalState(iosXeDevice);
    const report = compareOperationalSnapshots(before, after);
    expect(report.passed).toBe(false);
    expect(report.regressions.map((r) => r.category)).toEqual(
      expect.arrayContaining(['interface', 'ospf'])
    );
  });
});

describe('Milestone 5 — Extracted Services End-to-End (DeploymentService, BackupService, RollbackService)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('DeploymentService auto-rolls back RESTCONF device via YANG PUT on post-check regression', async () => {
    const device = {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'CSR-REST',
      type: 'ios-xe',
      vendor: 'cisco',
      protocol: 'restconf',
      ip_address: '10.50.0.20',
      api_port: 443,
      username: 'admin',
      password: 'pw',
    };

    const config = {
      id: '33333333-3333-4333-8333-333333333333',
      device_id: device.id,
      status: 'generated',
      approval_status: 'approved',
      generated_config: JSON.stringify({ 'Cisco-IOS-XE-native:native': { hostname: 'CSR-NEW' } }),
    };

    let opCall = 0;
    const putBodies = [];
    const mockDriver = new CiscoRestconfDriver({
      httpRequest: async (req) => {
        if (req.method === 'GET' && req.path === '/restconf/data/Cisco-IOS-XE-native:native') {
          return {
            status: 200,
            data: { 'Cisco-IOS-XE-native:native': { hostname: 'CSR-ORIG' } },
          };
        }
        if (req.method === 'PATCH') return { status: 204, text: '' };
        if (req.method === 'PUT') {
          putBodies.push(req.body);
          return { status: 204, text: '' };
        }
        if (req.method === 'POST' && req.path.includes('save-config')) return { status: 200, text: '' };
        if (req.path.includes('interfaces-state')) {
          opCall++;
          return {
            status: 200,
            data: {
              'ietf-interfaces:interfaces-state': {
                interface: [
                  { name: 'GigabitEthernet1', 'oper-status': 'up', 'admin-status': 'up', ipv4: '10.50.0.20' },
                  {
                    name: 'GigabitEthernet2',
                    'oper-status': opCall === 1 ? 'up' : 'down',
                    'admin-status': 'up',
                  },
                ],
              },
            },
          };
        }
        return { status: 200, data: {} };
      },
    });

    jest.spyOn(ConfigurationBackup, 'findDuplicateHash').mockResolvedValue(null);
    jest.spyOn(ConfigurationBackup, 'create').mockImplementation(async (payload) => ({
      id: '44444444-4444-4444-8444-444444444444',
      ...payload,
    }));
    const updateSpy = jest.spyOn(ConfigurationHistory, 'updateById').mockResolvedValue({});
    jest.spyOn(AuditLog, 'record').mockResolvedValue(null);

    const res = await DeploymentService.deployConfiguration({
      configuration: config,
      device,
      userId: '11111111-1111-4111-8111-111111111111',
      workspaceId: 'default',
      role: 'operator',
      options: { run_post_check: true, rollback_on_post_check_fail: true },
      driver: mockDriver,
    });

    expect(res.success).toBe(false);
    expect(res.httpStatus).toBe(422);
    expect(res.code).toBe('POST_CHECK_FAILED_ROLLED_BACK');
    expect(res.auto_rollback).toMatchObject({
      triggered: true,
      success: true,
      method: 'restconf_yang_replace',
    });
    expect(putBodies[0]).toEqual({ 'Cisco-IOS-XE-native:native': { hostname: 'CSR-ORIG' } });
    expect(updateSpy).toHaveBeenCalledWith(
      config.id,
      expect.objectContaining({ status: 'rolled_back' })
    );

    // Dry-run over RESTCONF also reports live-restconf baseline & yang replace rollback readiness
    const dryRun = await DeploymentService.dryRunConfiguration({
      configuration: config,
      device,
      driver: mockDriver,
    });
    expect(dryRun.protocol).toBe('restconf');
    expect(dryRun.baselineSource).toBe('live-restconf');
    expect(dryRun.rollbackReadiness.recommendedMethod).toBe('restconf_yang_replace');

    // Sanity check RollbackService & BackupService exports
    expect(typeof RollbackService.executeManualRollback).toBe('function');
    expect(typeof BackupService.restoreDeviceBackup).toBe('function');
  });
});

describe('Milestone 5 — Schema, Validator, TIMESTAMPTZ & SSH Exclusion Hygiene', () => {
  test('deviceSchema validates protocol & api_port and ConfigurationHistory parses TIMESTAMPTZ & BIGINT', () => {
    const valid = deviceSchema.validate({
      name: 'IOSXE-REST',
      type: 'ios-xe',
      ip_address: '10.10.0.5',
      protocol: 'restconf',
      api_port: 8443,
      username: 'admin',
      password: 'secret',
    });
    expect(valid.error).toBeUndefined();
    expect(valid.value.protocol).toBe('restconf');
    expect(valid.value.api_port).toBe(8443);

    const invalid = deviceSchema.validate({
      name: 'BAD-PROTO',
      type: 'router',
      ip_address: '10.10.0.6',
      protocol: 'telnet',
      username: 'admin',
      password: 'secret',
    });
    expect(invalid.error).toBeDefined();

    const isoDate = '2026-12-13T07:00:00.000Z';
    const expectedMs = Date.parse(isoDate);
    const fromTimestamptz = ConfigurationHistory.formatConfig({
      id: 'cfg-1',
      created_at: isoDate,
      updated_at: isoDate,
      deployed_at: isoDate,
      rolled_back_at: null,
    });
    expect(fromTimestamptz.created_at).toBe(expectedMs);
    expect(fromTimestamptz.deployed_at).toBe(expectedMs);

    const fromBigInt = ConfigurationHistory.formatConfig({
      id: 'cfg-2',
      created_at: 1734000000000,
      updated_at: '1734000000500',
    });
    expect(fromBigInt.created_at).toBe(1734000000000);
    expect(fromBigInt.updated_at).toBe(1734000000500);
  });

  test('migration_production_m5.sql & schema.sql define protocol, api_port, TIMESTAMPTZ and preserve hostVerifier: () => true', () => {
    const supabaseDir = path.resolve(__dirname, '../supabase');
    const m5Sql = fs.readFileSync(path.join(supabaseDir, 'migration_production_m5.sql'), 'utf8');
    const schemaSql = fs.readFileSync(path.join(supabaseDir, 'schema.sql'), 'utf8');
    const sshSource = fs.readFileSync(path.resolve(__dirname, '../services/sshService.js'), 'utf8');

    for (const sql of [m5Sql, schemaSql]) {
      expect(sql).toContain('protocol');
      expect(sql).toContain('api_port');
      expect(sql).toContain('restconf');
      expect(sql).toContain('TIMESTAMPTZ');
    }
    expect(sshSource).toContain('hostVerifier: () => true');
  });
});
