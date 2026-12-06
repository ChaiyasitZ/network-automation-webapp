import net from 'net';
import { config } from '../config/config.js';

const IPV4_MAX_BITS = 32n;
const IPV6_MAX_BITS = 128n;

const BLOCKED_IPV4_RANGES = [
  { cidr: '0.0.0.0/8', code: 'IP_UNSPECIFIED', label: 'unspecified network (0.0.0.0/8)' },
  { cidr: '127.0.0.0/8', code: 'IP_LOOPBACK', label: 'loopback range (127.0.0.0/8)' },
  {
    cidr: '169.254.0.0/16',
    code: 'IP_LINK_LOCAL_METADATA',
    label: 'link-local / cloud metadata range (169.254.0.0/16)',
  },
  { cidr: '224.0.0.0/4', code: 'IP_MULTICAST', label: 'multicast range (224.0.0.0/4)' },
  { cidr: '240.0.0.0/4', code: 'IP_RESERVED', label: 'reserved / broadcast range (240.0.0.0/4)' },
];

const BLOCKED_IPV6_RANGES = [
  { cidr: '::/128', code: 'IP_UNSPECIFIED', label: 'IPv6 unspecified address (::/128)' },
  { cidr: '::1/128', code: 'IP_LOOPBACK', label: 'IPv6 loopback address (::1/128)' },
  { cidr: 'fe80::/10', code: 'IP_LINK_LOCAL_METADATA', label: 'IPv6 link-local range (fe80::/10)' },
  { cidr: 'ff00::/8', code: 'IP_MULTICAST', label: 'IPv6 multicast range (ff00::/8)' },
];

/**
 * Parse a dotted-quad IPv4 string into a 32-bit BigInt.
 * Returns null if invalid.
 */
export function parseIpv4(ip) {
  if (typeof ip !== 'string' || net.isIPv4(ip) !== true) return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    value = (value << 8n) | BigInt(num);
  }
  return value;
}

/**
 * Parse an IPv6 string (including :: compression and embedded IPv4 tail) into a 128-bit BigInt.
 * Returns null if invalid.
 */
export function parseIpv6(ip) {
  if (typeof ip !== 'string' || net.isIPv6(ip) !== true) return null;

  let normalized = ip.toLowerCase();

  // Handle embedded IPv4 suffix (e.g., ::ffff:127.0.0.1)
  const lastColon = normalized.lastIndexOf(':');
  if (normalized.includes('.')) {
    const ipv4Tail = normalized.slice(lastColon + 1);
    const ipv4Big = parseIpv4(ipv4Tail);
    if (ipv4Big === null) return null;
    const high16 = ((ipv4Big >> 16n) & 0xffffn).toString(16);
    const low16 = (ipv4Big & 0xffffn).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${high16}:${low16}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) return null;

  let groups = [];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = normalized.split(':');
  }

  if (groups.length !== 8) return null;

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

function bigIntToIpv4(value) {
  return [
    Number((value >> 24n) & 0xffn),
    Number((value >> 16n) & 0xffn),
    Number((value >> 8n) & 0xffn),
    Number(value & 0xffn),
  ].join('.');
}

function extractMappedIpv4(ipv6BigInt) {
  // ::ffff:0:0/96 prefix -> top 96 bits == 0xffff
  if (ipv6BigInt >> 32n === 0xffffn) {
    return bigIntToIpv4(ipv6BigInt & 0xffffffffn);
  }
  return null;
}

/**
 * Test whether an IPv4 or IPv6 address falls within a CIDR range (or exact IP).
 */
export function isIpInCidr(ip, cidr) {
  if (!ip || !cidr) return false;
  const trimmedIp = String(ip).trim();
  const trimmedCidr = String(cidr).trim();

  const slashIdx = trimmedCidr.indexOf('/');
  const networkStr = slashIdx === -1 ? trimmedCidr : trimmedCidr.slice(0, slashIdx);
  const prefixStr = slashIdx === -1 ? null : trimmedCidr.slice(slashIdx + 1);

  const ipVer = net.isIP(trimmedIp);
  const netVer = net.isIP(networkStr);
  if (ipVer === 0 || netVer === 0 || ipVer !== netVer) return false;

  const maxBits = ipVer === 4 ? IPV4_MAX_BITS : IPV6_MAX_BITS;
  const prefixLen = prefixStr === null ? Number(maxBits) : Number(prefixStr);
  if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > Number(maxBits)) {
    return false;
  }

  const ipVal = ipVer === 4 ? parseIpv4(trimmedIp) : parseIpv6(trimmedIp);
  const netVal = netVer === 4 ? parseIpv4(networkStr) : parseIpv6(networkStr);
  if (ipVal === null || netVal === null) return false;

  if (prefixLen === 0) return true;
  const shift = maxBits - BigInt(prefixLen);
  return (ipVal >> shift) === (netVal >> shift);
}

function resolveAllowedCidrs(allowedCidrsOverride) {
  if (Array.isArray(allowedCidrsOverride)) {
    return allowedCidrsOverride.map((c) => String(c).trim()).filter(Boolean);
  }
  if (typeof process.env.ALLOWED_DEVICE_CIDRS === 'string') {
    return process.env.ALLOWED_DEVICE_CIDRS.split(',')
      .map((c) => c.trim())
      .filter(Boolean);
  }
  return Array.isArray(config.security?.allowedDeviceCidrs)
    ? config.security.allowedDeviceCidrs
    : [];
}

/**
 * Validate a target network device IP against SSRF blocklists and optional CIDR allowlist.
 *
 * Always blocks:
 * - IPv4 loopback (127.0.0.0/8), link-local/cloud metadata (169.254.0.0/16),
 *   unspecified (0.0.0.0/8), multicast (224.0.0.0/4), reserved/broadcast (240.0.0.0/4)
 * - IPv6 loopback (::1/128), link-local (fe80::/10), unspecified (::/128), multicast (ff00::/8)
 * - IPv4-mapped IPv6 addresses resolving to any blocked IPv4 range (e.g. ::ffff:169.254.169.254)
 *
 * When ALLOWED_DEVICE_CIDRS (or options.allowedCidrs) is non-empty, the IP must also match
 * at least one configured CIDR.
 */
export function validateTargetDeviceIp(ip, { allowedCidrs } = {}) {
  if (typeof ip !== 'string' || !ip.trim()) {
    return {
      allowed: false,
      code: 'INVALID_IP',
      reason: 'Target device IP address is required',
    };
  }

  const trimmed = ip.trim();
  const version = net.isIP(trimmed);
  if (version === 0) {
    return {
      allowed: false,
      code: 'INVALID_IP',
      reason: `"${trimmed}" is not a valid IPv4 or IPv6 address`,
    };
  }

  if (version === 4) {
    for (const rule of BLOCKED_IPV4_RANGES) {
      if (isIpInCidr(trimmed, rule.cidr)) {
        return {
          allowed: false,
          code: rule.code,
          reason: `Target IP ${trimmed} is blocked by SSRF policy: ${rule.label}`,
        };
      }
    }
  } else {
    for (const rule of BLOCKED_IPV6_RANGES) {
      if (isIpInCidr(trimmed, rule.cidr)) {
        return {
          allowed: false,
          code: rule.code,
          reason: `Target IP ${trimmed} is blocked by SSRF policy: ${rule.label}`,
        };
      }
    }

    // Prevent IPv4-mapped IPv6 SSRF bypasses such as ::ffff:127.0.0.1 or ::ffff:169.254.169.254
    const v6Big = parseIpv6(trimmed);
    const mappedIpv4 = v6Big !== null ? extractMappedIpv4(v6Big) : null;
    if (mappedIpv4) {
      for (const rule of BLOCKED_IPV4_RANGES) {
        if (isIpInCidr(mappedIpv4, rule.cidr)) {
          return {
            allowed: false,
            code: rule.code,
            reason: `Target IP ${trimmed} (mapped to ${mappedIpv4}) is blocked by SSRF policy: ${rule.label}`,
          };
        }
      }
    }
  }

  const cidrs = resolveAllowedCidrs(allowedCidrs);
  if (cidrs.length > 0) {
    const v6Big = version === 6 ? parseIpv6(trimmed) : null;
    const mappedIpv4 = v6Big !== null ? extractMappedIpv4(v6Big) : null;

    const matched = cidrs.some(
      (cidr) => isIpInCidr(trimmed, cidr) || (mappedIpv4 ? isIpInCidr(mappedIpv4, cidr) : false)
    );

    if (!matched) {
      return {
        allowed: false,
        code: 'IP_OUTSIDE_ALLOWLIST',
        reason: `Target IP ${trimmed} is outside ALLOWED_DEVICE_CIDRS (${cidrs.join(', ')})`,
      };
    }
  }

  return {
    allowed: true,
    normalizedIp: trimmed,
    version,
  };
}

/**
 * Assert that a target IP is safe for outbound SSH/API connections; throws on policy violation.
 */
export function assertTargetDeviceIp(ip, options = {}) {
  const result = validateTargetDeviceIp(ip, options);
  if (!result.allowed) {
    const err = new Error(result.reason);
    err.code = result.code;
    err.status = 400;
    throw err;
  }
  return result;
}

export default {
  parseIpv4,
  parseIpv6,
  isIpInCidr,
  validateTargetDeviceIp,
  assertTargetDeviceIp,
};
