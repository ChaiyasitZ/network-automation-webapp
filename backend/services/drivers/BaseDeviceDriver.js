/**
 * BaseDeviceDriver — Abstract Transport / Protocol Contract (Milestone 5)
 *
 * All protocol drivers (SSH, RESTCONF, NETCONF) and future vendor drivers implement
 * this unified interface so DeploymentService, BackupService, RollbackService, and
 * BullMQ workers remain completely transport-agnostic.
 */
export class BaseDeviceDriver {
  constructor({ protocol = 'ssh', vendor = 'cisco' } = {}) {
    this.protocol = protocol;
    this.vendor = vendor;
  }

  _notImplemented(method) {
    const err = new Error(
      `Driver "${this.constructor.name}" (${this.vendor}/${this.protocol}) does not implement ${method}()`
    );
    err.code = 'DRIVER_METHOD_NOT_IMPLEMENTED';
    err.status = 501;
    throw err;
  }

  async testConnection(_device) {
    return this._notImplemented('testConnection');
  }

  async getRunningConfig(_device) {
    return this._notImplemented('getRunningConfig');
  }

  async getStartupConfig(_device) {
    return this._notImplemented('getStartupConfig');
  }

  async createFullBackup(_device, _options = {}) {
    return this._notImplemented('createFullBackup');
  }

  async applyConfig(_device, _configPayload, _options = {}) {
    return this._notImplemented('applyConfig');
  }

  async createCheckpoint(_device, _checkpointName, _options = {}) {
    return { success: false, unsupported: true };
  }

  async confirmAndSave(_device, _options = {}) {
    return { success: true, confirmed: false, saved: true };
  }

  async triggerImmediateRevert(_device, _options = {}) {
    return this._notImplemented('triggerImmediateRevert');
  }

  async rollback(_device, _rollbackSpec, _options = {}) {
    return this._notImplemented('rollback');
  }

  async captureOperationalState(_device) {
    return this._notImplemented('captureOperationalState');
  }

  async executeReadCommand(_device, _command) {
    return this._notImplemented('executeReadCommand');
  }
}

export default BaseDeviceDriver;
