import { describe, test, expect, afterEach } from '@jest/globals';
import { EventEmitter } from 'events';
import { SSHService } from '../services/sshService.js';

function createMockStream(onWrite) {
  const stream = new EventEmitter();
  stream.destroyed = false;
  stream.writes = [];
  stream.write = (chunk) => {
    const str = String(chunk);
    stream.writes.push(str);
    onWrite?.(str, stream);
  };
  stream.end = () => {
    stream.destroyed = true;
    stream.emit('close');
  };
  return stream;
}

describe('SSHService Backup Retrieval & Prompt Race Protection', () => {
  const services = [];

  function makeService() {
    const svc = new SSHService();
    services.push(svc);
    return svc;
  }

  afterEach(() => {
    while (services.length > 0) {
      services.pop().shutdown();
    }
  });

  test('persistent session handles echoed CRLF, deferred R6# prompt, terminal length 0, and --More-- without truncating running-config', async () => {
    const ssh = makeService();
    const device = {
      id: 'dev-1',
      name: 'R6',
      ip_address: '10.6.0.1',
      username: 'admin',
      password: 'secret',
    };

    const stream = createMockStream((written, s) => {
      if (written === '\r\n') {
        setImmediate(() => s.emit('data', Buffer.from('\r\n')));
        setTimeout(() => s.emit('data', Buffer.from('R6#')), 15);
      } else if (written === 'terminal length 0\r\n') {
        setImmediate(() => s.emit('data', Buffer.from('terminal length 0\r\nR6#')));
      } else if (written === 'show running-config\r\n') {
        setImmediate(() => {
          s.emit(
            'data',
            Buffer.from(
              'show running-config\r\nBuilding configuration...\r\nCurrent configuration : 180 bytes\r\n!\r\nversion 15.2\r\nhostname R6\r\n --More-- '
            )
          );
        });
      } else if (written === ' ') {
        setImmediate(() => {
          s.emit(
            'data',
            Buffer.from(
              '\x08\x08\x08\x08\x08\x08\x08\x08\x08         \x08\x08\x08\x08\x08\x08\x08\x08\x08interface GigabitEthernet0/0\r\n ip address 10.0.0.1 255.255.255.0\r\n!\r\nend\r\n\r\nR6#'
            )
          );
        });
      }
    });

    ssh.persistentSessions.set('dev-1_persistent', {
      connection: {
        _isReady: true,
        _readableState: { destroyed: false },
        _writableState: { destroyed: false },
        end: () => {},
      },
      deviceId: 'dev-1',
      deviceConfig: device,
      createdAt: Date.now(),
      lastUsed: Date.now(),
      useCount: 1,
      isPrivileged: true,
      pagingDisabled: false,
      busy: false,
      privilegedStream: stream,
      sessionKey: 'dev-1_persistent',
    });

    const res = await ssh.getRunningConfig(device);

    expect(res.success).toBe(true);
    expect(res.sessionReused).toBe(true);
    expect(res.config).toContain('hostname R6');
    expect(res.config).toContain('interface GigabitEthernet0/0');
    expect(res.config).toContain('ip address 10.0.0.1 255.255.255.0');
    expect(res.config).toContain('end');
    expect(res.config).not.toContain('R6#');
    expect(res.config).not.toContain('--More--');
    expect(res.config).not.toContain('terminal length 0');
    expect(res.size).toBe(Buffer.byteLength(res.config, 'utf8'));
    expect(stream.writes).toContain('terminal length 0\r\n');
    expect(stream.writes).toContain('show running-config\r\n');
  });

  test('falls back to fresh executeCommandWithEnable and drops corrupted persistent session when only R6# is returned', async () => {
    const ssh = makeService();
    const device = {
      id: 'dev-2',
      name: 'R6',
      ip_address: '10.6.0.2',
      username: 'admin',
      password: 'secret',
    };

    let endedCount = 0;
    const dummyStream = createMockStream();
    ssh.persistentSessions.set('dev-2_persistent', {
      connection: {
        _isReady: true,
        _readableState: { destroyed: false },
        _writableState: { destroyed: false },
        end: () => {
          endedCount++;
        },
      },
      deviceId: 'dev-2',
      deviceConfig: device,
      createdAt: Date.now(),
      lastUsed: Date.now(),
      useCount: 1,
      isPrivileged: true,
      pagingDisabled: true,
      busy: false,
      privilegedStream: dummyStream,
      sessionKey: 'dev-2_persistent',
    });

    ssh.executeCommandOnPersistentSession = async () => ({
      success: true,
      output: 'R6#',
    });

    ssh.executeCommandWithEnable = async () => ({
      success: true,
      output: [
        'Building configuration...',
        'Current configuration : 140 bytes',
        '!',
        'version 15.2',
        'hostname R6',
        'interface GigabitEthernet0/0',
        ' ip address 10.0.0.1 255.255.255.0',
        'end',
        'R6#',
      ].join('\r\n'),
    });

    const res = await ssh.getRunningConfig(device);

    expect(res.success).toBe(true);
    expect(res.sessionReused).toBeUndefined();
    expect(res.config).toContain('hostname R6');
    expect(res.config).toContain('interface GigabitEthernet0/0');
    expect(res.config).not.toContain('R6#');
    expect(ssh.persistentSessions.has('dev-2_persistent')).toBe(false);
    expect(endedCount).toBe(1);
  });

  test('_validateRetrievedConfig rejects prompts, empty output, CLI errors, missing startup config, and accepts valid configs', () => {
    const ssh = makeService();

    expect(ssh._validateRetrievedConfig('R6#').valid).toBe(false);
    expect(ssh._validateRetrievedConfig('').valid).toBe(false);
    expect(ssh._validateRetrievedConfig('% Invalid input detected at marker').valid).toBe(false);
    expect(ssh._validateRetrievedConfig('%% startup-config is not present', 'startup-config')).toEqual({
      valid: false,
      reason: 'Startup configuration is not present on device (save config with write memory first)',
    });

    const validIos = 'version 15.2\nhostname R6\ninterface GigabitEthernet0/0\n no shutdown\nend';
    expect(ssh._validateRetrievedConfig(validIos, 'running-config')).toEqual({ valid: true });

    const validNxos = '!Command: show running-config\nversion 9.3(5)\nhostname NX-SW1\nfeature ospf';
    expect(ssh._validateRetrievedConfig(validNxos, 'running-config')).toEqual({ valid: true });
  });

  test('establishPrivilegedSession disables paging and detaches listeners so later ">" output does not trigger enable', async () => {
    const ssh = makeService();
    const device = { id: 'dev-3', password: 'pw', enable_password: 'enpw' };

    const stream = createMockStream((written, s) => {
      if (written === '\r\n') {
        setImmediate(() => s.emit('data', Buffer.from('R6#')));
      } else if (written === 'terminal length 0\r\n') {
        setImmediate(() => s.emit('data', Buffer.from('terminal length 0\r\nR6#')));
      }
    });

    const mockConn = {
      shell: (cb) => cb(null, stream),
    };

    const result = await ssh.establishPrivilegedSession(mockConn, device);

    expect(result.isPrivileged).toBe(true);
    expect(result.pagingDisabled).toBe(true);
    expect(stream.writes).toEqual(['\r\n', 'terminal length 0\r\n']);

    const writesBeforeLaterData = stream.writes.length;
    stream.emit('data', Buffer.from(' description Uplink -> Core > Firewall\r\n'));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(stream.writes.length).toBe(writesBeforeLaterData);
  });

  test('executeCommandWithEnable handles MOTD banners with #, enable prompt, and split-packet end/R6# prompts cleanly', async () => {
    const ssh = makeService();
    const device = {
      id: 'dev-4',
      name: 'R6',
      ip_address: '10.6.0.4',
      username: 'admin',
      password: 'pw',
      enable_password: 'enpw',
    };

    const stream = createMockStream((written, s) => {
      if (written === 'enable\r\n') {
        setImmediate(() => s.emit('data', Buffer.from('Password: ')));
      } else if (written === 'enpw\r\n') {
        setImmediate(() => s.emit('data', Buffer.from('\r\nR6#')));
      } else if (written === 'terminal length 0\r\n') {
        setImmediate(() => s.emit('data', Buffer.from('terminal length 0\r\nR6#')));
      } else if (written === 'show running-config\r\n') {
        setImmediate(() => {
          s.emit(
            'data',
            Buffer.from(
              'show running-config\r\nBuilding configuration...\r\n!\r\nversion 15.2\r\nhostname R6\r\n!\r\nend\r\nR6'
            )
          );
          setTimeout(() => {
            s.emit('data', Buffer.from('#'));
          }, 15);
        });
      }
    });

    const mockConn = {
      _isReady: true,
      _sock: { readyState: 'open', destroyed: false },
      shell: (_opts, cb) => {
        cb(null, stream);
        setImmediate(() => {
          stream.emit('data', Buffer.from('#### WARNING: AUTHORIZED ACCESS ONLY ####\r\nR6>'));
        });
      },
      end: () => {},
    };

    ssh.connect = async () => mockConn;

    const res = await ssh.getRunningConfig(device);

    expect(res.success).toBe(true);
    expect(res.config).toContain('version 15.2');
    expect(res.config).toContain('hostname R6');
    expect(res.config).toContain('end');
    expect(res.config).not.toContain('WARNING');
    expect(res.config).not.toContain('R6#');
    expect(res.config).not.toContain('terminal length 0');
  });
});
