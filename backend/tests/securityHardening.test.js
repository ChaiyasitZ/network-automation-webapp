import { describe, test, expect, afterEach } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import request from 'supertest';
import app from '../server.js';
import {
  ENC_PREFIX,
  encryptSecret,
  encryptBackupConfig,
  decryptBackupConfig,
  isEncryptedSecret,
} from '../utils/crypto.js';
import {
  isIpInCidr,
  validateTargetDeviceIp,
  assertTargetDeviceIp,
} from '../utils/networkGuard.js';
import { deviceSchema } from '../validators/deviceValidator.js';
import ConfigurationBackup from '../models/ConfigurationBackup.js';
import ConfigurationHistory from '../models/ConfigurationHistory.js';
import {
  encryptBackupsTable,
  encryptHistoriesTable,
} from '../scripts/encryptExistingBackups.js';
import { SSHService } from '../services/sshService.js';
import { createEndpointLimiter } from '../middleware/rateLimiters.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Milestone 2 — SSRF IP Guard & CIDR Allowlist (networkGuard.js)', () => {
  const originalAllowedCidrs = process.env.ALLOWED_DEVICE_CIDRS;

  afterEach(() => {
    if (originalAllowedCidrs === undefined) {
      delete process.env.ALLOWED_DEVICE_CIDRS;
    } else {
      process.env.ALLOWED_DEVICE_CIDRS = originalAllowedCidrs;
    }
  });

  test('blocks loopback, link-local / cloud metadata, unspecified, multicast, broadcast, and IPv4-mapped IPv6 bypasses', () => {
    const blockedCases = [
      ['127.0.0.1', 'IP_LOOPBACK'],
      ['127.255.255.254', 'IP_LOOPBACK'],
      ['169.254.169.254', 'IP_LINK_LOCAL_METADATA'],
      ['169.254.1.10', 'IP_LINK_LOCAL_METADATA'],
      ['0.0.0.0', 'IP_UNSPECIFIED'],
      ['0.10.20.30', 'IP_UNSPECIFIED'],
      ['224.0.0.1', 'IP_MULTICAST'],
      ['239.255.255.250', 'IP_MULTICAST'],
      ['240.0.0.1', 'IP_RESERVED'],
      ['255.255.255.255', 'IP_RESERVED'],
      ['::1', 'IP_LOOPBACK'],
      ['::', 'IP_UNSPECIFIED'],
      ['fe80::1', 'IP_LINK_LOCAL_METADATA'],
      ['ff02::1', 'IP_MULTICAST'],
      ['::ffff:127.0.0.1', 'IP_LOOPBACK'],
      ['::ffff:169.254.169.254', 'IP_LINK_LOCAL_METADATA'],
      ['localhost', 'INVALID_IP'],
      ['metadata.google.internal', 'INVALID_IP'],
    ];

    for (const [ip, expectedCode] of blockedCases) {
      const res = validateTargetDeviceIp(ip);
      expect(res.allowed).toBe(false);
      expect(res.code).toBe(expectedCode);
    }
  });

  test('allows valid RFC1918 and routable management IPs when no CIDR allowlist is set', () => {
    const prevCidrs = process.env.ALLOWED_DEVICE_CIDRS;
    process.env.ALLOWED_DEVICE_CIDRS = '';
    try {
      for (const ip of ['10.10.0.1', '172.16.20.5', '192.168.100.254', 'fd00:10::1']) {
        const res = validateTargetDeviceIp(ip);
        expect(res.allowed).toBe(true);
        expect(res.normalizedIp).toBe(ip);
      }
    } finally {
      if (prevCidrs === undefined) {
        delete process.env.ALLOWED_DEVICE_CIDRS;
      } else {
        process.env.ALLOWED_DEVICE_CIDRS = prevCidrs;
      }
    }
  });

  test('enforces ALLOWED_DEVICE_CIDRS allowlist while never permitting blocked SSRF ranges', () => {
    const cidrs = ['10.20.0.0/16', '192.168.50.0/24', 'fd00:abcd::/32'];

    expect(validateTargetDeviceIp('10.20.1.5', { allowedCidrs: cidrs }).allowed).toBe(true);
    expect(validateTargetDeviceIp('192.168.50.25', { allowedCidrs: cidrs }).allowed).toBe(true);
    expect(validateTargetDeviceIp('fd00:abcd::10', { allowedCidrs: cidrs }).allowed).toBe(true);

    const outside = validateTargetDeviceIp('10.21.0.1', { allowedCidrs: cidrs });
    expect(outside.allowed).toBe(false);
    expect(outside.code).toBe('IP_OUTSIDE_ALLOWLIST');

    // Even a wildcard CIDR must never permit loopback or cloud metadata
    expect(validateTargetDeviceIp('127.0.0.1', { allowedCidrs: ['0.0.0.0/0'] }).allowed).toBe(false);
    expect(validateTargetDeviceIp('169.254.169.254', { allowedCidrs: ['0.0.0.0/0'] }).allowed).toBe(
      false
    );

    // isIpInCidr helper check
    expect(isIpInCidr('10.20.255.254', '10.20.0.0/16')).toBe(true);
    expect(isIpInCidr('10.21.0.1', '10.20.0.0/16')).toBe(false);
  });

  test('deviceValidator and SSHService enforce SSRF guard before accepting or connecting to blocked IPs', async () => {
    const { error } = deviceSchema.validate({
      name: 'Metadata-Target',
      type: 'router',
      ip_address: '169.254.169.254',
      username: 'admin',
      password: 'secret',
    });
    expect(error).toBeDefined();
    expect(error.message).toMatch(/SSRF policy|metadata/i);

    expect(() => assertTargetDeviceIp('127.0.0.1')).toThrow(/loopback/i);

    const ssh = new SSHService();
    await expect(
      ssh.connect({
        id: 'ssrf-1',
        ip_address: '169.254.169.254',
        username: 'admin',
        password: 'pw',
      })
    ).rejects.toThrow(/SSRF policy/i);

    const testRes = await ssh.testConnection({
      id: 'ssrf-2',
      ip_address: '127.0.0.1',
      username: 'admin',
      password: 'pw',
    });
    ssh.shutdown();

    expect(testRes.success).toBe(false);
    expect(testRes.error).toMatch(/SSRF policy|loopback/i);
  });
});

describe('Milestone 2 — Backup Encryption at Rest & Migration CLI', () => {
  const backupKey = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const deviceKey = process.env.DEVICE_ENCRYPTION_KEY;
  const originalBackupKey = process.env.BACKUP_ENCRYPTION_KEY;

  afterEach(() => {
    if (originalBackupKey === undefined) {
      delete process.env.BACKUP_ENCRYPTION_KEY;
    } else {
      process.env.BACKUP_ENCRYPTION_KEY = originalBackupKey;
    }
  });

  test('encryptBackupConfig and decryptBackupConfig round-trip with dedicated BACKUP_ENCRYPTION_KEY and fallback safely', () => {
    process.env.BACKUP_ENCRYPTION_KEY = backupKey;
    const rawConfig = [
      'hostname CORE-R1',
      'enable secret 5 $1$secret$hash',
      'snmp-server community prodRO RO',
      'end',
    ].join('\n');

    const encrypted = encryptBackupConfig(rawConfig);
    expect(isEncryptedSecret(encrypted)).toBe(true);
    expect(encrypted.startsWith(ENC_PREFIX)).toBe(true);
    expect(encrypted).not.toContain('CORE-R1');
    expect(encrypted).not.toContain('prodRO');
    expect(decryptBackupConfig(encrypted)).toBe(rawConfig);

    // Idempotent when already encrypted
    expect(encryptBackupConfig(encrypted)).toBe(encrypted);

    // Backward-compatible: plaintext legacy config is returned unchanged
    expect(decryptBackupConfig('hostname LEGACY-PLAIN')).toBe('hostname LEGACY-PLAIN');

    // Seamless transition: config encrypted earlier with DEVICE_ENCRYPTION_KEY still decrypts
    const encryptedWithDeviceKey = encryptSecret('hostname ROTATED-KEY', deviceKey);
    expect(decryptBackupConfig(encryptedWithDeviceKey)).toBe('hostname ROTATED-KEY');
  });

  test('ConfigurationBackup.formatBackup and ConfigurationHistory.formatConfig transparently decrypt encrypted configs', () => {
    process.env.BACKUP_ENCRYPTION_KEY = backupKey;

    const encRun = encryptBackupConfig('hostname SW-ACCESS-1\nvlan 10');
    const encStart = encryptBackupConfig('hostname SW-ACCESS-1\nvlan 10\nend');
    const formattedBackup = ConfigurationBackup.formatBackup(
      {
        id: '11111111-1111-4111-8111-111111111111',
        device_id: '22222222-2222-4222-8222-222222222222',
        backup_name: 'Encrypted Snapshot',
        running_config: encRun,
        startup_config: encStart,
      },
      { includeConfig: true }
    );
    expect(formattedBackup.running_config).toBe('hostname SW-ACCESS-1\nvlan 10');
    expect(formattedBackup.startup_config).toBe('hostname SW-ACCESS-1\nvlan 10\nend');

    const encDeployed = encryptBackupConfig('interface Gi0/1\n no shutdown');
    const formattedHistory = ConfigurationHistory.formatConfig({
      id: '33333333-3333-4333-8333-333333333333',
      device_id: '22222222-2222-4222-8222-222222222222',
      prompt: 'Enable Gi0/1',
      deployed_config: encDeployed,
      status: 'deployed',
    });
    expect(formattedHistory.deployed_config).toBe('interface Gi0/1\n no shutdown');
  });

  test('encryptExistingBackups migration helpers encrypt plaintext rows, skip encrypted ones, and support dry-run', async () => {
    process.env.BACKUP_ENCRYPTION_KEY = backupKey;

    const backupRows = [
      { id: 'b-1', running_config: 'hostname R1', startup_config: null },
      { id: 'b-2', running_config: encryptBackupConfig('hostname R2'), startup_config: null },
    ];
    const historyRows = [
      { id: 'h-1', deployed_config: 'vlan 100' },
      { id: 'h-2', deployed_config: encryptBackupConfig('vlan 200') },
    ];

    const updatedWrites = [];
    const mockSupabase = {
      from: (table) => ({
        select: () => ({
          order: () => ({
            range: async (start) => ({
              data: start === 0 ? (table === 'configuration_backups' ? backupRows : historyRows) : [],
              error: null,
            }),
          }),
          not: () => ({
            order: () => ({
              range: async (start) => ({
                data: start === 0 ? historyRows : [],
                error: null,
              }),
            }),
          }),
        }),
        update: (payload) => ({
          eq: async (_col, id) => {
            updatedWrites.push({ table, id, payload });
            return { error: null };
          },
        }),
      }),
    };

    // Dry run should report 1 plaintext row per table and write nothing
    const dryBackups = await encryptBackupsTable(mockSupabase, { dryRun: true });
    const dryHistories = await encryptHistoriesTable(mockSupabase, { dryRun: true });
    expect(dryBackups).toEqual({ scanned: 2, encrypted: 1, skipped: 1, errors: 0 });
    expect(dryHistories).toEqual({ scanned: 2, encrypted: 1, skipped: 1, errors: 0 });
    expect(updatedWrites).toHaveLength(0);

    // Real run encrypts only the plaintext rows
    const liveBackups = await encryptBackupsTable(mockSupabase, { dryRun: false });
    const liveHistories = await encryptHistoriesTable(mockSupabase, { dryRun: false });
    expect(liveBackups).toEqual({ scanned: 2, encrypted: 1, skipped: 1, errors: 0 });
    expect(liveHistories).toEqual({ scanned: 2, encrypted: 1, skipped: 1, errors: 0 });
    expect(updatedWrites).toHaveLength(2);
    expect(isEncryptedSecret(updatedWrites[0].payload.running_config)).toBe(true);
    expect(decryptBackupConfig(updatedWrites[0].payload.running_config)).toBe('hostname R1');
    expect(isEncryptedSecret(updatedWrites[1].payload.deployed_config)).toBe(true);
    expect(decryptBackupConfig(updatedWrites[1].payload.deployed_config)).toBe('vlan 100');
  });
});

describe('Milestone 2 — Modern SSH Algorithm Defaults & Per-Device Legacy Toggle', () => {
  test('getSSHAlgorithms enforces modern algorithms by default and enables legacy only when allowLegacy=true', () => {
    const ssh = new SSHService();

    const modern = ssh.getSSHAlgorithms();
    expect(modern.kex).toContain('ecdh-sha2-nistp256');
    expect(modern.kex).not.toContain('diffie-hellman-group1-sha1');
    expect(modern.kex).not.toContain('diffie-hellman-group14-sha1');
    expect(modern.cipher).toContain('aes256-gcm@openssh.com');
    expect(modern.cipher).not.toContain('3des-cbc');
    expect(modern.cipher).not.toContain('aes128-cbc');
    expect(modern.hmac).toContain('hmac-sha2-256');
    expect(modern.hmac).not.toContain('hmac-md5');
    expect(modern.hmac).not.toContain('hmac-sha1');
    expect(modern.serverHostKey).toContain('ssh-ed25519');
    expect(modern.serverHostKey).not.toContain('ssh-dss');
    expect(modern.serverHostKey).not.toContain('ssh-rsa');

    const legacy = ssh.getSSHAlgorithms({ allowLegacy: true });
    expect(legacy.kex).toContain('diffie-hellman-group1-sha1');
    expect(legacy.cipher).toContain('3des-cbc');
    expect(legacy.hmac).toContain('hmac-md5');
    expect(legacy.serverHostKey).toContain('ssh-dss');
    expect(legacy.serverHostKey).toContain('ssh-rsa');

    ssh.shutdown();
  });

  test('migration_production_m2.sql & schema.sql define allow_legacy_ssh and sshService preserves hostVerifier exclusion', () => {
    const supabaseDir = path.resolve(__dirname, '../supabase');
    const m2Sql = fs.readFileSync(path.join(supabaseDir, 'migration_production_m2.sql'), 'utf8');
    const schemaSql = fs.readFileSync(path.join(supabaseDir, 'schema.sql'), 'utf8');
    const sshSrc = fs.readFileSync(path.resolve(__dirname, '../services/sshService.js'), 'utf8');

    expect(m2Sql).toContain('allow_legacy_ssh BOOLEAN NOT NULL DEFAULT FALSE');
    expect(schemaSql).toContain('allow_legacy_ssh BOOLEAN NOT NULL DEFAULT FALSE');
    expect(sshSrc).toContain('hostVerifier: () => true');
  });
});

describe('Milestone 2 — Strict Helmet CSP & Granular Rate Limiters', () => {
  const originalEnableRateLimit = process.env.ENABLE_RATE_LIMIT;

  afterEach(() => {
    if (originalEnableRateLimit === undefined) {
      delete process.env.ENABLE_RATE_LIMIT;
    } else {
      process.env.ENABLE_RATE_LIMIT = originalEnableRateLimit;
    }
  });

  test('API responses include strict Content-Security-Policy header', async () => {
    const res = await request(app).get('/api');
    expect(res.status).toBe(200);

    const csp = res.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("font-src 'self' data:");
    expect(csp).toContain('https://lh3.googleusercontent.com');
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  test('createEndpointLimiter enforces HTTP 429 once limit is reached when enabled', async () => {
    process.env.ENABLE_RATE_LIMIT = 'true';

    const miniApp = express();
    miniApp.post(
      '/limited',
      createEndpointLimiter({
        windowMs: 60 * 1000,
        max: 2,
        code: 'TEST_LIMIT_EXCEEDED',
        message: 'Too many test requests',
      }),
      (_req, res) => res.json({ success: true })
    );

    const r1 = await request(miniApp).post('/limited');
    const r2 = await request(miniApp).post('/limited');
    const r3 = await request(miniApp).post('/limited');

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.code).toBe('TEST_LIMIT_EXCEEDED');
  });
});
