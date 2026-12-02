const SECTION_KEYWORDS =
  'interface|router|vlan|line|hostname|archive|banner|username|crypto|spanning-tree|switchport|channel-group|standby|vrf|policy-map|class-map|route-map|access-list|ip\\s+access-list|ipv6\\s+access-list';

const ACTION_KEYWORDS =
  'ip|ipv6|address|route|ospf|bgp|eigrp|rip|permit|deny|trunk|access|encapsulation|dot1q|shutdown|description|network|area|neighbor|ntp|logging|snmp-server|aaa|tacacs|radius|enable|secret|password|service|transport|login|exec-timeout|write|copy|configure|terminal|exit|end|mode|allowed|native|name|default-gateway|routing|port-security|maximum|violation|helper-address';

const INTERFACE_PREFIXES =
  'TenGigabitEthernet|GigabitEthernet|FastEthernet|Port-channel|Management|Ethernet|Loopback|Tunnel|Serial|Vlan|Mgmt|Eth|Gi|Fa|Te|Lo|Po';

const COMBINED_REGEX = new RegExp(
  [
    `(?<ipv4>\\b\\d{1,3}(?:\\.\\d{1,3}){3}(?:/\\d{1,2})?\\b)`,
    `(?<iface>(?<![A-Za-z0-9_-])(?:${INTERFACE_PREFIXES})\\d+(?:/\\d+)*(?:\\.\\d+)?(?![A-Za-z0-9_-]))`,
    `(?<compoundSection>(?<![A-Za-z0-9_-])(?:ip|ipv6)\\s+access-list(?![A-Za-z0-9_-]))`,
    `(?<section>(?<![A-Za-z0-9_-])(?:${SECTION_KEYWORDS})(?![A-Za-z0-9_-]))`,
    `(?<action>(?<![A-Za-z0-9_-])(?:${ACTION_KEYWORDS})(?![A-Za-z0-9_-]))`,
    `(?<number>\\b\\d+\\b)`,
  ].join('|'),
  'gi'
);

/**
 * Tokenize a single Cisco IOS / IOS-XE / NX-OS CLI configuration line
 * into styled segments while preserving all characters losslessly.
 * @param {string} line
 * @returns {Array<{ text: string, className: string }>}
 */
export function tokenizeCiscoLine(line) {
  if (typeof line !== 'string' || line.length === 0) {
    return [];
  }

  if (line.trimStart().startsWith('!')) {
    return [{ text: line, className: 'text-gray-500 italic' }];
  }

  const tokens = [];
  const leadingMatch = line.match(/^(\s+)/);
  let rest = line;

  if (leadingMatch) {
    tokens.push({ text: leadingMatch[1], className: '' });
    rest = line.slice(leadingMatch[1].length);
  }

  const negationMatch = rest.match(/^(no)(?=\s|$)/i);
  if (negationMatch) {
    tokens.push({ text: negationMatch[1], className: 'text-rose-400 font-semibold' });
    rest = rest.slice(negationMatch[1].length);
  }

  COMBINED_REGEX.lastIndex = 0;
  let lastIndex = 0;
  let match;

  while ((match = COMBINED_REGEX.exec(rest)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: rest.slice(lastIndex, match.index), className: '' });
    }

    const groups = match.groups || {};
    let className = '';
    if (groups.ipv4) {
      className = 'text-emerald-300';
    } else if (groups.iface) {
      className = 'text-cyan-300';
    } else if (groups.compoundSection || groups.section) {
      className = 'text-sky-400 font-semibold';
    } else if (groups.action) {
      className = 'text-amber-300';
    } else if (groups.number) {
      className = 'text-purple-300';
    }

    tokens.push({ text: match[0], className });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < rest.length) {
    tokens.push({ text: rest.slice(lastIndex), className: '' });
  }

  return tokens;
}
