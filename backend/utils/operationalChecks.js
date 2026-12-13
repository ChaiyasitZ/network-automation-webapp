/**
 * Lightweight Cisco IOS / IOS-XE / NX-OS Operational State Parsers & Pre/Post Comparator
 *
 * Captures and compares:
 *  - show ip interface brief  -> up/up interface count & management interface status
 *  - show ip ospf neighbor    -> FULL OSPF neighbor count
 *  - show ip bgp summary      -> Established BGP peer count
 */

const INTF_HEADER_REGEX = /^interface\s+/i;
const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const NON_ESTABLISHED_BGP_STATES = new Set([
  'idle',
  'active',
  'connect',
  'opensent',
  'openconfirm',
  'shut',
  'admin',
]);

/**
 * Parse `show ip interface brief` output from Cisco IOS / IOS-XE / NX-OS.
 * @param {string} output
 * @param {string|null} managementIp
 */
export function parseIpInterfaceBrief(output, managementIp = null) {
  const interfaces = [];
  if (!output || typeof output !== 'string') {
    return {
      total: 0,
      upCount: 0,
      downCount: 0,
      managementUp: null,
      interfaces: [],
    };
  }

  const lines = output.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (
      !line ||
      INTF_HEADER_REGEX.test(line) ||
      /^IP Interface Status/i.test(line) ||
      /^show\s+/i.test(line) ||
      /^[-=]+$/.test(line) ||
      /^%/.test(line)
    ) {
      continue;
    }

    // NX-OS format: "Ethernet1/1  10.1.1.1  protocol-up/link-up/admin-up"
    const nxosMatch = line.match(
      /^([A-Za-z][\w./:-]*)\s+(\S+)\s+(protocol-\w+\/link-\w+\/admin-\w+)/i
    );
    if (nxosMatch) {
      const [, name, ip, compositeStatus] = nxosMatch;
      const lower = compositeStatus.toLowerCase();
      const isUp =
        lower.includes('protocol-up') &&
        lower.includes('link-up') &&
        lower.includes('admin-up');
      const isManagement =
        (Boolean(managementIp) && ip === managementIp) || /^(?:mgmt|management)/i.test(name);

      interfaces.push({
        name,
        ip,
        status: isUp ? 'up' : 'down',
        protocol: lower.includes('protocol-up') ? 'up' : 'down',
        isUp,
        isManagement,
      });
      continue;
    }

    // IOS / IOS-XE format:
    // Interface  IP-Address  OK?  Method  Status (can be "administratively down")  Protocol
    const iosMatch = line.match(
      /^([A-Za-z][\w./:-]*)\s+(\S+)\s+(YES|NO)\s+\S+\s+(administratively\s+down|up|down|deleted)\s+(up|down)\s*$/i
    );
    if (iosMatch) {
      const [, name, ip, , status, protocol] = iosMatch;
      const normStatus = status.toLowerCase().replace(/\s+/g, ' ');
      const normProtocol = protocol.toLowerCase();
      const isUp = normStatus === 'up' && normProtocol === 'up';
      const isManagement =
        (Boolean(managementIp) && ip === managementIp) || /^(?:mgmt|management)/i.test(name);

      interfaces.push({
        name,
        ip,
        status: normStatus,
        protocol: normProtocol,
        isUp,
        isManagement,
      });
    }
  }

  const upCount = interfaces.filter((i) => i.isUp).length;
  const mgmtInterfaces = interfaces.filter((i) => i.isManagement);
  const managementUp =
    mgmtInterfaces.length > 0 ? mgmtInterfaces.some((i) => i.isUp) : null;

  return {
    total: interfaces.length,
    upCount,
    downCount: interfaces.length - upCount,
    managementUp,
    interfaces,
  };
}

/**
 * Parse `show ip ospf neighbor` output from Cisco IOS / IOS-XE / NX-OS.
 * @param {string} output
 */
export function parseOspfNeighbors(output) {
  const neighbors = [];
  if (!output || typeof output !== 'string') {
    return { total: 0, fullCount: 0, neighbors: [] };
  }

  const lines = output.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (
      !line ||
      /^Neighbor\s+ID/i.test(line) ||
      /^OSPF\s+/i.test(line) ||
      /^Total\s+number/i.test(line) ||
      /^%/.test(line)
    ) {
      continue;
    }

    // Standard IOS/NX-OS row:
    // 2.2.2.2   1   FULL/DR       00:00:34   10.0.0.2   GigabitEthernet0/1
    // 3.3.3.3   0   FULL/  -      00:00:38   10.0.1.2   Serial0/0/0
    const match = line.match(
      /^(\d{1,3}(?:\.\d{1,3}){3})\s+(\d+)\s+([A-Z0-9]+\s*\/\s*[\w-]+|[A-Z0-9]+)\s+(\S+)\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)/i
    );
    if (match) {
      const [, neighborId, pri, rawState, deadTime, address, intf] = match;
      const state = rawState.replace(/\s+/g, '');
      const isFull = /^FULL(?:\/|$)/i.test(state);
      neighbors.push({
        neighborId,
        priority: Number(pri),
        state,
        isFull,
        deadTime,
        address,
        interface: intf,
      });
    }
  }

  return {
    total: neighbors.length,
    fullCount: neighbors.filter((n) => n.isFull).length,
    neighbors,
  };
}

/**
 * Parse `show ip bgp summary` output from Cisco IOS / IOS-XE / NX-OS.
 * @param {string} output
 */
export function parseBgpSummary(output) {
  const peers = [];
  if (!output || typeof output !== 'string') {
    return { total: 0, establishedCount: 0, peers: [] };
  }

  const lines = output.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^Neighbor\s+/i.test(line) || /^BGP\s+/i.test(line) || /^%/.test(line)) {
      continue;
    }

    // Peer line starts with IPv4 neighbor address, followed by V, AS, MsgRcvd, MsgSent, TblVer, InQ, OutQ, Up/Down, State/PfxRcd
    const tokens = line.split(/\s+/);
    if (tokens.length >= 10 && IPV4_REGEX.test(tokens[0]) && /^\d+$/.test(tokens[1]) && /^\d+$/.test(tokens[2])) {
      const neighbor = tokens[0];
      const version = Number(tokens[1]);
      const asn = Number(tokens[2]);
      const upDown = tokens[8];
      const stateToken = tokens.slice(9).join(' ');
      const firstStateWord = tokens[9].toLowerCase().replace(/[()]/g, '');

      // In Cisco BGP summary, a numeric value in State/PfxRcd indicates Established with N prefixes
      const numericPfx = /^\d+$/.test(tokens[9]);
      const isEstablished =
        numericPfx ||
        (firstStateWord === 'established' && !NON_ESTABLISHED_BGP_STATES.has(firstStateWord));

      peers.push({
        neighbor,
        version,
        asn,
        upDown,
        state: isEstablished ? 'Established' : stateToken,
        prefixes: numericPfx ? Number(tokens[9]) : null,
        isEstablished,
      });
    }
  }

  return {
    total: peers.length,
    establishedCount: peers.filter((p) => p.isEstablished).length,
    peers,
  };
}

/**
 * Capture live operational snapshot over SSH (never throws; marks unreachable if commands fail).
 */
export async function captureOperationalSnapshot(sshService, device) {
  const result = {
    capturedAt: new Date().toISOString(),
    deviceId: device?.id || device?._id || null,
    managementIp: device?.ip_address || null,
    reachable: false,
    interfaces: parseIpInterfaceBrief('', device?.ip_address),
    ospf: parseOspfNeighbors(''),
    bgp: parseBgpSummary(''),
    errors: {},
  };

  try {
    const intfRes = await sshService.executeCommand(device, 'show ip interface brief');
    result.interfaces = parseIpInterfaceBrief(intfRes?.output || '', device?.ip_address);
    result.reachable = true;
  } catch (err) {
    result.errors.interfaces = err.message;
    return result;
  }

  try {
    const ospfRes = await sshService.executeCommand(device, 'show ip ospf neighbor');
    result.ospf = parseOspfNeighbors(ospfRes?.output || '');
  } catch (err) {
    result.errors.ospf = err.message;
  }

  try {
    const bgpRes = await sshService.executeCommand(device, 'show ip bgp summary');
    result.bgp = parseBgpSummary(bgpRes?.output || '');
  } catch (err) {
    result.errors.bgp = err.message;
  }

  return result;
}

/**
 * Compare Pre-Check vs Post-Check operational snapshots and detect regressions.
 */
export function compareOperationalSnapshots(before, after) {
  const regressions = [];
  const improvements = [];

  if (!after || after.reachable === false) {
    regressions.push({
      severity: 'critical',
      category: 'reachability',
      message: 'Device became unreachable during post-check verification',
      details: { error: after?.errors?.interfaces || 'No SSH response' },
    });
  }

  const beforeIntfs = before?.interfaces?.interfaces || [];
  const afterIntfs = after?.interfaces?.interfaces || [];
  const afterIntfMap = new Map(afterIntfs.map((i) => [i.name.toLowerCase(), i]));
  const beforeIntfMap = new Map(beforeIntfs.map((i) => [i.name.toLowerCase(), i]));

  if (before?.interfaces?.managementUp === true && after?.interfaces?.managementUp === false) {
    regressions.push({
      severity: 'critical',
      category: 'management',
      message: `Management interface (${before.managementIp || 'mgmt'}) went down after deployment`,
      details: { managementIp: before.managementIp || null },
    });
  }

  for (const prev of beforeIntfs) {
    if (!prev.isUp) continue;
    const curr = afterIntfMap.get(prev.name.toLowerCase());
    if (!curr || !curr.isUp) {
      regressions.push({
        severity: prev.isManagement ? 'critical' : 'high',
        category: prev.isManagement ? 'management' : 'interface',
        message: `Interface ${prev.name} dropped from up/up to ${curr ? `${curr.status}/${curr.protocol}` : 'missing'}`,
        details: {
          interface: prev.name,
          before: `${prev.status}/${prev.protocol}`,
          after: curr ? `${curr.status}/${curr.protocol}` : 'missing',
        },
      });
    }
  }

  for (const curr of afterIntfs) {
    if (!curr.isUp) continue;
    const prev = beforeIntfMap.get(curr.name.toLowerCase());
    if (!prev || !prev.isUp) {
      improvements.push({
        category: 'interface',
        message: `Interface ${curr.name} came up (up/up)`,
      });
    }
  }

  // OSPF FULL neighbor comparison
  const beforeOspf = before?.ospf?.neighbors || [];
  const afterOspf = after?.ospf?.neighbors || [];
  const afterOspfMap = new Map(afterOspf.map((n) => [n.neighborId, n]));
  const beforeOspfMap = new Map(beforeOspf.map((n) => [n.neighborId, n]));

  for (const prev of beforeOspf) {
    if (!prev.isFull) continue;
    const curr = afterOspfMap.get(prev.neighborId);
    if (!curr || !curr.isFull) {
      regressions.push({
        severity: 'high',
        category: 'ospf',
        message: `OSPF neighbor ${prev.neighborId} (${prev.interface}) lost FULL adjacency (now ${curr ? curr.state : 'missing'})`,
        details: {
          neighborId: prev.neighborId,
          interface: prev.interface,
          beforeState: prev.state,
          afterState: curr ? curr.state : 'missing',
        },
      });
    }
  }

  for (const curr of afterOspf) {
    if (!curr.isFull) continue;
    const prev = beforeOspfMap.get(curr.neighborId);
    if (!prev || !prev.isFull) {
      improvements.push({
        category: 'ospf',
        message: `OSPF neighbor ${curr.neighborId} reached FULL state`,
      });
    }
  }

  // BGP Established peer comparison
  const beforeBgp = before?.bgp?.peers || [];
  const afterBgp = after?.bgp?.peers || [];
  const afterBgpMap = new Map(afterBgp.map((p) => [p.neighbor, p]));
  const beforeBgpMap = new Map(beforeBgp.map((p) => [p.neighbor, p]));

  for (const prev of beforeBgp) {
    if (!prev.isEstablished) continue;
    const curr = afterBgpMap.get(prev.neighbor);
    if (!curr || !curr.isEstablished) {
      regressions.push({
        severity: 'high',
        category: 'bgp',
        message: `BGP peer ${prev.neighbor} (AS ${prev.asn}) dropped from Established to ${curr ? curr.state : 'missing'}`,
        details: {
          neighbor: prev.neighbor,
          asn: prev.asn,
          afterState: curr ? curr.state : 'missing',
        },
      });
    }
  }

  for (const curr of afterBgp) {
    if (!curr.isEstablished) continue;
    const prev = beforeBgpMap.get(curr.neighbor);
    if (!prev || !prev.isEstablished) {
      improvements.push({
        category: 'bgp',
        message: `BGP peer ${curr.neighbor} (AS ${curr.asn}) became Established`,
      });
    }
  }

  return {
    passed: regressions.length === 0,
    checkedAt: new Date().toISOString(),
    regressionCount: regressions.length,
    improvementCount: improvements.length,
    regressions,
    improvements,
    metrics: {
      interfacesUpBefore: before?.interfaces?.upCount ?? 0,
      interfacesUpAfter: after?.interfaces?.upCount ?? 0,
      managementUpBefore: before?.interfaces?.managementUp ?? null,
      managementUpAfter: after?.interfaces?.managementUp ?? null,
      ospfFullBefore: before?.ospf?.fullCount ?? 0,
      ospfFullAfter: after?.ospf?.fullCount ?? 0,
      bgpEstablishedBefore: before?.bgp?.establishedCount ?? 0,
      bgpEstablishedAfter: after?.bgp?.establishedCount ?? 0,
    },
  };
}

export default {
  parseIpInterfaceBrief,
  parseOspfNeighbors,
  parseBgpSummary,
  captureOperationalSnapshot,
  compareOperationalSnapshots,
};
