import https from 'https';
import { BaseDeviceDriver } from './BaseDeviceDriver.js';
import { assertTargetDeviceIp } from '../../utils/networkGuard.js';

const YANG_JSON_MEDIA_TYPE = 'application/yang-data+json';

function buildBasicAuthHeader(username, password) {
  const token = Buffer.from(`${username || ''}:${password || ''}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

/**
 * Default RFC 8040 HTTPS requester using Node's native `https` module.
 * Enforces SSRF IP guard prior to opening any outbound TCP socket.
 */
function defaultHttpsRequest({
  ip,
  port = 443,
  method = 'GET',
  path,
  headers = {},
  body = null,
  timeoutMs = 15000,
  rejectUnauthorized = process.env.RESTCONF_INSECURE_TLS !== 'true',
}) {
  assertTargetDeviceIp(ip);

  return new Promise((resolve, reject) => {
    const payload =
      body === null || body === undefined
        ? null
        : typeof body === 'string'
          ? body
          : JSON.stringify(body);

    const reqHeaders = {
      Accept: YANG_JSON_MEDIA_TYPE,
      ...headers,
    };

    if (payload !== null) {
      reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || YANG_JSON_MEDIA_TYPE;
      reqHeaders['Content-Length'] = Buffer.byteLength(payload, 'utf8');
    }

    const req = https.request(
      {
        hostname: ip,
        port,
        path,
        method,
        headers: reqHeaders,
        rejectUnauthorized,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (rawText.trim()) {
            try {
              json = JSON.parse(rawText);
            } catch {
              json = null;
            }
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            text: rawText,
            data: json,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`RESTCONF request timeout after ${timeoutMs}ms (${method} ${path})`));
    });

    req.on('error', (err) => {
      reject(new Error(`RESTCONF network error: ${err.message}`));
    });

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

/**
 * Convert simple Cisco IOS-XE CLI lines into a native YANG patch payload when
 * callers pass basic CLI instead of raw YANG JSON.
 */
export function tryTranslateCliToIosXeYang(cliText) {
  const lines = String(cliText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('!'));

  if (lines.length === 0) return null;

  const nativePatch = {};
  let currentIntf = null;
  const interfaces = [];

  for (const line of lines) {
    if (/^(?:configure\s+terminal|end|exit)$/i.test(line)) {
      currentIntf = null;
      continue;
    }

    const hostMatch = line.match(/^hostname\s+(\S+)$/i);
    if (hostMatch) {
      nativePatch.hostname = hostMatch[1];
      currentIntf = null;
      continue;
    }

    const intfMatch = line.match(
      /^interface\s+(GigabitEthernet|TenGigabitEthernet|FastEthernet|Loopback|Vlan)\s*([0-9/.]+)$/i
    );
    if (intfMatch) {
      currentIntf = {
        type: intfMatch[1],
        name: intfMatch[2],
      };
      interfaces.push(currentIntf);
      continue;
    }

    if (currentIntf) {
      const descMatch = line.match(/^description\s+(.+)$/i);
      if (descMatch) {
        currentIntf.description = descMatch[1].trim();
        continue;
      }
      const ipMatch = line.match(/^ip\s+address\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)$/i);
      if (ipMatch) {
        currentIntf.ip = {
          address: {
            primary: { address: ipMatch[1], mask: ipMatch[2] },
          },
        };
        continue;
      }
      if (/^no\s+shutdown$/i.test(line)) {
        currentIntf.shutdown = undefined;
        continue;
      }
      if (/^shutdown$/i.test(line)) {
        currentIntf.shutdown = [null];
        continue;
      }
    }

    // Encountered unsupported raw CLI syntax for automatic YANG translation
    return null;
  }

  if (interfaces.length > 0) {
    nativePatch.interface = {};
    for (const intf of interfaces) {
      const { type, ...rest } = intf;
      if (!nativePatch.interface[type]) nativePatch.interface[type] = [];
      nativePatch.interface[type].push(rest);
    }
  }

  if (Object.keys(nativePatch).length === 0) return null;
  return { 'Cisco-IOS-XE-native:native': nativePatch };
}

function parseRestconfInterfaces(data, managementIp = null) {
  const list =
    data?.['ietf-interfaces:interfaces-state']?.interface ||
    data?.['Cisco-IOS-XE-interfaces-oper:interfaces']?.interface ||
    [];

  const interfaces = (Array.isArray(list) ? list : []).map((entry) => {
    const name = entry.name || 'unknown';
    const oper = String(entry['oper-status'] || '').toLowerCase();
    const admin = String(entry['admin-status'] || '').toLowerCase();
    const ip = entry.ipv4 || entry['ipv4-address'] || 'unassigned';
    const isUp =
      (oper === 'up' || oper === 'if-oper-state-ready') &&
      (!admin || admin === 'up' || admin === 'if-state-up');
    const isManagement =
      (Boolean(managementIp) && ip === managementIp) || /^(?:mgmt|management)/i.test(name);

    return {
      name,
      ip,
      status: isUp ? 'up' : admin || 'down',
      protocol: isUp ? 'up' : oper || 'down',
      isUp,
      isManagement,
    };
  });

  const upCount = interfaces.filter((i) => i.isUp).length;
  const mgmt = interfaces.filter((i) => i.isManagement);
  return {
    total: interfaces.length,
    upCount,
    downCount: interfaces.length - upCount,
    managementUp: mgmt.length > 0 ? mgmt.some((i) => i.isUp) : null,
    interfaces,
  };
}

function parseRestconfOspf(data) {
  const rawNeighbors = [];
  const instances = data?.['Cisco-IOS-XE-ospf-oper:ospf-oper-data']?.['ospf-state']?.['ospf-instance'] || [];
  for (const inst of Array.isArray(instances) ? instances : []) {
    for (const area of inst['ospf-area'] || []) {
      for (const intf of area['ospf-interface'] || []) {
        for (const nbr of intf['ospf-neighbor'] || []) {
          const state = String(nbr.state || '');
          rawNeighbors.push({
            neighborId: nbr['neighbor-id'] || nbr.address || 'unknown',
            priority: Number(nbr.priority || 0),
            state,
            isFull: /full/i.test(state),
            deadTime: String(nbr['dead-time'] || ''),
            address: nbr.address || '',
            interface: intf.name || '',
          });
        }
      }
    }
  }

  return {
    total: rawNeighbors.length,
    fullCount: rawNeighbors.filter((n) => n.isFull).length,
    neighbors: rawNeighbors,
  };
}

function parseRestconfBgp(data) {
  const neighbors =
    data?.['Cisco-IOS-XE-bgp-oper:bgp-state-data']?.neighbors?.neighbor || [];

  const peers = (Array.isArray(neighbors) ? neighbors : []).map((nbr) => {
    const state = String(nbr.connection?.state || nbr['session-state'] || 'Idle');
    const isEstablished = /established/i.test(state);
    return {
      neighbor: nbr['neighbor-id'] || 'unknown',
      version: 4,
      asn: Number(nbr.as || nbr['remote-as'] || 0),
      upDown: String(nbr['up-time'] || ''),
      state: isEstablished ? 'Established' : state,
      prefixes: isEstablished ? Number(nbr['prefix-activity']?.received?.['current-prefixes'] ?? 0) : null,
      isEstablished,
    };
  });

  return {
    total: peers.length,
    establishedCount: peers.filter((p) => p.isEstablished).length,
    peers,
  };
}

/**
 * CiscoRestconfDriver — RFC 8040 RESTCONF over HTTPS (`application/yang-data+json`)
 * for Cisco IOS-XE and Cisco NX-OS devices with RESTCONF enabled.
 */
export class CiscoRestconfDriver extends BaseDeviceDriver {
  constructor({ httpRequest = defaultHttpsRequest, timeoutMs = 15000 } = {}) {
    super({ protocol: 'restconf', vendor: 'cisco' });
    this.httpRequest = httpRequest;
    this.timeoutMs = timeoutMs;
  }

  _getNativeRootPath(device) {
    return device?.type === 'nexus'
      ? '/restconf/data/Cisco-NX-OS-device:System'
      : '/restconf/data/Cisco-IOS-XE-native:native';
  }

  async _request(device, { method = 'GET', path, body = null }) {
    assertTargetDeviceIp(device.ip_address);
    const port = Number(device.api_port || 443);
    const headers = {
      Authorization: buildBasicAuthHeader(device.username, device.password),
      Accept: YANG_JSON_MEDIA_TYPE,
    };

    return this.httpRequest({
      ip: device.ip_address,
      port,
      method,
      path,
      headers,
      body,
      timeoutMs: this.timeoutMs,
    });
  }

  async testConnection(device) {
    const start = Date.now();
    const probePath =
      device?.type === 'nexus'
        ? '/restconf/data/Cisco-NX-OS-device:System/name'
        : '/restconf/data/Cisco-IOS-XE-native:native/hostname';

    try {
      const res = await this._request(device, { method: 'GET', path: probePath });
      const latency = Date.now() - start;

      if (res.status >= 200 && res.status < 300) {
        const hostname =
          res.data?.['Cisco-IOS-XE-native:hostname'] ||
          res.data?.['Cisco-NX-OS-device:name'] ||
          device.name;
        return {
          success: true,
          protocol: 'restconf',
          hostname,
          latency,
          message: `RESTCONF connection successful (${hostname})`,
        };
      }

      if (res.status === 401 || res.status === 403) {
        return {
          success: false,
          protocol: 'restconf',
          latency,
          message: `RESTCONF authentication failed (HTTP ${res.status})`,
        };
      }

      return {
        success: false,
        protocol: 'restconf',
        latency,
        message: `RESTCONF probe returned HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        success: false,
        protocol: 'restconf',
        latency: Date.now() - start,
        message: err.message,
      };
    }
  }

  async getRunningConfig(device) {
    const rootPath = this._getNativeRootPath(device);
    const res = await this._request(device, { method: 'GET', path: rootPath });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`RESTCONF GET ${rootPath} failed with HTTP ${res.status}: ${res.text}`);
    }

    const formatted = res.data ? JSON.stringify(res.data, null, 2) : res.text;
    return {
      success: true,
      config: formatted,
      data: res.data,
      format: 'yang-json',
    };
  }

  async getStartupConfig(_device) {
    return {
      success: false,
      unsupported: true,
      message: 'RESTCONF exposes the running YANG datastore; startup-config requires SSH',
    };
  }

  async createFullBackup(device) {
    const running = await this.getRunningConfig(device);
    return {
      success: true,
      runningConfig: running.config,
      runningConfigSize: Buffer.byteLength(running.config || '', 'utf8'),
      startupConfig: null,
      startupConfigSize: 0,
      format: 'yang-json',
    };
  }

  async applyConfig(device, configPayload, options = {}) {
    const rootPath = this._getNativeRootPath(device);
    let method = options.method || 'PATCH';
    let targetPath = options.path || rootPath;
    let bodyObj = null;

    if (configPayload && typeof configPayload === 'object') {
      if (configPayload.path && configPayload.body !== undefined) {
        targetPath = configPayload.path;
        method = configPayload.method || 'PATCH';
        bodyObj = configPayload.body;
      } else {
        bodyObj = configPayload;
      }
    } else if (typeof configPayload === 'string') {
      const trimmed = configPayload.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed.path && parsed.body !== undefined) {
            targetPath = parsed.path;
            method = parsed.method || 'PATCH';
            bodyObj = parsed.body;
          } else {
            bodyObj = parsed;
          }
        } catch (parseErr) {
          const err = new Error(`Invalid RESTCONF YANG JSON payload: ${parseErr.message}`);
          err.code = 'RESTCONF_PAYLOAD_INVALID';
          err.status = 400;
          throw err;
        }
      } else {
        bodyObj = tryTranslateCliToIosXeYang(trimmed);
        if (!bodyObj) {
          const err = new Error(
            'RESTCONF requires a valid YANG JSON payload (or supported basic IOS-XE CLI). Switch device protocol to SSH for arbitrary CLI.'
          );
          err.code = 'RESTCONF_PAYLOAD_INVALID';
          err.status = 400;
          throw err;
        }
      }
    }

    const res = await this._request(device, { method, path: targetPath, body: bodyObj });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `RESTCONF ${method} ${targetPath} failed with HTTP ${res.status}: ${res.text || 'unknown error'}`
      );
    }

    let savedToNvram = false;
    if (!options.deferSave) {
      savedToNvram = (await this.confirmAndSave(device)).saved;
    }

    return {
      success: true,
      protocol: 'restconf',
      status: res.status,
      output: res.text || `RESTCONF ${method} ${targetPath} -> HTTP ${res.status}`,
      revertTimerActive: false,
      pendingConfirm: false,
      savedToNvram,
      sessionReused: false,
    };
  }

  async confirmAndSave(device) {
    if (device?.type === 'nexus') {
      return { success: true, confirmed: false, saved: true };
    }
    try {
      const saveRes = await this._request(device, {
        method: 'POST',
        path: '/restconf/operations/cisco-ia:save-config',
        body: {},
      });
      return {
        success: saveRes.status >= 200 && saveRes.status < 300,
        confirmed: false,
        saved: saveRes.status >= 200 && saveRes.status < 300,
        output: saveRes.text || '',
      };
    } catch {
      return { success: true, confirmed: false, saved: false };
    }
  }

  async rollback(device, { runningConfig } = {}) {
    if (!runningConfig) {
      throw new Error('Saved YANG running-config snapshot is required for RESTCONF rollback');
    }

    let parsed;
    try {
      parsed = typeof runningConfig === 'string' ? JSON.parse(runningConfig) : runningConfig;
    } catch (err) {
      throw new Error(`Cannot perform RESTCONF rollback: snapshot is not valid YANG JSON (${err.message})`);
    }

    const rootPath = this._getNativeRootPath(device);
    const res = await this._request(device, { method: 'PUT', path: rootPath, body: parsed });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`RESTCONF rollback PUT ${rootPath} failed with HTTP ${res.status}: ${res.text}`);
    }

    await this.confirmAndSave(device);

    return {
      success: true,
      method: 'restconf_yang_replace',
      output: res.text || `RESTCONF PUT ${rootPath} -> HTTP ${res.status}`,
    };
  }

  async captureOperationalState(device) {
    const result = {
      capturedAt: new Date().toISOString(),
      deviceId: device?.id || device?._id || null,
      managementIp: device?.ip_address || null,
      reachable: false,
      interfaces: parseRestconfInterfaces(null, device?.ip_address),
      ospf: parseRestconfOspf(null),
      bgp: parseRestconfBgp(null),
      errors: {},
    };

    try {
      const intfRes = await this._request(device, {
        method: 'GET',
        path: '/restconf/data/ietf-interfaces:interfaces-state',
      });
      if (intfRes.status >= 200 && intfRes.status < 300) {
        result.interfaces = parseRestconfInterfaces(intfRes.data, device?.ip_address);
        result.reachable = true;
      } else {
        result.errors.interfaces = `HTTP ${intfRes.status}`;
        return result;
      }
    } catch (err) {
      result.errors.interfaces = err.message;
      return result;
    }

    try {
      const ospfRes = await this._request(device, {
        method: 'GET',
        path: '/restconf/data/Cisco-IOS-XE-ospf-oper:ospf-oper-data',
      });
      if (ospfRes.status >= 200 && ospfRes.status < 300) {
        result.ospf = parseRestconfOspf(ospfRes.data);
      }
    } catch (err) {
      result.errors.ospf = err.message;
    }

    try {
      const bgpRes = await this._request(device, {
        method: 'GET',
        path: '/restconf/data/Cisco-IOS-XE-bgp-oper:bgp-state-data',
      });
      if (bgpRes.status >= 200 && bgpRes.status < 300) {
        result.bgp = parseRestconfBgp(bgpRes.data);
      }
    } catch (err) {
      result.errors.bgp = err.message;
    }

    return result;
  }

  async executeReadCommand(device, restconfPath) {
    const path = String(restconfPath || '').startsWith('/restconf/')
      ? restconfPath
      : this._getNativeRootPath(device);
    const res = await this._request(device, { method: 'GET', path });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`RESTCONF GET ${path} failed with HTTP ${res.status}`);
    }
    return {
      success: true,
      output: res.data ? JSON.stringify(res.data, null, 2) : res.text,
      data: res.data,
    };
  }
}

export default CiscoRestconfDriver;
