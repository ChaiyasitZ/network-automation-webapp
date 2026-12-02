/**
 * Backend Safety Policy Gate for Cisco IOS / IOS-XE / NX-OS Configurations
 * Prevents destructive commands and management-lockout changes from being generated or deployed.
 */

export const BLOCKED_PATTERNS = [
  {
    pattern: /^\s*reload\b/i,
    reason: 'Device reload command is blocked via automation',
  },
  {
    pattern: /^\s*(?:write\s+erase|erase\s+(?:startup-config|nvram:|flash:|bootflash:))\b/i,
    reason: 'Erase startup-config / filesystem command is blocked',
  },
  {
    pattern: /^\s*(?:delete|format)\s+(?:\/force\s+)?(?:flash|bootflash|nvram|disk0):/i,
    reason: 'Filesystem delete/format command is blocked',
  },
  {
    pattern: /^\s*no\s+ip\s+ssh\b/i,
    reason: 'Disabling SSH server is blocked to prevent management lockout',
  },
  {
    pattern: /^\s*no\s+username\b/i,
    reason: 'Deleting local device users via automation is blocked to prevent lockout',
  },
  {
    pattern: /^\s*no\s+aaa\s+new-model\b/i,
    reason: 'Disabling AAA authentication via automation is blocked',
  },
  {
    pattern: /^\s*no\s+transport\s+input\b.*\bssh\b/i,
    reason: 'Removing SSH transport input on VTY lines is blocked to prevent lockout',
  },
  {
    pattern: /^\s*default\s+interface\s+(?:management|mgmt)\S*/i,
    reason: 'Resetting management interface defaults is blocked',
  },
];

const WARNING_PATTERNS = [
  {
    pattern: /^\s*shutdown\b/i,
    reason: 'Interface shutdown command detected — verify target interface is not an uplink',
  },
  {
    pattern: /^\s*no\s+router\s+(?:ospf|bgp|eigrp|isis|rip)\b/i,
    reason: 'Routing process removal detected — may disrupt network reachability',
  },
  {
    pattern: /^\s*clear\s+(?:ip\s+)?(?:route|bgp|ospf|arp|mac)\b/i,
    reason: 'State-clearing command detected — verify impact before deployment',
  },
];

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Evaluate a Cisco CLI configuration block against safety rules before save or SSH deployment.
 * @param {string} configText
 * @param {Object} device
 * @returns {{ allowed: boolean, violations: Array, warnings: Array }}
 */
export function evaluateConfigSafety(configText, device = {}) {
  const violations = [];
  const warnings = [];

  if (!configText || typeof configText !== 'string') {
    return { allowed: true, violations, warnings };
  }

  const lines = configText.split(/\r?\n/);
  let currentInterface = null;

  const customMgmtIntf = device?.mgmt_interface
    ? String(device.mgmt_interface).trim().toLowerCase()
    : null;
  const deviceIpPattern = device?.ip_address
    ? new RegExp(`^\\s*no\\s+ip\\s+address\\s+${escapeRegex(device.ip_address)}\\b`, 'i')
    : null;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const line = rawLine.trim();
    const lineNumber = idx + 1;

    if (!line || line.startsWith('!')) {
      if (line === '!') currentInterface = null;
      continue;
    }

    const intfMatch = /^interface\s+(\S+)/i.exec(line);
    if (intfMatch) {
      currentInterface = intfMatch[1];
      // Fall through in case the line itself checks something, though `interface X` won't match blocked patterns
    } else if (
      line === 'end' ||
      line === 'exit' ||
      /^(?:router|line|vlan|ip\s+access-list|access-list|banner)\b/i.test(line)
    ) {
      currentInterface = null;
    }

    let blocked = false;
    for (const rule of BLOCKED_PATTERNS) {
      if (rule.pattern.test(line)) {
        violations.push({
          lineNumber,
          line,
          reason: rule.reason,
          severity: 'CRITICAL',
        });
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    // Management interface lockout protection
    if (currentInterface) {
      const lowerIntf = currentInterface.toLowerCase();
      const isMgmtIntf =
        /^(?:management|mgmt)/i.test(lowerIntf) ||
        (customMgmtIntf && lowerIntf === customMgmtIntf);

      if (isMgmtIntf && (/^\s*shutdown\b/i.test(line) || /^\s*no\s+ip\s+address\b/i.test(line))) {
        violations.push({
          lineNumber,
          line,
          interface: currentInterface,
          reason: `Modifying/shutting down management interface "${currentInterface}" is blocked to prevent SSH lockout`,
          severity: 'CRITICAL',
        });
        continue;
      }
    }

    if (deviceIpPattern && deviceIpPattern.test(line)) {
      violations.push({
        lineNumber,
        line,
        reason: `Removing management IP "${device.ip_address}" is blocked to prevent SSH lockout`,
        severity: 'CRITICAL',
      });
      continue;
    }

    for (const warn of WARNING_PATTERNS) {
      if (warn.pattern.test(line)) {
        warnings.push({
          lineNumber,
          line,
          interface: currentInterface || undefined,
          reason: warn.reason,
          severity: 'WARNING',
        });
      }
    }
  }

  return {
    allowed: violations.length === 0,
    violations,
    warnings,
  };
}

export default {
  BLOCKED_PATTERNS,
  evaluateConfigSafety,
};
