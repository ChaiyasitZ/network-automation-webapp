import { BaseDeviceDriver } from './BaseDeviceDriver.js';
import defaultSshService from '../sshService.js';
import { captureOperationalSnapshot } from '../../utils/operationalChecks.js';

/**
 * CiscoSshDriver — Cisco IOS / IOS-XE / NX-OS CLI transport driver backed by SSHService.
 */
export class CiscoSshDriver extends BaseDeviceDriver {
  constructor({ sshService = defaultSshService } = {}) {
    super({ protocol: 'ssh', vendor: 'cisco' });
    this.sshService = sshService;
  }

  async testConnection(device) {
    return this.sshService.testConnection(device);
  }

  async getRunningConfig(device) {
    return this.sshService.getRunningConfig(device);
  }

  async getStartupConfig(device) {
    return this.sshService.getStartupConfig(device);
  }

  async createFullBackup(device, options = {}) {
    return this.sshService.createFullBackup(device, options);
  }

  async applyConfig(device, configPayload, options = {}) {
    const configText =
      typeof configPayload === 'string' ? configPayload : String(configPayload ?? '');

    const hasOptions =
      options &&
      (Boolean(options.revertTimerMinutes) ||
        Boolean(options.deferConfirm) ||
        Boolean(options.deferSave) ||
        options.tolerateErrors !== undefined ||
        options.connection !== undefined);

    if (hasOptions) {
      return this.sshService.sendConfigCommands(device, configText, options);
    }

    // Preserve exact 2-arg call signature when no optional flags are active
    return this.sshService.sendConfigCommands(device, configText);
  }

  async createCheckpoint(device, checkpointName, options = {}) {
    if (device?.type !== 'nexus') {
      return { success: false, unsupported: true };
    }
    return this.sshService.createNxosCheckpoint(device, checkpointName, options);
  }

  async confirmAndSave(device, options = {}) {
    return this.sshService.confirmAndSaveConfig(device, options);
  }

  async triggerImmediateRevert(device, options = {}) {
    return this.sshService.triggerImmediateRevert(device, options);
  }

  async rollback(device, rollbackSpec = {}, options = {}) {
    const { method, checkpointPath, runningConfig } = rollbackSpec;

    if (method === 'configure_revert_now') {
      return this.sshService.triggerImmediateRevert(device, options);
    }

    if (method === 'nxos_checkpoint' || method === 'configure_replace') {
      if (!checkpointPath) {
        throw new Error('checkpointPath is required for atomic checkpoint/configure replace rollback');
      }
      if (options && Object.keys(options).length > 0) {
        return this.sshService.rollbackViaConfigureReplace(device, checkpointPath, options);
      }
      return this.sshService.rollbackViaConfigureReplace(device, checkpointPath);
    }

    if (!runningConfig) {
      throw new Error('runningConfig snapshot is required for backup restore rollback');
    }

    const restoreOptions = { tolerateErrors: options.tolerateErrors ?? true };
    if (checkpointPath) {
      restoreOptions.checkpointPath = checkpointPath;
    }
    return this.sshService.restoreBackupSafely(device, runningConfig, restoreOptions);
  }

  async captureOperationalState(device) {
    return captureOperationalSnapshot(this.sshService, device);
  }

  async executeReadCommand(device, command) {
    return this.sshService.executeCommand(device, command);
  }
}

export default CiscoSshDriver;
