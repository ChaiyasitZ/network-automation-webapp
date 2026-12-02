import { describe, test, expect } from '@jest/globals';
import { EventEmitter } from 'events';
import {
  ENC_PREFIX,
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
  redactCiscoSecrets,
} from '../utils/crypto.js';
import { evaluateConfigSafety } from '../utils/configSafetyPolicy.js';
import { SSHService } from '../services/sshService.js';

describe('Crypto & Secret Redaction Utilities', () => {
  const testKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  test('encryptSecret and decryptSecret should round-trip with random IVs', () => {
    const cipher1 = encryptSecret('CiscoSecret123!', testKey);
    const cipher2 = encryptSecret('CiscoSecret123!', testKey);

    expect(isEncryptedSecret(cipher1)).toBe(true);
    expect(cipher1.startsWith(ENC_PREFIX)).toBe(true);
    expect(cipher1).not.toBe(cipher2);
    expect(decryptSecret(cipher1, testKey)).toBe('CiscoSecret123!');
    expect(decryptSecret(cipher2, testKey)).toBe('CiscoSecret123!');
  });

  test('encryptSecret should be idempotent for already-encrypted secrets', () => {
    const cipher = encryptSecret('MyPass', testKey);
    expect(encryptSecret(cipher, testKey)).toBe(cipher);
  });

  test('decryptSecret should return legacy plaintext values as-is', () => {
    expect(decryptSecret('legacy-plain-pw', testKey)).toBe('legacy-plain-pw');
    expect(decryptSecret('', testKey)).toBe('');
    expect(decryptSecret(null, testKey)).toBeNull();
  });

  test('redactCiscoSecrets should mask passwords, enable secrets, communities, and keys', () => {
    const raw = [
      'enable secret 5 $1$xyz$hashvalue',
      'username admin privilege 15 secret SuperSecret99',
      'snmp-server community privateRO RO',
      'tacacs-server key 7 0822455D0A16',
    ].join('\n');

    const redacted = redactCiscoSecrets(raw);
    expect(redacted).not.toContain('$1$xyz$hashvalue');
    expect(redacted).not.toContain('SuperSecret99');
    expect(redacted).not.toContain('privateRO');
    expect(redacted).not.toContain('0822455D0A16');
    expect(redacted).toContain('[REDACTED]');
  });
});

describe('Backend Configuration Safety Policy Gate', () => {
  test('should block destructive commands like reload, write erase, delete flash, and no ip ssh', () => {
    const dangerousConfigs = [
      'reload',
      'write erase',
      'erase startup-config',
      'delete /force flash:vlan.dat',
      'no ip ssh',
      'no username admin',
      'no aaa new-model',
      'line vty 0 4\n no transport input ssh',
    ];

    for (const cfg of dangerousConfigs) {
      const result = evaluateConfigSafety(cfg, { ip_address: '10.0.0.1' });
      expect(result.allowed).toBe(false);
      expect(result.violations.length).toBeGreaterThan(0);
    }
  });

  test('should block shutting down or removing IP on Management interface or device SSH IP', () => {
    const shutMgmt = evaluateConfigSafety('interface Management0/0\n shutdown', {
      ip_address: '10.10.10.1',
    });
    expect(shutMgmt.allowed).toBe(false);

    const dropDeviceIp = evaluateConfigSafety(
      'interface Vlan10\n no ip address 10.10.10.1 255.255.255.0',
      { ip_address: '10.10.10.1' }
    );
    expect(dropDeviceIp.allowed).toBe(false);
  });

  test('should allow safe Cisco L2/L3 configurations and emit warnings when appropriate', () => {
    const safeConfig = [
      'vlan 100',
      ' name SALES',
      'interface GigabitEthernet0/1',
      ' description Uplink to Core',
      ' switchport mode trunk',
      ' switchport trunk allowed vlan 100,200',
      ' no shutdown',
    ].join('\n');

    const result = evaluateConfigSafety(safeConfig, { ip_address: '192.168.1.1' });
    expect(result.allowed).toBe(true);
    expect(result.violations).toHaveLength(0);

    const shutNonMgmt = evaluateConfigSafety('interface GigabitEthernet0/2\n shutdown', {
      ip_address: '192.168.1.1',
    });
    expect(shutNonMgmt.allowed).toBe(true);
    expect(shutNonMgmt.warnings.length).toBe(1);
  });
});

describe('SSHService Reliability & Safety (Mocked Stream)', () => {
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

  test('should send enable_password (not login password) when entering enable mode', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let mode = 'init';

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (mode === 'init') {
        mode = 'user';
        stream.emit('data', Buffer.from('Router> '));
      } else if (cmd === 'enable') {
        stream.emit('data', Buffer.from('Password: '));
      } else if (cmd === 'ENABLE_ONLY_SECRET') {
        stream.emit('data', Buffer.from('Router# '));
      } else if (cmd === 'configure terminal') {
        stream.emit('data', Buffer.from('Router(config)# '));
      } else if (cmd === 'end') {
        stream.emit('data', Buffer.from('Router# '));
      } else if (cmd === 'write memory') {
        stream.emit('data', Buffer.from('[OK]\r\nRouter# '));
      } else {
        stream.emit('data', Buffer.from('Router(config)# '));
      }
    });

    const result = await ssh.sendConfigCommands(
      {
        id: 'dev-1',
        type: 'router',
        ip_address: '10.0.0.1',
        username: 'admin',
        password: 'LOGIN_PASSWORD',
        enable_password: 'ENABLE_ONLY_SECRET',
      },
      'hostname R1-LAB',
      { connection }
    );

    ssh.shutdown();
    expect(result.success).toBe(true);
    expect(writtenLines).toContain('ENABLE_ONLY_SECRET');
    expect(writtenLines).not.toContain('LOGIN_PASSWORD');
    expect(writtenLines).toContain('write memory');
  });

  test('should abort on CLI error and NEVER run write memory', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('Switch# '));
      } else if (cmd === 'configure terminal') {
        stream.emit('data', Buffer.from('Switch(config)# '));
      } else if (cmd === 'bogus invalid command') {
        stream.emit(
          'data',
          Buffer.from("% Invalid input detected at '^' marker.\r\nSwitch(config)# ")
        );
      } else if (cmd === 'end') {
        stream.emit('data', Buffer.from('Switch# '));
      } else {
        stream.emit('data', Buffer.from('Switch(config)# '));
      }
    });

    await expect(
      ssh.sendConfigCommands(
        {
          id: 'dev-2',
          type: 'switch',
          ip_address: '10.0.0.2',
          username: 'admin',
          password: 'pw',
        },
        'bogus invalid command\nhostname SHOULD-NOT-RUN',
        { connection }
      )
    ).rejects.toThrow(/aborted/i);

    ssh.shutdown();
    expect(writtenLines).not.toContain('write memory');
    expect(writtenLines).not.toContain('copy running-config startup-config');
    expect(writtenLines).not.toContain('hostname SHOULD-NOT-RUN');
  });

  test('should use copy running-config startup-config on Nexus devices', async () => {
    process.env.SSH_COMMAND_DELAY_MS = '0';
    const ssh = new SSHService();
    let initialized = false;

    const { connection, writtenLines } = createMockSshConnection((cmd, stream) => {
      if (!initialized) {
        initialized = true;
        stream.emit('data', Buffer.from('Nexus9k# '));
      } else if (cmd === 'configure terminal') {
        stream.emit('data', Buffer.from('Nexus9k(config)# '));
      } else if (cmd === 'end' || cmd === 'copy running-config startup-config') {
        stream.emit('data', Buffer.from('Nexus9k# '));
      } else {
        stream.emit('data', Buffer.from('Nexus9k(config)# '));
      }
    });

    const result = await ssh.sendConfigCommands(
      {
        id: 'dev-3',
        type: 'nexus',
        ip_address: '10.0.0.3',
        username: 'admin',
        password: 'pw',
      },
      'vlan 200',
      { connection }
    );

    ssh.shutdown();
    expect(result.success).toBe(true);
    expect(writtenLines).toContain('copy running-config startup-config');
    expect(writtenLines).not.toContain('write memory');
  });

  test('withDeviceLock should serialize concurrent operations for the same device', async () => {
    const ssh = new SSHService();
    const trace = [];

    const task1 = ssh.withDeviceLock('same-dev', async () => {
      trace.push('start-1');
      await new Promise((r) => setTimeout(r, 25));
      trace.push('end-1');
      return 1;
    });

    const task2 = ssh.withDeviceLock('same-dev', async () => {
      trace.push('start-2');
      trace.push('end-2');
      return 2;
    });

    const results = await Promise.all([task1, task2]);
    ssh.shutdown();

    expect(results).toEqual([1, 2]);
    expect(trace).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
  });
});
