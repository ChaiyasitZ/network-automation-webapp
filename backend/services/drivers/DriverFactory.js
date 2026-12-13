import { CiscoSshDriver } from './CiscoSshDriver.js';
import { CiscoRestconfDriver } from './CiscoRestconfDriver.js';

const driverRegistry = new Map();

function registryKey(protocol, vendor) {
  return `${String(vendor || 'cisco').toLowerCase()}:${String(protocol || 'ssh').toLowerCase()}`;
}

export function registerDriver(protocol, vendor, factoryFn) {
  driverRegistry.set(registryKey(protocol, vendor), factoryFn);
}

// Register built-in Cisco drivers
registerDriver('ssh', 'cisco', (deps = {}) => new CiscoSshDriver(deps));
registerDriver('restconf', 'cisco', (deps = {}) => new CiscoRestconfDriver(deps));

export function resolveDeviceProtocol(device) {
  const raw = String(device?.protocol || 'ssh').trim().toLowerCase();
  if (raw === 'restconf' || raw === 'netconf' || raw === 'ssh') {
    return raw;
  }
  return 'ssh';
}

export function listSupportedProtocols() {
  return [
    {
      protocol: 'ssh',
      vendors: ['cisco'],
      status: 'active',
      description: 'Cisco IOS / IOS-XE / NX-OS CLI over SSH',
    },
    {
      protocol: 'restconf',
      vendors: ['cisco'],
      status: 'active',
      description: 'RFC 8040 RESTCONF over HTTPS (application/yang-data+json)',
    },
    {
      protocol: 'netconf',
      vendors: ['cisco'],
      status: 'planned',
      description: 'NETCONF over SSH port 830 (schema reserved)',
    },
  ];
}

/**
 * Resolve and instantiate the appropriate transport driver for a device based on
 * `device.protocol` ('ssh' | 'restconf' | 'netconf') and `device.vendor` (default 'cisco').
 */
export function getDriverForDevice(device, deps = {}) {
  const protocol = resolveDeviceProtocol(device);
  const vendor = String(device?.vendor || 'cisco').trim().toLowerCase();

  const exactFactory = driverRegistry.get(registryKey(protocol, vendor));
  if (exactFactory) {
    return exactFactory(deps);
  }

  // Fallback to default vendor driver for the requested protocol if custom vendor matches
  const fallbackFactory = driverRegistry.get(registryKey(protocol, 'cisco'));
  if (fallbackFactory && vendor === 'cisco') {
    return fallbackFactory(deps);
  }

  if (protocol === 'netconf') {
    const err = new Error(
      `NETCONF driver is not yet enabled for vendor "${vendor}". Use "ssh" or "restconf" protocol.`
    );
    err.code = 'DRIVER_NOT_IMPLEMENTED';
    err.status = 501;
    throw err;
  }

  const err = new Error(`No device driver registered for vendor="${vendor}" protocol="${protocol}"`);
  err.code = 'UNSUPPORTED_DRIVER';
  err.status = 400;
  throw err;
}

export default {
  registerDriver,
  resolveDeviceProtocol,
  listSupportedProtocols,
  getDriverForDevice,
};
