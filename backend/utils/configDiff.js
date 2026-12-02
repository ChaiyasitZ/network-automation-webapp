/**
 * Cisco IOS / IOS-XE / NX-OS Configuration Diff & Restore Sanitization Engine
 */

function normalizeCommand(line) {
  return line.trim().replace(/\s+/g, ' ');
}

function isSectionHeader(line) {
  return /^(?:interface|router|line|vlan|ip\s+access-list|ipv6\s+access-list|policy-map|class-map|route-map|track|crypto)\b/i.test(
    line.trim()
  );
}

/**
 * Strip non-CLI show running-config / show startup-config metadata headers
 * before restoring configuration safely on a device.
 */
export function cleanBackupForRestore(rawBackupConfig) {
  if (!rawBackupConfig || typeof rawBackupConfig !== 'string') {
    return '';
  }

  const cleanedLines = [];
  let skippingBanner = false;

  for (const rawLine of rawBackupConfig.split(/\r?\n/)) {
    const trimmed = rawLine.trim();

    if (!trimmed) continue;
    if (trimmed.startsWith('!')) continue;
    if (/^Building configuration/i.test(trimmed)) continue;
    if (/^Current configuration\s*:/i.test(trimmed)) continue;
    if (/^Using\s+\d+\s+out\s+of\s+\d+\s+bytes/i.test(trimmed)) continue;
    if (/^Last configuration change/i.test(trimmed)) continue;
    if (/^NVRAM config last updated/i.test(trimmed)) continue;
    if (/^version\s+\d+/i.test(trimmed)) continue;
    if (/^boot-(?:start|end)-marker/i.test(trimmed)) continue;
    if (/^end$/i.test(trimmed)) continue;
    if (/^--More--$/i.test(trimmed)) continue;

    // Preserve multi-line banner blocks lightly or skip delimiter-only noise
    if (/^banner\s+(?:motd|login|exec)\s+(\S)/i.test(trimmed)) {
      skippingBanner = false;
      cleanedLines.push(rawLine.trimEnd());
      continue;
    }
    if (skippingBanner) continue;

    cleanedLines.push(rawLine.trimEnd());
  }

  return cleanedLines.join('\n').trim();
}

/**
 * Parse a Cisco configuration into global commands and scoped section commands.
 * @param {string} configText
 * @returns {{ global: Set<string>, sections: Map<string, Set<string>> }}
 */
export function parseConfigSections(configText) {
  const global = new Set();
  const sections = new Map();

  if (!configText || typeof configText !== 'string') {
    return { global, sections };
  }

  let currentSection = null;

  for (const rawLine of configText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('!') || trimmed === 'end') {
      if (trimmed === '!' || trimmed === 'end') currentSection = null;
      continue;
    }

    const normalized = normalizeCommand(trimmed);
    const hasLeadingIndent = /^\s+\S/.test(rawLine);

    if (isSectionHeader(normalized) && !hasLeadingIndent) {
      currentSection = normalized.toLowerCase();
      if (!sections.has(currentSection)) {
        sections.set(currentSection, new Set());
      }
      global.add(normalized.toLowerCase());
    } else if (normalized.toLowerCase() === 'exit') {
      currentSection = null;
    } else if (currentSection && hasLeadingIndent) {
      sections.get(currentSection).add(normalized.toLowerCase());
    } else {
      currentSection = null;
      global.add(normalized.toLowerCase());
    }
  }

  return { global, sections };
}

/**
 * Compare proposed Cisco CLI commands against a baseline running-config.
 * Produces structured additions (+), explicit "no ..." removals (-), and unchanged (=) lines.
 */
export function computeCiscoConfigDiff(baselineConfig, proposedConfig) {
  const hasBaseline = Boolean(baselineConfig && baselineConfig.trim());
  const baseline = hasBaseline
    ? parseConfigSections(baselineConfig)
    : { global: new Set(), sections: new Map() };

  const diffLines = [];
  let additions = 0;
  let removals = 0;
  let unchanged = 0;
  let currentSection = null;

  const lines = String(proposedConfig || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('!')) {
      if (trimmed === '!') currentSection = null;
      continue;
    }

    const normalized = normalizeCommand(trimmed);
    const lowerNorm = normalized.toLowerCase();
    const hasIndent = /^\s+\S/.test(rawLine);

    if (/^(?:configure\s+terminal|end|exit)$/i.test(normalized)) {
      if (/^(?:end|exit)$/i.test(normalized)) currentSection = null;
      continue;
    }

    if (isSectionHeader(normalized) && !hasIndent) {
      currentSection = lowerNorm;
      const exists = baseline.sections.has(currentSection) || baseline.global.has(lowerNorm);
      if (hasBaseline && exists) {
        unchanged++;
        diffLines.push({ type: 'unchanged', symbol: '=', text: trimmed, section: currentSection });
      } else {
        additions++;
        diffLines.push({ type: 'add', symbol: '+', text: trimmed, section: currentSection });
      }
      continue;
    }

    const scopeSet =
      currentSection && baseline.sections.has(currentSection)
        ? baseline.sections.get(currentSection)
        : baseline.global;

    if (/^no\s+(.+)$/i.test(normalized)) {
      const targetCmd = lowerNorm.replace(/^no\s+/i, '');
      const presentInBaseline = scopeSet.has(targetCmd);
      removals++;
      diffLines.push({
        type: 'remove',
        symbol: '-',
        text: rawLine.trimEnd(),
        section: currentSection,
        existingLine: presentInBaseline ? targetCmd : null,
      });
      continue;
    }

    if (hasBaseline && scopeSet.has(lowerNorm)) {
      unchanged++;
      diffLines.push({ type: 'unchanged', symbol: '=', text: rawLine.trimEnd(), section: currentSection });
    } else {
      additions++;
      diffLines.push({ type: 'add', symbol: '+', text: rawLine.trimEnd(), section: currentSection });
    }
  }

  const unifiedText = diffLines.map((item) => `${item.symbol} ${item.text}`).join('\n');

  return {
    hasBaseline,
    summary: {
      additions,
      removals,
      unchanged,
      totalProposed: diffLines.length,
    },
    lines: diffLines,
    unifiedText,
  };
}

/**
 * Inspect running config & device type to determine rollback/archive readiness.
 */
export function detectArchiveAndRollbackSupport(runningConfig = '', deviceType = 'router') {
  const lowerType = String(deviceType || '').toLowerCase();

  if (lowerType === 'nexus') {
    return {
      hasArchiveConfig: true,
      supportsConfigureReplace: false,
      supportsNxosCheckpoint: true,
      recommendedMethod: 'nxos_checkpoint',
      note: 'NX-OS supports native checkpoint & "rollback running-config checkpoint" plus Supabase pre-change snapshots.',
    };
  }

  const hasArchiveBlock = /(?:^|\r?\n)\s*archive\s*(?:\r?\n|$)/i.test(runningConfig || '');
  const hasArchivePath = /(?:^|\r?\n)\s*path\s+\S+/i.test(runningConfig || '');
  const hasArchiveConfig = hasArchiveBlock && hasArchivePath;

  return {
    hasArchiveConfig,
    supportsConfigureReplace: true,
    supportsNxosCheckpoint: false,
    recommendedMethod: hasArchiveConfig ? 'configure_replace' : 'pre_change_snapshot',
    note: hasArchiveConfig
      ? 'IOS archive path is configured; "configure replace" & revert timer are ready.'
      : 'IOS archive is not configured on this device; automatic pre-change snapshot in Supabase will be used for rollback.',
  };
}

export default {
  cleanBackupForRestore,
  parseConfigSections,
  computeCiscoConfigDiff,
  detectArchiveAndRollbackSupport,
};
