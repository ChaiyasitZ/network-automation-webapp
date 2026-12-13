import { Client } from 'ssh2';
import { redactCiscoSecrets } from '../utils/crypto.js';
import { cleanBackupForRestore } from '../utils/configDiff.js';
import { assertTargetDeviceIp } from '../utils/networkGuard.js';
import { withDistributedDeviceLock } from '../lib/distributedLock.js';

const PRIV_PROMPT_REGEX = /(?:^|\r?\n)[\w.-]+#\s*$/;
const USER_PROMPT_REGEX = /(?:^|\r?\n)[\w.-]+>\s*$/;
const CONFIG_PROMPT_REGEX = /(?:^|\r?\n)[\w.-]+\(config[^)]*\)#\s*$/;
const ANY_PROMPT_REGEX = /(?:^|\r?\n)[\w.-]+(?:\(config[^)]*\))?[#>]\s*$/;
const PASSWORD_PROMPT_REGEX = /password:\s*$/i;
const CLI_ERROR_REGEX = /%\s*(?:Invalid|Ambiguous|Incomplete|Unknown|Error)|Bad mask/i;
const ENABLE_DENIED_REGEX = /%\s*(?:No password set|Access denied|Bad secrets)/i;

export class SSHService {
  constructor() {
    this.connections = new Map();
    this.persistentSessions = new Map();
    this.sessionPool = new Map();
    this.deviceLocks = new Map();
    this.sessionTimeout = 600000; // 10 minutes
    this.commandDelayMs = Number(process.env.SSH_COMMAND_DELAY_MS ?? 150);

    this.cleanupInterval = setInterval(() => {
      this.cleanupExpiredSessions();
    }, 120000);
    this.cleanupInterval.unref?.();

    this.healthCheckInterval = setInterval(() => {
      this.healthCheckSessions();
    }, 30000);
    this.healthCheckInterval.unref?.();
  }

  /**
   * Per-device exclusive lock: uses Redis distributed lock (SET NX PX + Lua release + TTL renewal)
   * across replicas when REDIS_URL is configured, and falls back to an in-process FIFO mutex locally.
   */
  async withDeviceLock(deviceId, fn, options = {}) {
    return withDistributedDeviceLock(deviceId, fn, options);
  }

  /**
   * Modern SSH algorithms enforced by default.
   * Legacy Cisco IOS/Catalyst algorithms (3des-cbc, hmac-md5, dh-group1-sha1, ssh-dss)
   * are appended only when allowLegacy is explicitly enabled per device.
   */
  getSSHAlgorithms({ allowLegacy = false } = {}) {
    const modern = {
      kex: [
        'ecdh-sha2-nistp256',
        'ecdh-sha2-nistp384',
        'ecdh-sha2-nistp521',
        'diffie-hellman-group-exchange-sha256',
        'diffie-hellman-group14-sha256',
      ],
      cipher: [
        'aes256-gcm@openssh.com',
        'aes128-gcm@openssh.com',
        'aes256-gcm',
        'aes128-gcm',
        'aes256-ctr',
        'aes192-ctr',
        'aes128-ctr',
      ],
      hmac: ['hmac-sha2-256', 'hmac-sha2-512'],
      serverHostKey: [
        'ssh-ed25519',
        'ecdsa-sha2-nistp256',
        'ecdsa-sha2-nistp384',
        'ecdsa-sha2-nistp521',
        'rsa-sha2-512',
        'rsa-sha2-256',
      ],
    };

    if (!allowLegacy) {
      return modern;
    }

    return {
      kex: [
        ...modern.kex,
        'diffie-hellman-group14-sha1',
        'diffie-hellman-group-exchange-sha1',
        'diffie-hellman-group1-sha1',
      ],
      cipher: [...modern.cipher, 'aes256-cbc', 'aes192-cbc', 'aes128-cbc', '3des-cbc'],
      hmac: [...modern.hmac, 'hmac-sha1', 'hmac-sha1-96', 'hmac-md5', 'hmac-md5-96'],
      serverHostKey: [...modern.serverHostKey, 'ssh-rsa', 'ssh-dss'],
    };
  }

  async connect(deviceConfig) {
    const { id, _id, ip_address, ssh_port, username, password, allow_legacy_ssh } = deviceConfig;
    const deviceId = id || _id;

    // SSRF defense-in-depth: validate IP right before opening any TCP/SSH socket
    assertTargetDeviceIp(ip_address);

    this.disconnect(deviceId);
    console.log(`🔍 Connecting SSH to ${ip_address}:${ssh_port || 22}...`);

    return new Promise((resolve, reject) => {
      const conn = new Client();

      const timeout = setTimeout(() => {
        conn.end();
        reject(new Error('SSH connection timeout - device unreachable'));
      }, 10000);

      conn.on('ready', () => {
        clearTimeout(timeout);
        console.log(`✅ SSH connected to ${ip_address}`);
        conn._isReady = true;

        this.connections.set(deviceId, {
          connection: conn,
          createdAt: Date.now(),
          lastUsed: Date.now(),
          isReady: true,
        });
        resolve(conn);
      });

      conn.on('error', (err) => {
        clearTimeout(timeout);
        console.error(`❌ SSH connection error for ${ip_address}:`, err.message);
        conn._isReady = false;
        this.connections.delete(deviceId);
        this.persistentSessions.delete(`${deviceId}_persistent`);
        reject(err);
      });

      conn.on('keyboard-interactive', (name, instructions, instructionsLang, prompts, finish) => {
        const answers = prompts.map(() => password);
        finish(answers);
      });

      conn.on('close', () => {
        conn._isReady = false;
        this.connections.delete(deviceId);
        this.persistentSessions.delete(`${deviceId}_persistent`);

        const deviceSessions = this.sessionPool.get(deviceId);
        if (deviceSessions) {
          this.sessionPool.set(
            deviceId,
            deviceSessions.filter((s) => s.connection !== conn)
          );
        }
      });

      conn.connect({
        host: ip_address,
        port: ssh_port || 22,
        username,
        password,
        readyTimeout: 15000,
        authTimeout: 10000,
        tryKeyboard: true,
        keepaliveInterval: 15000,
        keepaliveCountMax: 5,
        hostVerifier: () => true,
        algorithms: this.getSSHAlgorithms({ allowLegacy: Boolean(allow_legacy_ssh) }),
        debug: process.env.SSH_DEBUG === 'true',
      });
    });
  }

  async executeCommand(deviceConfig, command) {
    try {
      const deviceId = deviceConfig.id || deviceConfig._id;
      const connObj = this.connections.get(deviceId);
      let conn = connObj ? connObj.connection : null;

      if (!conn || !this.isConnectionHealthy(conn)) {
        conn = await this.connect(deviceConfig);
      } else {
        connObj.lastUsed = Date.now();
      }

      return await new Promise((resolve, reject) => {
        conn.exec(command, (err, stream) => {
          if (err) {
            reject(err);
            return;
          }

          let output = '';
          let errorOutput = '';

          stream.on('close', (code) => {
            if (code === 0) {
              resolve({
                success: true,
                output: output.trim(),
                exitCode: code,
              });
            } else {
              reject(new Error(`Command failed with exit code ${code}: ${errorOutput}`));
            }
          });

          stream.on('data', (data) => {
            output += data.toString();
          });

          stream.stderr?.on('data', (data) => {
            errorOutput += data.toString();
          });
        });
      });
    } catch (error) {
      throw new Error(`SSH execution failed: ${error.message}`);
    }
  }

  /**
   * Deploy configuration commands to a Cisco device over interactive SSH PTY.
   * Guarantees:
   * - Serialized per device via withDeviceLock()
   * - Uses enable_password || password on enable prompt
   * - Aborts immediately on % Invalid / % Ambiguous / % Incomplete / % Error (unless tolerateErrors)
   * - NEVER runs write memory / copy running-config startup-config when any CLI error occurred
   * - Separates Cisco IOS/IOS-XE save ("write memory") from NX-OS ("copy running-config startup-config")
   */
  async sendConfigCommands(deviceConfig, commands, options = {}) {
    const deviceId = deviceConfig.id || deviceConfig._id || deviceConfig.ip_address;

    return this.withDeviceLock(deviceId, async () => {
      const {
        tolerateErrors = false,
        useSession = true,
        connection: injectedConnection = null,
        revertTimerMinutes = 0,
        deferConfirm = false,
        deferSave = false,
      } = options;

      const clampedRevertMinutes =
        deviceConfig.type !== 'nexus' && Number(revertTimerMinutes) > 0
          ? Math.min(60, Math.max(1, Math.round(Number(revertTimerMinutes))))
          : 0;

      const configCommands = String(commands || '')
        .split('\n')
        .map((cmd) => cmd.trim())
        .filter(
          (cmd) =>
            cmd &&
            !cmd.startsWith('!') &&
            !/^configure\s+terminal$/i.test(cmd) &&
            !/^(?:end|exit)$/i.test(cmd) &&
            !/^write\s+memory$/i.test(cmd) &&
            !/^copy\s+running-config\s+startup-config$/i.test(cmd)
        );

      const saveCommand =
        deviceConfig.type === 'nexus' ? 'copy running-config startup-config' : 'write memory';
      const initialConfCommand =
        clampedRevertMinutes > 0
          ? `configure terminal revert timer ${clampedRevertMinutes}`
          : 'configure terminal';

      console.log(
        `🔧 Starting configuration deployment to ${deviceConfig.ip_address} (${configCommands.length} command(s)${
          clampedRevertMinutes > 0 ? `, revert timer: ${clampedRevertMinutes}m` : ''
        })`
      );
      if (process.env.SSH_DEBUG === 'true') {
        console.log(`📝 Commands:\n${redactCiscoSecrets(configCommands.join('\n'))}`);
      }

      let conn;
      let sessionReused = false;
      const sessionKey = `${deviceId}_persistent`;

      const createShell = (connection) =>
        new Promise((resolve, reject) => {
          connection.shell({ pty: true }, (err, stream) => {
            if (err) {
              reject(err);
              return;
            }
            resolve(stream);
          });
        });

      if (injectedConnection) {
        conn = injectedConnection;
        sessionReused = true;
      } else if (useSession) {
        const existingSession = this.persistentSessions.get(sessionKey);
        if (existingSession && this.isSessionValid(existingSession)) {
          conn = existingSession.connection;
          existingSession.lastUsed = Date.now();
          existingSession.useCount++;
          sessionReused = true;
        } else {
          if (existingSession) {
            this.persistentSessions.delete(sessionKey);
            try {
              existingSession.connection?.end();
            } catch {
              // ignore cleanup error
            }
          }
          conn = await this.connect(deviceConfig);
        }
      } else {
        conn = await this.connect(deviceConfig);
      }

      let stream;
      try {
        stream = await createShell(conn);
      } catch (shellError) {
        if (!injectedConnection && sessionReused) {
          this.persistentSessions.delete(sessionKey);
          try {
            conn.end();
          } catch {
            // ignore
          }
          conn = await this.connect(deviceConfig);
          sessionReused = false;
          stream = await createShell(conn);
        } else {
          throw new Error(`Failed to create shell: ${shellError.message}`);
        }
      }

      const deployTimeoutMs =
        Number(process.env.SSH_DEPLOY_TIMEOUT_MS) ||
        Math.max(30000, configCommands.length * 1500 + 20000);
      const delayMs = this.commandDelayMs;

      return await new Promise((resolve, reject) => {
        let fullOutput = '';
        let turnBuffer = '';
        let phase = 'wait_initial_prompt';
        let cmdIdx = 0;
        let lastCommandSent = '';
        let errorCount = 0;
        const cliErrors = [];
        let revertTimerActive = clampedRevertMinutes > 0;
        let revertConfirmed = false;
        let savedToNvram = false;
        let settled = false;
        let stepTimer = null;
        let abortTimer = null;

        const clearAllTimers = () => {
          clearTimeout(timeout);
          if (stepTimer) clearTimeout(stepTimer);
          if (abortTimer) clearTimeout(abortTimer);
        };

        const cleanupConnection = (forceDisconnect = false) => {
          if (injectedConnection) return;
          if (forceDisconnect || !sessionReused) {
            setTimeout(() => {
              this.disconnect(deviceId);
            }, 100).unref?.();
          }
        };

        const finishSuccess = () => {
          if (settled) return;
          settled = true;
          clearAllTimers();
          try {
            stream.end();
          } catch {
            // ignore
          }
          cleanupConnection(false);

          resolve({
            success: true,
            output: fullOutput.trim(),
            commandsExecuted: configCommands,
            commandCount: configCommands.length,
            errorCount,
            hasWarnings: errorCount > 0,
            warningMessage:
              errorCount > 0
                ? `Deployment completed with ${errorCount} warning(s)`
                : null,
            sessionReused,
            revertTimerActive,
            revertConfirmed,
            pendingConfirm: revertTimerActive && !revertConfirmed,
            savedToNvram,
          });
        };

        const finishReject = (err, forceDisconnect = true) => {
          if (settled) return;
          settled = true;
          clearAllTimers();
          try {
            stream.end();
          } catch {
            // ignore
          }
          if (forceDisconnect && sessionReused && !injectedConnection) {
            this.persistentSessions.delete(sessionKey);
          }
          cleanupConnection(forceDisconnect);
          reject(err);
        };

        const writeLine = (cmd) => {
          lastCommandSent = cmd;
          turnBuffer = '';
          stream.write(cmd + '\r\n');
        };

        const scheduleWrite = (fn) => {
          if (delayMs <= 0) {
            fn();
          } else {
            stepTimer = setTimeout(() => {
              if (!settled) fn();
            }, delayMs);
            stepTimer.unref?.();
          }
        };

        const timeout = setTimeout(() => {
          finishReject(
            new Error('Configuration deployment timeout - device unresponsive'),
            true
          );
        }, deployTimeoutMs);
        timeout.unref?.();

        const abortWithoutSaving = (reasonText) => {
          if (phase === 'aborting' || settled) return;
          phase = 'aborting';
          console.error(
            `❌ Aborting deployment on ${deviceConfig.ip_address} (skipping save): ${reasonText}`
          );
          try {
            stream.write('end\r\n');
            if (revertTimerActive) {
              console.warn(
                `↩️ Triggering immediate "configure revert now" on ${deviceConfig.ip_address}`
              );
              stream.write('configure revert now\r\n');
            }
          } catch {
            // ignore
          }
          abortTimer = setTimeout(() => {
            const abortErr = new Error(
              `Configuration deployment aborted due to CLI error on "${lastCommandSent || 'command'}": ${reasonText}`
            );
            abortErr.cliErrors = [...cliErrors];
            abortErr.failedCommand = lastCommandSent;
            abortErr.revertTimerActive = revertTimerActive;
            abortErr.revertedImmediately = revertTimerActive;
            abortErr.commandsSentBeforeError = cmdIdx;
            finishReject(abortErr, false);
          }, 100);
          abortTimer.unref?.();
        };

        const sendNextConfigOrFinish = () => {
          if (cmdIdx < configCommands.length) {
            const nextCmd = configCommands[cmdIdx++];
            console.log(
              `➡️ Sending command ${cmdIdx}/${configCommands.length}: ${redactCiscoSecrets(nextCmd)}`
            );
            scheduleWrite(() => writeLine(nextCmd));
            return;
          }

          phase = 'wait_end';
          scheduleWrite(() => writeLine('end'));
        };

        stream.on('data', (data) => {
          if (settled) return;
          const chunk = data.toString();
          fullOutput += chunk;
          turnBuffer += chunk;

          if (process.env.SSH_DEBUG === 'true') {
            console.log(`📥 Received: ${redactCiscoSecrets(chunk.trim())}`);
          }

          if (phase === 'aborting') {
            return;
          }

          // Graceful fallback if device rejects "configure terminal revert timer" (archive not enabled)
          if (
            phase === 'wait_conf_t' &&
            revertTimerActive &&
            (CLI_ERROR_REGEX.test(turnBuffer) || /archive\s+is\s+not\s+enabled|not\s+configured/i.test(turnBuffer))
          ) {
            console.warn(
              `⚠️ Device ${deviceConfig.ip_address} does not support "configure terminal revert timer"; falling back to standard "configure terminal"`
            );
            revertTimerActive = false;
            phase = 'wait_conf_t_fallback';
            scheduleWrite(() => writeLine('configure terminal'));
            return;
          }

          // Detect CLI errors during config execution
          if (
            (phase === 'sending_config' || phase === 'wait_conf_t' || phase === 'wait_conf_t_fallback') &&
            CLI_ERROR_REGEX.test(turnBuffer)
          ) {
            errorCount++;
            const errLine =
              turnBuffer
                .split(/\r?\n/)
                .find((l) => CLI_ERROR_REGEX.test(l))
                ?.trim() || 'CLI syntax error';
            cliErrors.push(errLine);

            if (!tolerateErrors) {
              abortWithoutSaving(errLine);
              return;
            }
          }

          switch (phase) {
            case 'wait_initial_prompt': {
              if (CONFIG_PROMPT_REGEX.test(turnBuffer)) {
                revertTimerActive = false;
                phase = 'sending_config';
                turnBuffer = '';
                sendNextConfigOrFinish();
              } else if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'wait_conf_t';
                scheduleWrite(() => writeLine(initialConfCommand));
              } else if (USER_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'wait_enable';
                scheduleWrite(() => writeLine('enable'));
              }
              break;
            }

            case 'wait_enable': {
              if (ENABLE_DENIED_REGEX.test(turnBuffer)) {
                finishReject(
                  new Error('Cannot enter privileged mode: device rejected enable command'),
                  false
                );
                return;
              }
              if (PASSWORD_PROMPT_REGEX.test(turnBuffer)) {
                const enableSecret = deviceConfig.enable_password || deviceConfig.password;
                turnBuffer = '';
                stream.write(enableSecret + '\r\n');
              } else if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'wait_conf_t';
                scheduleWrite(() => writeLine(initialConfCommand));
              } else if (USER_PROMPT_REGEX.test(turnBuffer)) {
                finishReject(
                  new Error('Authentication failed entering privileged enable mode'),
                  false
                );
              }
              break;
            }

            case 'wait_conf_t':
            case 'wait_conf_t_fallback': {
              if (ANY_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'sending_config';
                turnBuffer = '';
                sendNextConfigOrFinish();
              }
              break;
            }

            case 'sending_config': {
              if (ANY_PROMPT_REGEX.test(turnBuffer)) {
                turnBuffer = '';
                sendNextConfigOrFinish();
              }
              break;
            }

            case 'wait_end': {
              if (ANY_PROMPT_REGEX.test(turnBuffer)) {
                turnBuffer = '';
                if (errorCount > 0 && !tolerateErrors) {
                  finishReject(
                    new Error(
                      `Configuration deployment aborted with ${errorCount} error(s): ${cliErrors.join('; ')}`
                    ),
                    false
                  );
                  return;
                }

                // Caller wants to run post-check operational validation before confirming & saving
                if ((revertTimerActive && deferConfirm) || deferSave) {
                  phase = 'done';
                  finishSuccess();
                  return;
                }

                if (revertTimerActive) {
                  phase = 'wait_confirm';
                  console.log(`✅ Confirming revert-timer change via "configure confirm"`);
                  scheduleWrite(() => writeLine('configure confirm'));
                  return;
                }

                phase = 'wait_save';
                console.log(`💾 Saving configuration via "${saveCommand}"`);
                scheduleWrite(() => writeLine(saveCommand));
              }
              break;
            }

            case 'wait_confirm': {
              if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                revertConfirmed = true;
                turnBuffer = '';
                phase = 'wait_save';
                console.log(`💾 Saving configuration via "${saveCommand}"`);
                scheduleWrite(() => writeLine(saveCommand));
              }
              break;
            }

            case 'wait_save': {
              if (
                /\[confirm\]/i.test(turnBuffer) ||
                /Destination filename/i.test(turnBuffer)
              ) {
                turnBuffer = '';
                stream.write('\r\n');
                return;
              }
              if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                savedToNvram = true;
                phase = 'done';
                finishSuccess();
              }
              break;
            }
          }
        });

        stream.on('close', () => {
          if (settled) return;
          if (phase === 'done') {
            finishSuccess();
          } else if (phase === 'aborting') {
            finishReject(
              new Error(
                `Configuration deployment aborted due to CLI error: ${cliErrors.join('; ')}`
              ),
              false
            );
          } else {
            finishReject(new Error('SSH session closed unexpectedly'), true);
          }
        });

        stream.on('error', (error) => {
          finishReject(new Error(`SSH stream error: ${error.message}`), true);
        });

        // Trigger initial prompt cleanly
        stream.write('\r\n');
      });
    });
  }

  async executeCommandWithEnable(deviceConfig, command) {
    try {
      const conn = await this.connect(deviceConfig);

      return await new Promise((resolve, reject) => {
        if (!this.isConnectionHealthy(conn)) {
          reject(new Error('Connection not healthy for shell creation'));
          return;
        }

        conn.shell({ pty: true }, (err, stream) => {
          if (err) {
            reject(new Error(`Failed to create shell: ${err.message}`));
            return;
          }

          const isConfigCmd = /running-config|startup-config|show configuration/i.test(command);
          let phase = 'init';
          let phaseBuf = '';
          let commandOutput = '';
          let activeCommand = command;
          let commandSent = false;
          let settled = false;
          let lastActivity = Date.now();
          let enableCheckTimer = null;
          let pagingFallbackTimer = null;
          let settleTimer = null;

          let timeout = null;
          let inactivityCheck = null;

          const onData = (data) => {
            const chunk = data.toString();
            lastActivity = Date.now();

            if (phase === 'init' || phase === 'enable' || phase === 'password') {
              phaseBuf += chunk;
              const tail = this._stripTerminalNoise(phaseBuf).slice(-200);

              if (PRIV_PROMPT_REGEX.test(tail)) {
                if (enableCheckTimer) {
                  clearTimeout(enableCheckTimer);
                  enableCheckTimer = null;
                }
                enterDisablePagingOrRun(command);
                return;
              }

              if (phase === 'init' && USER_PROMPT_REGEX.test(tail)) {
                phase = 'enable';
                phaseBuf = '';
                stream.write('enable\r\n');
                enableCheckTimer = setTimeout(() => {
                  if (!settled && (phase === 'enable' || phase === 'password')) {
                    stream.write('\r\n');
                  }
                }, 5000);
                enableCheckTimer.unref?.();
                return;
              }

              if (phase === 'enable') {
                if (PASSWORD_PROMPT_REGEX.test(tail)) {
                  phase = 'password';
                  phaseBuf = '';
                  stream.write((deviceConfig.enable_password || deviceConfig.password) + '\r\n');
                  return;
                }
                if (tail.includes('% No password set')) {
                  const fallbackCmd = command.includes('running-config')
                    ? 'show configuration'
                    : command;
                  enterDisablePagingOrRun(fallbackCmd);
                  return;
                }
                if (USER_PROMPT_REGEX.test(tail)) {
                  if (ENABLE_DENIED_REGEX.test(tail)) {
                    finishReject(
                      new Error(
                        'Cannot enter privileged mode: Device configuration prevents enable command'
                      )
                    );
                  } else {
                    phaseBuf = '';
                    stream.write('enable\r\n');
                  }
                }
                return;
              }

              if (phase === 'password' && USER_PROMPT_REGEX.test(tail)) {
                if (ENABLE_DENIED_REGEX.test(tail)) {
                  finishReject(
                    new Error(
                      'Cannot enter privileged mode: Device configuration prevents enable command'
                    )
                  );
                } else {
                  phase = 'enable';
                  phaseBuf = '';
                  stream.write('enable\r\n');
                }
              }
              return;
            }

            if (phase === 'disable_paging') {
              phaseBuf += chunk;
              const tail = this._stripTerminalNoise(phaseBuf).slice(-160);
              if (PRIV_PROMPT_REGEX.test(tail) || USER_PROMPT_REGEX.test(tail)) {
                if (pagingFallbackTimer) {
                  clearTimeout(pagingFallbackTimer);
                  pagingFallbackTimer = null;
                }
                enterRunCommand(activeCommand);
              }
              return;
            }

            if (phase === 'run_command') {
              commandOutput += chunk;

              if (/--\s*More\s*--/i.test(chunk)) {
                if (settleTimer) {
                  clearTimeout(settleTimer);
                  settleTimer = null;
                }
                stream.write(' ');
                return;
              }

              const cleanOutput = this._stripTerminalNoise(commandOutput);
              const tail = cleanOutput.slice(-160);

              if (!cleanOutput.includes('\n')) {
                return;
              }

              if (isConfigCmd) {
                if (
                  (CLI_ERROR_REGEX.test(cleanOutput) ||
                    /startup-config is not present/i.test(cleanOutput)) &&
                  ANY_PROMPT_REGEX.test(tail)
                ) {
                  finishResolve({ success: true, output: commandOutput.trim() });
                  return;
                }

                if (/(?:^|\n)end\n/.test(cleanOutput) && PRIV_PROMPT_REGEX.test(tail)) {
                  finishResolve({ success: true, output: commandOutput.trim() });
                  return;
                }

                if (
                  PRIV_PROMPT_REGEX.test(tail) &&
                  cleanOutput.trim().length > activeCommand.length + 10
                ) {
                  if (settleTimer) clearTimeout(settleTimer);
                  settleTimer = setTimeout(() => {
                    finishResolve({ success: true, output: commandOutput.trim() });
                  }, 1200);
                  settleTimer.unref?.();
                }
              } else if (ANY_PROMPT_REGEX.test(tail)) {
                if (settleTimer) clearTimeout(settleTimer);
                settleTimer = setTimeout(() => {
                  finishResolve({ success: true, output: commandOutput.trim() });
                }, 1000);
                settleTimer.unref?.();
              }
            }
          };

          const onClose = () => {
            cleanupTimers();
            if (settled) return;
            if (commandSent) {
              settled = true;
              resolve({ success: true, output: commandOutput.trim() });
            } else {
              settled = true;
              reject(new Error('Connection closed before command could be sent'));
            }
          };

          const onError = (error) => {
            finishReject(new Error(`SSH stream error: ${error.message}`));
          };

          const cleanupTimers = () => {
            if (timeout) clearTimeout(timeout);
            if (inactivityCheck) clearInterval(inactivityCheck);
            if (enableCheckTimer) clearTimeout(enableCheckTimer);
            if (pagingFallbackTimer) clearTimeout(pagingFallbackTimer);
            if (settleTimer) clearTimeout(settleTimer);
            stream.removeListener('data', onData);
            stream.removeListener('close', onClose);
            stream.removeListener('error', onError);
          };

          const finishResolve = (result) => {
            if (settled) return;
            settled = true;
            cleanupTimers();
            stream.end();
            resolve(result);
          };

          const finishReject = (error) => {
            if (settled) return;
            settled = true;
            cleanupTimers();
            stream.end();
            reject(error);
          };

          const enterRunCommand = (cmdToRun) => {
            if (settled) return;
            phase = 'run_command';
            activeCommand = cmdToRun;
            commandOutput = '';
            commandSent = true;
            lastActivity = Date.now();
            stream.write(cmdToRun + '\r\n');
          };

          const enterDisablePagingOrRun = (cmdToRun) => {
            if (settled) return;
            if (isConfigCmd) {
              phase = 'disable_paging';
              activeCommand = cmdToRun;
              phaseBuf = '';
              stream.write('terminal length 0\r\n');
              pagingFallbackTimer = setTimeout(() => {
                if (!settled && phase === 'disable_paging') {
                  enterRunCommand(cmdToRun);
                }
              }, 2500);
              pagingFallbackTimer.unref?.();
            } else {
              enterRunCommand(cmdToRun);
            }
          };

          timeout = setTimeout(() => {
            finishReject(new Error('Command execution timeout after 180 seconds'));
          }, 180000);
          timeout.unref?.();

          inactivityCheck = setInterval(() => {
            if (commandSent && Date.now() - lastActivity > 15000) {
              finishResolve({ success: true, output: commandOutput.trim() });
            }
          }, 2000);
          inactivityCheck.unref?.();

          stream.on('data', onData);
          stream.on('close', onClose);
          stream.on('error', onError);
        });
      });
    } catch (error) {
      throw new Error(`SSH execution with enable failed: ${error.message}`);
    }
  }

  isConnectionHealthy(conn) {
    return !!(
      conn &&
      conn._isReady === true &&
      conn._sock &&
      conn._sock.readyState === 'open' &&
      !conn._sock.destroyed
    );
  }

  disconnect(deviceId) {
    const actualId = typeof deviceId === 'object' ? deviceId.toString() : deviceId;
    const connObj = this.connections.get(actualId);
    if (connObj) {
      connObj.connection._isReady = false;
      connObj.connection.end();
      this.connections.delete(actualId);
      console.log(`🔌 Disconnected device ID: ${actualId}`);
    }
  }

  disconnectAll() {
    console.log(`🔌 Disconnecting all SSH connections (${this.connections.size} active)`);
    for (const [, conn] of this.connections) {
      try {
        conn.connection.end();
      } catch {
        // ignore
      }
    }
    this.connections.clear();
  }

  // Persistent Session Management
  async getOrCreatePersistentSession(deviceConfig) {
    const { id, _id, ip_address } = deviceConfig;
    const deviceId = id || _id;
    const sessionKey = `${deviceId}_persistent`;

    const existingSession = this.persistentSessions.get(sessionKey);
    if (existingSession && this.isSessionValid(existingSession)) {
      console.log(`♻️ Reusing persistent session for ${ip_address}`);
      existingSession.lastUsed = Date.now();
      existingSession.useCount++;
      return existingSession;
    }

    console.log(`🔄 Creating new persistent session for ${ip_address}`);
    const conn = await this.connect(deviceConfig);
    const privilegedSession = await this.establishPrivilegedSession(conn, deviceConfig);

    const session = {
      connection: conn,
      deviceId,
      deviceConfig,
      createdAt: Date.now(),
      lastUsed: Date.now(),
      useCount: 1,
      isPrivileged: privilegedSession.isPrivileged,
      pagingDisabled: Boolean(privilegedSession.pagingDisabled),
      busy: false,
      privilegedStream: privilegedSession.stream,
      sessionKey,
    };

    this.persistentSessions.set(sessionKey, session);
    return session;
  }

  async establishPrivilegedSession(conn, deviceConfig) {
    return new Promise((resolve) => {
      conn.shell((err, stream) => {
        if (err) {
          return resolve({ isPrivileged: false, pagingDisabled: false, stream: null, error: err.message });
        }

        let settled = false;
        let phase = 'init';
        let buf = '';
        let pagingBuf = '';
        let enableSent = false;
        let pagingFallbackTimer = null;

        const timeout = setTimeout(() => {
          finish({ isPrivileged: false, pagingDisabled: false, stream, error: 'Privilege escalation timeout' });
        }, 15000);
        timeout.unref?.();

        const onData = (data) => {
          const chunk = data.toString();

          if (phase === 'disable_paging') {
            pagingBuf += chunk;
            const tail = this._stripTerminalNoise(pagingBuf).slice(-160);
            if (PRIV_PROMPT_REGEX.test(tail) || USER_PROMPT_REGEX.test(tail)) {
              finish({ isPrivileged: true, pagingDisabled: true, stream });
            }
            return;
          }

          buf += chunk;
          const tail = this._stripTerminalNoise(buf).slice(-200);

          if (PRIV_PROMPT_REGEX.test(tail)) {
            phase = 'disable_paging';
            pagingBuf = '';
            stream.write('terminal length 0\r\n');
            pagingFallbackTimer = setTimeout(() => {
              finish({ isPrivileged: true, pagingDisabled: true, stream });
            }, 2500);
            pagingFallbackTimer.unref?.();
            return;
          }

          if (ENABLE_DENIED_REGEX.test(tail)) {
            finish({ isPrivileged: false, pagingDisabled: false, stream, userModeOnly: true });
            return;
          }

          if (USER_PROMPT_REGEX.test(tail) && !enableSent) {
            enableSent = true;
            phase = 'enable';
            buf = '';
            stream.write('enable\r\n');
            return;
          }

          if (PASSWORD_PROMPT_REGEX.test(tail) && enableSent && phase !== 'password') {
            phase = 'password';
            buf = '';
            stream.write((deviceConfig.enable_password || deviceConfig.password) + '\r\n');
          }
        };

        const onError = (error) => {
          finish({ isPrivileged: false, pagingDisabled: false, stream: null, error: error.message });
        };

        const finish = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (pagingFallbackTimer) clearTimeout(pagingFallbackTimer);
          stream.removeListener('data', onData);
          stream.removeListener('error', onError);
          resolve(result);
        };

        stream.on('data', onData);
        stream.on('error', onError);
        stream.write('\r\n');
      });
    });
  }

  isSessionValid(session) {
    if (!session) return false;
    const now = Date.now();
    const isExpired = now - session.lastUsed > this.sessionTimeout;
    const isConnectionAlive = session.connection && session.connection._isReady;
    const hasValidStream = session.privilegedStream && !session.privilegedStream.destroyed;
    const isHealthy =
      session.connection &&
      !session.connection._readableState?.destroyed &&
      !session.connection._writableState?.destroyed;

    return !isExpired && isConnectionAlive && hasValidStream && isHealthy;
  }

  getSessionStats() {
    const stats = {
      activePersistentSessions: this.persistentSessions.size,
      pooledSessions: 0,
      sessions: [],
    };

    for (const [, sessions] of this.sessionPool) {
      stats.pooledSessions += sessions.length;
    }

    for (const [, session] of this.persistentSessions) {
      const isValid = this.isSessionValid(session);
      stats.sessions.push({
        deviceId: session.deviceId,
        deviceIp: session.deviceConfig?.ip_address,
        createdAt: session.createdAt,
        lastUsed: session.lastUsed,
        useCount: session.useCount,
        isPrivileged: session.isPrivileged,
        isValid,
        ageMinutes: Math.round((Date.now() - session.createdAt) / 60000),
        idleMinutes: Math.round((Date.now() - session.lastUsed) / 60000),
      });
    }

    return stats;
  }

  async executeCommandOnPersistentSession(session, command) {
    const stream = session?.privilegedStream;
    if (!stream || stream.destroyed) {
      throw new Error('No active stream available');
    }
    if (session.busy) {
      throw new Error('Persistent session is currently busy');
    }

    session.busy = true;
    session.lastUsed = Date.now();

    try {
      return await new Promise((resolve, reject) => {
        const isConfigCmd = /running-config|startup-config|show configuration/i.test(command);
        let phase = 'sync_prompt';
        let phaseBuf = '';
        let commandOutput = '';
        let settled = false;
        let lastActivity = Date.now();

        let syncDebounceTimer = null;
        let syncFallbackTimer = null;
        let pagingFallbackTimer = null;
        let settleTimer = null;
        let hardTimeout = null;
        let inactivityInterval = null;

        const cleanup = () => {
          if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
          if (syncFallbackTimer) clearTimeout(syncFallbackTimer);
          if (pagingFallbackTimer) clearTimeout(pagingFallbackTimer);
          if (settleTimer) clearTimeout(settleTimer);
          if (hardTimeout) clearTimeout(hardTimeout);
          if (inactivityInterval) clearInterval(inactivityInterval);
          stream.removeListener('data', onData);
          stream.removeListener('error', onError);
          stream.removeListener('close', onClose);
        };

        const finishResolve = (result) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(result);
        };

        const finishReject = (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        };

        const enterRunCommand = () => {
          if (settled) return;
          if (syncFallbackTimer) {
            clearTimeout(syncFallbackTimer);
            syncFallbackTimer = null;
          }
          if (pagingFallbackTimer) {
            clearTimeout(pagingFallbackTimer);
            pagingFallbackTimer = null;
          }
          phase = 'run_command';
          commandOutput = '';
          lastActivity = Date.now();
          stream.write(command + '\r\n');
        };

        const enterDisablePagingOrRun = () => {
          if (settled) return;
          if (syncFallbackTimer) {
            clearTimeout(syncFallbackTimer);
            syncFallbackTimer = null;
          }
          if (!session.pagingDisabled) {
            phase = 'disable_paging';
            phaseBuf = '';
            stream.write('terminal length 0\r\n');
            pagingFallbackTimer = setTimeout(() => {
              session.pagingDisabled = true;
              enterRunCommand();
            }, 2000);
            pagingFallbackTimer.unref?.();
          } else {
            enterRunCommand();
          }
        };

        const onData = (data) => {
          const chunk = data.toString();
          lastActivity = Date.now();

          if (phase === 'sync_prompt') {
            phaseBuf += chunk;
            const tail = this._stripTerminalNoise(phaseBuf).slice(-160);
            if (ANY_PROMPT_REGEX.test(tail)) {
              if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
              syncDebounceTimer = setTimeout(() => {
                enterDisablePagingOrRun();
              }, 80);
              syncDebounceTimer.unref?.();
            }
            return;
          }

          if (phase === 'disable_paging') {
            phaseBuf += chunk;
            const tail = this._stripTerminalNoise(phaseBuf).slice(-160);
            if (ANY_PROMPT_REGEX.test(tail)) {
              session.pagingDisabled = true;
              enterRunCommand();
            }
            return;
          }

          if (phase === 'run_command') {
            commandOutput += chunk;

            if (/--\s*More\s*--/i.test(chunk)) {
              if (settleTimer) {
                clearTimeout(settleTimer);
                settleTimer = null;
              }
              stream.write(' ');
              return;
            }

            const cleanOutput = this._stripTerminalNoise(commandOutput);
            const tail = cleanOutput.slice(-160);

            if (!cleanOutput.includes('\n')) {
              return;
            }

            if (isConfigCmd) {
              if (
                (CLI_ERROR_REGEX.test(cleanOutput) ||
                  /startup-config is not present/i.test(cleanOutput)) &&
                ANY_PROMPT_REGEX.test(tail)
              ) {
                finishResolve({ success: true, output: commandOutput.trim() });
                return;
              }

              if (/(?:^|\n)end\n/.test(cleanOutput) && PRIV_PROMPT_REGEX.test(tail)) {
                finishResolve({ success: true, output: commandOutput.trim() });
                return;
              }

              if (
                PRIV_PROMPT_REGEX.test(tail) &&
                cleanOutput.trim().length > command.length + 10
              ) {
                if (settleTimer) clearTimeout(settleTimer);
                settleTimer = setTimeout(() => {
                  finishResolve({ success: true, output: commandOutput.trim() });
                }, 1000);
                settleTimer.unref?.();
              }
            } else if (ANY_PROMPT_REGEX.test(tail)) {
              if (settleTimer) clearTimeout(settleTimer);
              settleTimer = setTimeout(() => {
                finishResolve({ success: true, output: commandOutput.trim() });
              }, 150);
              settleTimer.unref?.();
            }
          }
        };

        const onError = (error) => {
          finishReject(new Error(`Persistent SSH stream error: ${error.message}`));
        };

        const onClose = () => {
          if (settled) return;
          if (phase === 'run_command' && commandOutput.trim()) {
            finishResolve({ success: true, output: commandOutput.trim() });
          } else {
            finishReject(new Error('Persistent SSH stream closed unexpectedly'));
          }
        };

        hardTimeout = setTimeout(() => {
          if (phase === 'run_command' && commandOutput.trim()) {
            finishResolve({ success: true, output: commandOutput.trim() });
          } else {
            finishReject(new Error('Persistent SSH command timeout after 90 seconds'));
          }
        }, 90000);
        hardTimeout.unref?.();

        inactivityInterval = setInterval(() => {
          if (phase === 'run_command' && commandOutput.length > 0 && Date.now() - lastActivity > 15000) {
            finishResolve({ success: true, output: commandOutput.trim() });
          }
        }, 2000);
        inactivityInterval.unref?.();

        syncFallbackTimer = setTimeout(() => {
          if (!settled && phase === 'sync_prompt') {
            enterDisablePagingOrRun();
          }
        }, 3000);
        syncFallbackTimer.unref?.();

        stream.on('data', onData);
        stream.on('error', onError);
        stream.on('close', onClose);
        stream.write('\r\n');
      });
    } finally {
      session.busy = false;
    }
  }

  healthCheckSessions() {
    for (const [, session] of this.persistentSessions) {
      if (this.isSessionValid(session)) {
        const idleTime = Date.now() - session.lastUsed;
        if (idleTime > 60000 && session.privilegedStream && !session.busy) {
          session.privilegedStream.write('\r\n');
        }
      }
    }
  }

  cleanupExpiredSessions() {
    const now = Date.now();
    for (const [key, session] of this.persistentSessions) {
      if (now - session.lastUsed > this.sessionTimeout) {
        if (session.connection) {
          session.connection.end();
        }
        this.persistentSessions.delete(key);
      }
    }

    for (const [deviceKey, sessions] of this.sessionPool) {
      const validSessions = sessions.filter(
        (session) => now - session.lastUsed <= this.sessionTimeout
      );
      if (validSessions.length !== sessions.length) {
        this.sessionPool.set(deviceKey, validSessions);
      }
    }
  }

  /**
   * Single unified SSH connection test
   */
  async testConnection(deviceConfig) {
    if (
      !deviceConfig ||
      !deviceConfig.ip_address ||
      !deviceConfig.username ||
      !deviceConfig.password
    ) {
      return {
        success: false,
        message: 'Invalid device configuration - missing required fields',
        error: 'Missing ip_address, username, or password',
      };
    }

    try {
      // SSRF defense-in-depth: block disallowed target IPs before opening socket
      assertTargetDeviceIp(deviceConfig.ip_address);

      console.log(`🔍 Testing SSH connection to ${deviceConfig.ip_address}`);

      const conn = new Client();

      return await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          conn.end();
          resolve({
            success: false,
            message: 'Connection timeout - device unreachable or wrong credentials',
            error: 'timeout',
          });
        }, 15000);

        conn.on('ready', () => {
          clearTimeout(timeout);
          console.log(`✅ SSH connection successful to ${deviceConfig.ip_address}`);

          conn.exec('show version | include Software', (err, stream) => {
            if (err) {
              conn.end();
              return resolve({
                success: false,
                message: 'Connected but command execution failed',
                error: err.message,
              });
            }

            let output = '';
            stream.on('data', (data) => {
              output += data.toString();
            });

            stream.on('close', () => {
              conn.end();
              const deviceType = output.includes('NX-OS')
                ? 'Cisco NX-OS'
                : output.includes('IOS')
                  ? 'Cisco IOS'
                  : 'Cisco';

              resolve({
                success: true,
                message: 'Connection and command execution successful',
                deviceType,
                requiresEnable: output.includes('>'),
                versionInfo: output.split('\n')[0] || 'Version info not available',
              });
            });

            stream.on('error', (streamErr) => {
              conn.end();
              resolve({
                success: false,
                message: 'Command execution error',
                error: streamErr.message,
              });
            });
          });
        });

        conn.on('keyboard-interactive', (name, instructions, instructionsLang, prompts, finish) => {
          finish(prompts.map(() => deviceConfig.password));
        });

        conn.on('error', (err) => {
          clearTimeout(timeout);
          console.error(`❌ SSH connection failed to ${deviceConfig.ip_address}:`, err.message);

          let troubleshootingMessage = `Connection failed: ${err.message}`;
          let suggestions = [];

          if (
            err.message.includes('no matching key exchange algorithm') ||
            err.message.includes('no matching client->server cipher') ||
            err.message.includes('no matching host key')
          ) {
            troubleshootingMessage = 'No compatible SSH algorithms negotiated';
            suggestions = [
              'Device may be using legacy SSH algorithms',
              ...(!deviceConfig.allow_legacy_ssh
                ? ['Enable "Allow Legacy SSH Algorithms" in Edit Device for legacy Cisco IOS hardware']
                : []),
              'Try: "ip ssh version 2" on the device',
            ];
          } else if (err.message.includes('Authentication failed')) {
            troubleshootingMessage = 'SSH authentication failed';
            suggestions = [
              'Check username and password',
              'Verify device allows SSH login',
              'Check if account is locked',
            ];
          }

          resolve({
            success: false,
            message: troubleshootingMessage,
            error: err.code || err.message,
            suggestions,
          });
        });

        conn.connect({
          host: deviceConfig.ip_address,
          port: deviceConfig.ssh_port || 22,
          username: deviceConfig.username,
          password: deviceConfig.password,
          readyTimeout: 15000,
          authTimeout: 10000,
          tryKeyboard: true,
          hostVerifier: () => true,
          algorithms: this.getSSHAlgorithms({
            allowLegacy: Boolean(deviceConfig.allow_legacy_ssh),
          }),
        });
      });
    } catch (error) {
      return {
        success: false,
        message: `Connection test failed: ${error.message}`,
        error: error.message,
      };
    }
  }

  _stripTerminalNoise(raw) {
    return String(raw || '')
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
      .replace(/[ \t]*--\s*More\s*--[ \t\u0008]*\r?/gi, '')
      .replace(/\u0008/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');
  }

  _validateRetrievedConfig(config, kind = 'running-config') {
    const trimmed = String(config || '').trim();
    if (!trimmed) {
      return { valid: false, reason: `Retrieved ${kind} is empty` };
    }

    if (/startup-config is not present/i.test(trimmed)) {
      return {
        valid: false,
        reason: 'Startup configuration is not present on device (save config with write memory first)',
      };
    }

    const lines = trimmed
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length <= 5 && CLI_ERROR_REGEX.test(trimmed)) {
      return { valid: false, reason: `Device returned CLI error: ${lines[0]}` };
    }

    if (lines.length <= 2 && lines.every((l) => ANY_PROMPT_REGEX.test(l))) {
      return {
        valid: false,
        reason: 'Captured only device CLI prompt instead of configuration output',
      };
    }

    const hasStructure =
      lines.length >= 3 ||
      /(?:^|\n)\s*(?:version\s+|hostname\s+|interface\s+|vlan\s+|ip\s+|line\s+|service\s+|boot|Building configuration|Current configuration|Using\s+\d+|end\b)/i.test(
        trimmed
      );

    if (trimmed.length >= 25 && hasStructure) {
      return { valid: true };
    }

    return {
      valid: false,
      reason: `Retrieved ${kind} appears truncated or invalid (${trimmed.length} bytes, ${lines.length} lines)`,
    };
  }

  _closePersistentSession(sessionKey) {
    const session = this.persistentSessions.get(sessionKey);
    if (!session) return;
    this.persistentSessions.delete(sessionKey);
    try {
      session.privilegedStream?.end?.();
    } catch {
      // ignore stream cleanup error
    }
    try {
      session.connection?.end?.();
    } catch {
      // ignore connection cleanup error
    }
  }

  _cleanRetrievedConfig(rawOutput, startMarkers = []) {
    const normalized = this._stripTerminalNoise(rawOutput);
    const lines = normalized.split('\n');
    let configStart = -1;
    let configEnd = lines.length;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (/^(?:terminal length 0|show running-config|show startup-config)$/i.test(line)) {
        continue;
      }
      if (
        startMarkers.some((m) => line.includes(m)) ||
        /^version\s+\d+/i.test(line) ||
        line.startsWith('!') ||
        line.startsWith('service ') ||
        line.startsWith('hostname ')
      ) {
        configStart = i;
        break;
      }
    }

    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (
        line &&
        !/^[\w.-]+(?:\(config[^)]*\))?[#>]\s*$/.test(line) &&
        !line.includes('terminal length') &&
        !line.includes('show running-config') &&
        !line.includes('show startup-config') &&
        !line.includes('Building configuration') &&
        (line === 'end' ||
          line.startsWith('!') ||
          line.includes('=') ||
          /^\s*\w+/.test(line) ||
          lines[i].startsWith(' '))
      ) {
        configEnd = i + 1;
        break;
      }
    }

    const sliced = configStart > -1 ? lines.slice(configStart, configEnd).join('\n') : normalized;

    return sliced
      .split('\n')
      .filter((line) => {
        const trimmed = line.trim();
        return !(
          /^[\w.-]+(?:\(config[^)]*\))?[#>]\s*$/.test(trimmed) ||
          trimmed === 'terminal length 0' ||
          trimmed === 'show running-config' ||
          trimmed === 'show startup-config' ||
          (trimmed.includes('Building configuration') && trimmed.length < 50)
        );
      })
      .join('\n')
      .trim();
  }

  async getRunningConfig(deviceConfig, retryCount = 0) {
    const maxRetries = 2;
    const deviceId = deviceConfig.id || deviceConfig._id;

    try {
      console.log(
        `📋 Getting running configuration from ${deviceConfig.ip_address} (attempt ${retryCount + 1}/${maxRetries + 1})`
      );

      const sessionKey = `${deviceId}_persistent`;
      const existingSession = this.persistentSessions.get(sessionKey);

      if (existingSession && this.isSessionValid(existingSession) && !existingSession.busy) {
        try {
          const result = await this.executeCommandOnPersistentSession(
            existingSession,
            'show running-config'
          );
          const config = this._cleanRetrievedConfig(result.output, [
            'Building configuration',
            'Current configuration',
          ]);
          const validation = this._validateRetrievedConfig(config, 'running-config');

          if (validation.valid) {
            return {
              success: true,
              config,
              size: Buffer.byteLength(config, 'utf8'),
              sessionReused: true,
            };
          }

          console.warn(
            `⚠️ Persistent session returned invalid/truncated running-config for ${deviceConfig.ip_address} (${validation.reason}); closing session and retrying on fresh SSH connection`
          );
          this._closePersistentSession(sessionKey);
        } catch (persistentErr) {
          console.warn(
            `⚠️ Persistent session failed to fetch running-config for ${deviceConfig.ip_address} (${persistentErr.message}); closing session and falling back to fresh SSH connection`
          );
          this._closePersistentSession(sessionKey);
        }
      }

      this.disconnect(deviceId);

      if (retryCount > 0) {
        await new Promise((resolve) => setTimeout(resolve, (2 + retryCount * 2) * 1000));
      }

      const result = await this.executeCommandWithEnable(deviceConfig, 'show running-config');
      if (!result.success) {
        throw new Error('Failed to retrieve running configuration');
      }

      const config = this._cleanRetrievedConfig(result.output, [
        'Building configuration',
        'Current configuration',
      ]);

      const validation = this._validateRetrievedConfig(config, 'running-config');
      if (!validation.valid) {
        throw new Error(validation.reason);
      }

      if (process.env.SSH_DEBUG === 'true') {
        console.log(
          `📋 Running config preview (${config.length} chars): ${redactCiscoSecrets(
            config.substring(0, 300)
          )}...`
        );
      }

      return {
        success: true,
        config,
        size: Buffer.byteLength(config, 'utf8'),
      };
    } catch (error) {
      console.error(
        `❌ Failed to get running config from ${deviceConfig.ip_address} (attempt ${retryCount + 1}):`,
        error.message
      );
      this.disconnect(deviceId);

      if (
        retryCount < maxRetries &&
        /timeout|Connection|ECONNRESET|ECONNABORTED|Failed to create shell|EPIPE|truncated|empty|prompt/i.test(
          error.message
        )
      ) {
        return this.getRunningConfig(deviceConfig, retryCount + 1);
      }

      throw new Error(`Failed to get running configuration: ${error.message}`);
    }
  }

  async getStartupConfig(deviceConfig, retryCount = 0) {
    const maxRetries = 2;
    const deviceId = deviceConfig.id || deviceConfig._id;

    try {
      console.log(
        `📋 Getting startup configuration from ${deviceConfig.ip_address} (attempt ${retryCount + 1}/${maxRetries + 1})`
      );

      this.disconnect(deviceId);

      if (retryCount > 0) {
        await new Promise((resolve) => setTimeout(resolve, (2 + retryCount * 2) * 1000));
      }

      const result = await this.executeCommandWithEnable(deviceConfig, 'show startup-config');
      if (!result.success) {
        throw new Error('Failed to retrieve startup configuration');
      }

      const config = this._cleanRetrievedConfig(result.output, [
        'Using ',
        'Current configuration',
      ]);

      const validation = this._validateRetrievedConfig(config, 'startup-config');
      if (!validation.valid) {
        throw new Error(validation.reason);
      }

      return {
        success: true,
        config,
        size: Buffer.byteLength(config, 'utf8'),
      };
    } catch (error) {
      console.error(
        `❌ Failed to get startup config from ${deviceConfig.ip_address} (attempt ${retryCount + 1}):`,
        error.message
      );
      this.disconnect(deviceId);

      if (
        retryCount < maxRetries &&
        !/not present/i.test(error.message) &&
        /timeout|Connection|ECONNRESET|ECONNABORTED|Failed to create shell|EPIPE|truncated|empty|prompt/i.test(
          error.message
        )
      ) {
        return this.getStartupConfig(deviceConfig, retryCount + 1);
      }

      throw new Error(`Failed to get startup configuration: ${error.message}`);
    }
  }

  async createFullBackup(deviceConfig, options = {}) {
    const deviceId = deviceConfig.id || deviceConfig._id || deviceConfig.ip_address;

    return this.withDeviceLock(deviceId, async () => {
      let runningResult = { success: false, error: 'Not requested' };
      let startupResult = { success: false, error: 'Not requested' };

      try {
        const { config_type = 'running-config' } = options;
        console.log(`💾 Creating ${config_type} backup for ${deviceConfig.ip_address}`);

        if (config_type === 'running-config' || config_type === 'both') {
          runningResult = await this.getRunningConfig(deviceConfig).catch((err) => ({
            success: false,
            error: err.message,
          }));
        }

        if (config_type === 'startup-config' || config_type === 'both') {
          startupResult = await this.getStartupConfig(deviceConfig).catch((err) => ({
            success: false,
            error: err.message,
          }));
        }

        const hasRequiredConfig =
          (config_type === 'running-config' && runningResult.success) ||
          (config_type === 'startup-config' && startupResult.success) ||
          (config_type === 'both' && (runningResult.success || startupResult.success));

        if (!hasRequiredConfig) {
          const errors = [];
          if ((config_type === 'running-config' || config_type === 'both') && !runningResult.success) {
            errors.push(`Running config: ${runningResult.error}`);
          }
          if ((config_type === 'startup-config' || config_type === 'both') && !startupResult.success) {
            errors.push(`Startup config: ${startupResult.error}`);
          }
          throw new Error(`Failed to get required configurations: ${errors.join(', ')}`);
        }

        return {
          success: true,
          runningConfig: runningResult.success ? runningResult.config : null,
          runningConfigSize: runningResult.success ? runningResult.size : 0,
          startupConfig: startupResult.success ? startupResult.config : null,
          startupConfigSize: startupResult.success ? startupResult.size : 0,
          configType: config_type,
          timestamp: new Date().toISOString(),
          deviceInfo: {
            name: deviceConfig.name,
            type: deviceConfig.type,
            ip_address: deviceConfig.ip_address,
            model: deviceConfig.model,
            ios_version: deviceConfig.ios_version,
          },
        };
      } catch (error) {
        console.error(`❌ Backup failed for ${deviceConfig.ip_address}:`, error.message);
        return {
          success: false,
          runningError: runningResult?.error || null,
          startupError: startupResult?.error || null,
          generalError: error.message,
          deviceInfo: {
            name: deviceConfig.name,
            type: deviceConfig.type,
            ip_address: deviceConfig.ip_address,
          },
        };
      }
    });
  }

  /**
   * Perform atomic rollback using IOS "configure replace <path> force"
   * or NX-OS "rollback running-config checkpoint <name>".
   */
  async rollbackViaConfigureReplace(deviceConfig, checkpointPath, options = {}) {
    if (!checkpointPath || typeof checkpointPath !== 'string') {
      throw new Error('Checkpoint or archive path is required for atomic rollback');
    }

    const deviceId = deviceConfig.id || deviceConfig._id || deviceConfig.ip_address;
    const isNexus = deviceConfig.type === 'nexus';
    const rollbackCmd = isNexus
      ? `rollback running-config checkpoint ${checkpointPath.trim()}`
      : `configure replace ${checkpointPath.trim()} force`;
    const saveCmd = isNexus ? 'copy running-config startup-config' : 'write memory';
    const method = isNexus ? 'nxos_checkpoint' : 'configure_replace';

    return this.withDeviceLock(deviceId, async () => {
      const { connection: injectedConnection = null } = options;
      const conn = injectedConnection || (await this.connect(deviceConfig));

      const stream = await new Promise((resolve, reject) => {
        conn.shell({ pty: true }, (err, s) => {
          if (err) reject(new Error(`Failed to create shell: ${err.message}`));
          else resolve(s);
        });
      });

      return await new Promise((resolve, reject) => {
        let fullOutput = '';
        let turnBuffer = '';
        let phase = 'wait_initial';
        let settled = false;
        let stepTimer = null;

        const clearAll = () => {
          clearTimeout(timeout);
          if (stepTimer) clearTimeout(stepTimer);
        };

        const finishReject = (err) => {
          if (settled) return;
          settled = true;
          clearAll();
          try {
            stream.end();
          } catch {
            // ignore
          }
          if (!injectedConnection) {
            this.disconnect(deviceId);
          }
          reject(err);
        };

        const finishResolve = () => {
          if (settled) return;
          settled = true;
          clearAll();
          try {
            stream.end();
          } catch {
            // ignore
          }
          if (!injectedConnection) {
            this.disconnect(deviceId);
          }
          resolve({
            success: true,
            method,
            command: rollbackCmd,
            output: fullOutput.trim(),
          });
        };

        const timeout = setTimeout(() => {
          finishReject(new Error('Atomic rollback timeout - device unresponsive'));
        }, Number(process.env.SSH_DEPLOY_TIMEOUT_MS) || 60000);
        timeout.unref?.();

        const scheduleWrite = (line) => {
          const delay = this.commandDelayMs;
          turnBuffer = '';
          if (delay <= 0) {
            stream.write(line + '\r\n');
          } else {
            stepTimer = setTimeout(() => {
              if (!settled) stream.write(line + '\r\n');
            }, delay);
            stepTimer.unref?.();
          }
        };

        stream.on('data', (data) => {
          if (settled) return;
          const chunk = data.toString();
          fullOutput += chunk;
          turnBuffer += chunk;

          if (
            phase === 'wait_replace' &&
            (CLI_ERROR_REGEX.test(turnBuffer) || /rollback\s+aborted/i.test(turnBuffer))
          ) {
            finishReject(new Error(`Atomic rollback failed: ${turnBuffer.trim()}`));
            return;
          }

          switch (phase) {
            case 'wait_initial':
              if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'wait_replace';
                scheduleWrite(rollbackCmd);
              } else if (USER_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'wait_enable';
                scheduleWrite('enable');
              }
              break;

            case 'wait_enable':
              if (ENABLE_DENIED_REGEX.test(turnBuffer)) {
                finishReject(new Error('Device rejected enable command during rollback'));
                return;
              }
              if (PASSWORD_PROMPT_REGEX.test(turnBuffer)) {
                const secret = deviceConfig.enable_password || deviceConfig.password;
                turnBuffer = '';
                stream.write(secret + '\r\n');
              } else if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'wait_replace';
                scheduleWrite(rollbackCmd);
              }
              break;

            case 'wait_replace':
              if (/\[confirm\]|\[yes\/no\]|\(y\/n\)/i.test(turnBuffer)) {
                turnBuffer = '';
                stream.write('y\r\n');
              } else if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'wait_save';
                scheduleWrite(saveCmd);
              }
              break;

            case 'wait_save':
              if (/\[confirm\]|Destination filename/i.test(turnBuffer)) {
                turnBuffer = '';
                stream.write('\r\n');
              } else if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
                phase = 'done';
                finishResolve();
              }
              break;
          }
        });

        stream.on('close', () => {
          if (settled) return;
          if (phase === 'done') finishResolve();
          else finishReject(new Error('SSH session closed before atomic rollback completed'));
        });

        stream.on('error', (error) => {
          finishReject(new Error(`SSH stream error during rollback: ${error.message}`));
        });

        stream.write('\r\n');
      });
    });
  }

  /**
   * Safely restore a stored backup by trying atomic checkpoint rollback if configured,
   * or sanitizing running-config metadata headers before pushing CLI commands.
   */
  async restoreBackupSafely(deviceConfig, backupConfig, options = {}) {
    if (options.checkpointPath) {
      return this.rollbackViaConfigureReplace(deviceConfig, options.checkpointPath, options);
    }

    const cleanedConfig = cleanBackupForRestore(backupConfig);
    if (!cleanedConfig) {
      throw new Error('Backup contains no valid CLI commands after sanitization');
    }

    const cleanedLineCount = cleanedConfig.split('\n').length;
    const result = await this.sendConfigCommands(deviceConfig, cleanedConfig, {
      tolerateErrors: options.tolerateErrors ?? true,
      useSession: options.useSession ?? true,
      connection: options.connection,
    });

    return {
      ...result,
      method: 'cleaned_backup_restore',
      cleanedLineCount,
    };
  }

  /**
   * Run a short sequence of privileged EXEC commands (e.g. checkpoint, configure confirm, configure revert now).
   */
  async _runPrivilegedExecCommands(deviceConfig, commandList, options = {}) {
    const deviceId = deviceConfig.id || deviceConfig._id || deviceConfig.ip_address;
    const cmds = (Array.isArray(commandList) ? commandList : [commandList]).filter(Boolean);
    if (cmds.length === 0) {
      return { success: true, output: '' };
    }

    return this.withDeviceLock(deviceId, async () => {
      const { connection: injectedConnection = null } = options;
      const conn = injectedConnection || (await this.connect(deviceConfig));

      const stream = await new Promise((resolve, reject) => {
        conn.shell({ pty: true }, (err, s) => {
          if (err) reject(new Error(`Failed to create shell: ${err.message}`));
          else resolve(s);
        });
      });

      return await new Promise((resolve, reject) => {
        let fullOutput = '';
        let turnBuffer = '';
        let phase = 'wait_initial';
        let idx = 0;
        let settled = false;
        let stepTimer = null;

        const clearAll = () => {
          clearTimeout(timeout);
          if (stepTimer) clearTimeout(stepTimer);
        };

        const finishResolve = () => {
          if (settled) return;
          settled = true;
          clearAll();
          try {
            stream.end();
          } catch {
            // ignore
          }
          if (!injectedConnection) this.disconnect(deviceId);
          resolve({ success: true, output: fullOutput.trim() });
        };

        const finishReject = (err) => {
          if (settled) return;
          settled = true;
          clearAll();
          try {
            stream.end();
          } catch {
            // ignore
          }
          if (!injectedConnection) this.disconnect(deviceId);
          reject(err);
        };

        const timeout = setTimeout(() => {
          finishReject(new Error('Privileged EXEC command timeout'));
        }, Number(process.env.SSH_DEPLOY_TIMEOUT_MS) || 30000);
        timeout.unref?.();

        const scheduleWrite = (line) => {
          const delay = this.commandDelayMs;
          turnBuffer = '';
          if (delay <= 0) {
            stream.write(line + '\r\n');
          } else {
            stepTimer = setTimeout(() => {
              if (!settled) stream.write(line + '\r\n');
            }, delay);
            stepTimer.unref?.();
          }
        };

        const sendNext = () => {
          if (idx < cmds.length) {
            const nextCmd = cmds[idx++];
            phase = 'running';
            scheduleWrite(nextCmd);
          } else {
            phase = 'done';
            finishResolve();
          }
        };

        stream.on('data', (data) => {
          if (settled) return;
          const chunk = data.toString();
          fullOutput += chunk;
          turnBuffer += chunk;

          if (phase === 'running' && CLI_ERROR_REGEX.test(turnBuffer)) {
            finishReject(new Error(`Privileged EXEC command failed: ${turnBuffer.trim()}`));
            return;
          }

          if (phase === 'wait_initial') {
            if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
              sendNext();
            } else if (USER_PROMPT_REGEX.test(turnBuffer)) {
              phase = 'wait_enable';
              scheduleWrite('enable');
            }
          } else if (phase === 'wait_enable') {
            if (ENABLE_DENIED_REGEX.test(turnBuffer)) {
              finishReject(new Error('Device rejected enable command'));
              return;
            }
            if (PASSWORD_PROMPT_REGEX.test(turnBuffer)) {
              const secret = deviceConfig.enable_password || deviceConfig.password;
              turnBuffer = '';
              stream.write(secret + '\r\n');
            } else if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
              sendNext();
            }
          } else if (phase === 'running') {
            if (/\[confirm\]|Destination filename/i.test(turnBuffer)) {
              turnBuffer = '';
              stream.write('\r\n');
            } else if (PRIV_PROMPT_REGEX.test(turnBuffer)) {
              sendNext();
            }
          }
        });

        stream.on('close', () => {
          if (settled) return;
          if (phase === 'done') finishResolve();
          else finishReject(new Error('SSH session closed before EXEC sequence completed'));
        });

        stream.on('error', (error) => {
          finishReject(new Error(`SSH stream error: ${error.message}`));
        });

        stream.write('\r\n');
      });
    });
  }

  /**
   * Create a native Cisco NX-OS checkpoint before pushing changes.
   */
  async createNxosCheckpoint(deviceConfig, checkpointName, options = {}) {
    const safeName = String(checkpointName || `netauto_pre_${Date.now()}`)
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .slice(0, 64);
    const res = await this._runPrivilegedExecCommands(
      deviceConfig,
      [`checkpoint ${safeName}`],
      options
    );
    return {
      success: true,
      checkpointName: safeName,
      output: res.output,
    };
  }

  /**
   * Confirm a pending IOS revert timer (`configure confirm`) and save running-config to NVRAM.
   */
  async confirmAndSaveConfig(deviceConfig, { confirmRevert = false, connection = null } = {}) {
    const saveCommand =
      deviceConfig.type === 'nexus' ? 'copy running-config startup-config' : 'write memory';
    const cmds = [];
    if (confirmRevert && deviceConfig.type !== 'nexus') {
      cmds.push('configure confirm');
    }
    cmds.push(saveCommand);

    const res = await this._runPrivilegedExecCommands(deviceConfig, cmds, { connection });
    return {
      success: true,
      confirmed: Boolean(confirmRevert && deviceConfig.type !== 'nexus'),
      saved: true,
      output: res.output,
    };
  }

  /**
   * Immediately cancel and revert a pending IOS `configure terminal revert timer` session.
   */
  async triggerImmediateRevert(deviceConfig, { connection = null } = {}) {
    const res = await this._runPrivilegedExecCommands(
      deviceConfig,
      ['configure revert now'],
      { connection }
    );
    return {
      success: true,
      method: 'configure_revert_now',
      output: res.output,
    };
  }

  shutdown() {
    console.log('🔌 SSH Service shutting down...');

    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
    if (this.healthCheckInterval) clearInterval(this.healthCheckInterval);

    for (const [, session] of this.persistentSessions) {
      try {
        session.connection?.end();
      } catch {
        // ignore
      }
    }
    this.persistentSessions.clear();

    for (const [, connInfo] of this.connections) {
      try {
        connInfo.connection?.end();
      } catch {
        // ignore
      }
    }
    this.connections.clear();
    this.sessionPool.clear();
    this.deviceLocks.clear();

    console.log('✅ SSH Service shutdown complete');
  }
}

export default new SSHService();
