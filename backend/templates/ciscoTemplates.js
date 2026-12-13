import Joi from 'joi';

// Safe single-line Cisco token helpers (prevent newline / CLI injection)
const safeSingleLine = (max = 120) =>
  Joi.string()
    .trim()
    .min(1)
    .max(max)
    .pattern(/^[^\r\n]+$/, 'single-line text');

const safeIdentifier = (max = 64) =>
  Joi.string()
    .trim()
    .min(1)
    .max(max)
    .pattern(/^[A-Za-z0-9._-]+$/, 'alphanumeric identifier');

const safeInterface = () =>
  Joi.string()
    .trim()
    .min(2)
    .max(64)
    .pattern(/^[A-Za-z][A-Za-z0-9/.-]*$/, 'Cisco interface name');

const ipv4Address = () => Joi.string().trim().ip({ version: ['ipv4'], cidr: 'forbidden' });

const vlanListPattern = /^\d{1,4}(?:-\d{1,4})?(?:,\s*\d{1,4}(?:-\d{1,4})?)*$/;

const TEMPLATES = [
  {
    id: 'vlan',
    name: 'VLAN Provisioning',
    category: 'Layer 2',
    description: 'Create or update a Cisco VLAN with standardized naming and active state.',
    supportedDeviceTypes: ['switch', 'nexus', 'ios-xe'],
    examplePrompt: 'สร้าง VLAN 100 ชื่อ PRODUCTION และเปิดใช้งาน',
    fields: [
      { key: 'vlan_id', label: 'VLAN ID', type: 'number', required: true, placeholder: '100', min: 2, max: 4094 },
      { key: 'vlan_name', label: 'VLAN Name', type: 'text', required: true, placeholder: 'PRODUCTION' },
      { key: 'state', label: 'State', type: 'select', options: ['active', 'suspend'], defaultValue: 'active' },
    ],
    schema: Joi.object({
      vlan_id: Joi.number().integer().min(2).max(4094).required(),
      vlan_name: safeIdentifier(32).required(),
      state: Joi.string().valid('active', 'suspend').default('active'),
    }).options({ stripUnknown: true }),
    render(params) {
      const lines = [
        `vlan ${params.vlan_id}`,
        ` name ${params.vlan_name}`,
        ` state ${params.state}`,
        ' no shutdown',
        'exit',
      ];
      return lines.join('\n');
    },
  },

  {
    id: 'access_port',
    name: 'Access Switchport',
    category: 'Layer 2',
    description: 'Configure a hardened L2 access port with PortFast, BPDU Guard, and optional Voice VLAN / Port Security.',
    supportedDeviceTypes: ['switch', 'nexus', 'ios-xe'],
    examplePrompt: 'ตั้งค่าพอร์ต GigabitEthernet0/1 เป็น access port อยู่ VLAN 20 description User-PC เปิด portfast และ bpduguard',
    fields: [
      { key: 'interface', label: 'Interface', type: 'text', required: true, placeholder: 'GigabitEthernet0/1' },
      { key: 'vlan_id', label: 'Access VLAN ID', type: 'number', required: true, placeholder: '20', min: 1, max: 4094 },
      { key: 'description', label: 'Description', type: 'text', required: false, placeholder: 'Access Port - Users' },
      { key: 'voice_vlan', label: 'Voice VLAN (optional)', type: 'number', required: false, placeholder: '30', min: 1, max: 4094 },
      { key: 'port_security_max', label: 'Port-Security Max MACs (optional)', type: 'number', required: false, placeholder: '2', min: 1, max: 128 },
      { key: 'portfast', label: 'Enable Spanning-Tree PortFast', type: 'boolean', defaultValue: true },
      { key: 'bpduguard', label: 'Enable BPDU Guard', type: 'boolean', defaultValue: true },
    ],
    schema: Joi.object({
      interface: safeInterface().required(),
      vlan_id: Joi.number().integer().min(1).max(4094).required(),
      description: safeSingleLine(120).allow('').optional(),
      voice_vlan: Joi.number().integer().min(1).max(4094).allow(null, '').optional(),
      port_security_max: Joi.number().integer().min(1).max(128).allow(null, '').optional(),
      portfast: Joi.boolean().default(true),
      bpduguard: Joi.boolean().default(true),
    }).options({ stripUnknown: true }),
    render(params, deviceType = 'switch') {
      const isNexus = deviceType === 'nexus';
      const lines = [`interface ${params.interface}`];
      if (params.description) {
        lines.push(` description ${params.description}`);
      }
      lines.push(' switchport');
      lines.push(' switchport mode access');
      lines.push(` switchport access vlan ${params.vlan_id}`);
      if (params.voice_vlan) {
        lines.push(` switchport voice vlan ${params.voice_vlan}`);
      }
      if (params.portfast) {
        lines.push(isNexus ? ' spanning-tree port type edge' : ' spanning-tree portfast');
      }
      if (params.bpduguard) {
        lines.push(' spanning-tree bpduguard enable');
      }
      if (params.port_security_max) {
        lines.push(' switchport port-security');
        lines.push(` switchport port-security maximum ${params.port_security_max}`);
        lines.push(' switchport port-security mac-address sticky');
        lines.push(' switchport port-security violation restrict');
      }
      lines.push(' no shutdown');
      lines.push('exit');
      return lines.join('\n');
    },
  },

  {
    id: 'trunk_port',
    name: '802.1Q Trunk Port',
    category: 'Layer 2',
    description: 'Configure a standardized IEEE 802.1Q uplink trunk with explicit allowed VLANs.',
    supportedDeviceTypes: ['switch', 'nexus', 'ios-xe'],
    examplePrompt: 'ตั้งค่า trunk port บน GigabitEthernet0/24 อนุญาต VLAN 10,20,30 native vlan 99 description Uplink-Core',
    fields: [
      { key: 'interface', label: 'Interface', type: 'text', required: true, placeholder: 'GigabitEthernet0/24' },
      { key: 'allowed_vlans', label: 'Allowed VLANs', type: 'text', required: true, placeholder: '10,20,30' },
      { key: 'native_vlan', label: 'Native VLAN (optional)', type: 'number', required: false, placeholder: '99', min: 1, max: 4094 },
      { key: 'description', label: 'Description', type: 'text', required: false, placeholder: 'Uplink to Core Switch' },
    ],
    schema: Joi.object({
      interface: safeInterface().required(),
      allowed_vlans: Joi.string()
        .trim()
        .pattern(vlanListPattern, 'comma-separated VLAN IDs or ranges')
        .required(),
      native_vlan: Joi.number().integer().min(1).max(4094).allow(null, '').optional(),
      description: safeSingleLine(120).allow('').optional(),
    }).options({ stripUnknown: true }),
    render(params, deviceType = 'switch') {
      const isNexus = deviceType === 'nexus';
      const cleanedVlans = params.allowed_vlans.replace(/\s+/g, '');
      const lines = [`interface ${params.interface}`];
      if (params.description) {
        lines.push(` description ${params.description}`);
      }
      if (!isNexus) {
        lines.push(' switchport trunk encapsulation dot1q');
      } else {
        lines.push(' switchport');
      }
      lines.push(' switchport mode trunk');
      if (params.native_vlan) {
        lines.push(` switchport trunk native vlan ${params.native_vlan}`);
      }
      lines.push(` switchport trunk allowed vlan ${cleanedVlans}`);
      lines.push(' no shutdown');
      lines.push('exit');
      return lines.join('\n');
    },
  },

  {
    id: 'svi',
    name: 'Layer-3 SVI Interface',
    category: 'Layer 3',
    description: 'Configure a Switch Virtual Interface (interface Vlan) with IPv4 gateway and optional DHCP relay.',
    supportedDeviceTypes: ['switch', 'nexus', 'ios-xe'],
    examplePrompt: 'ตั้งค่า SVI VLAN 10 IP 192.168.10.1 mask 255.255.255.0 helper-address 10.0.0.10',
    fields: [
      { key: 'vlan_id', label: 'VLAN ID', type: 'number', required: true, placeholder: '10', min: 1, max: 4094 },
      { key: 'ip_address', label: 'IPv4 Address', type: 'text', required: true, placeholder: '192.168.10.1' },
      { key: 'subnet_mask', label: 'Subnet Mask', type: 'text', required: true, placeholder: '255.255.255.0' },
      { key: 'description', label: 'Description', type: 'text', required: false, placeholder: 'Gateway VLAN 10' },
      { key: 'helper_address', label: 'DHCP Helper IP (optional)', type: 'text', required: false, placeholder: '10.0.0.10' },
    ],
    schema: Joi.object({
      vlan_id: Joi.number().integer().min(1).max(4094).required(),
      ip_address: ipv4Address().required(),
      subnet_mask: ipv4Address().required(),
      description: safeSingleLine(120).allow('').optional(),
      helper_address: ipv4Address().allow('', null).optional(),
    }).options({ stripUnknown: true }),
    render(params, deviceType = 'switch') {
      const isNexus = deviceType === 'nexus';
      const lines = [`interface Vlan${params.vlan_id}`];
      if (params.description) {
        lines.push(` description ${params.description}`);
      }
      lines.push(` ip address ${params.ip_address} ${params.subnet_mask}`);
      if (params.helper_address) {
        lines.push(
          isNexus
            ? ` ip dhcp relay address ${params.helper_address}`
            : ` ip helper-address ${params.helper_address}`
        );
      }
      lines.push(' no shutdown');
      lines.push('exit');
      return lines.join('\n');
    },
  },

  {
    id: 'ospf_area',
    name: 'OSPF Routing Area',
    category: 'Routing',
    description: 'Configure an OSPFv2 process, optional Router-ID, network advertisement, and passive interfaces.',
    supportedDeviceTypes: ['router', 'switch', 'nexus', 'ios-xe'],
    examplePrompt: 'ตั้งค่า OSPF process 1 router-id 1.1.1.1 ประกาศ network 10.10.0.0 wildcard 0.0.255.255 area 0',
    fields: [
      { key: 'process_id', label: 'OSPF Process ID', type: 'number', required: true, placeholder: '1', min: 1, max: 65535 },
      { key: 'router_id', label: 'Router ID (optional)', type: 'text', required: false, placeholder: '1.1.1.1' },
      { key: 'network', label: 'Network Address', type: 'text', required: true, placeholder: '10.10.0.0' },
      { key: 'wildcard_mask', label: 'Wildcard Mask', type: 'text', required: true, placeholder: '0.0.255.255' },
      { key: 'area', label: 'OSPF Area', type: 'number', required: true, placeholder: '0', min: 0, max: 4294967295 },
      { key: 'passive_interfaces', label: 'Passive Interfaces (comma-separated, optional)', type: 'text', required: false, placeholder: 'GigabitEthernet0/2, Vlan10' },
    ],
    schema: Joi.object({
      process_id: Joi.number().integer().min(1).max(65535).default(1),
      router_id: ipv4Address().allow('', null).optional(),
      network: ipv4Address().required(),
      wildcard_mask: ipv4Address().required(),
      area: Joi.number().integer().min(0).max(4294967295).default(0),
      passive_interfaces: Joi.alternatives()
        .try(
          Joi.array().items(safeInterface()),
          Joi.string().allow('')
        )
        .optional(),
    }).options({ stripUnknown: true }),
    render(params) {
      const passiveList = Array.isArray(params.passive_interfaces)
        ? params.passive_interfaces
        : typeof params.passive_interfaces === 'string' && params.passive_interfaces.trim()
          ? params.passive_interfaces
              .split(',')
              .map((s) => s.trim())
              .filter((s) => /^[A-Za-z][A-Za-z0-9/.-]*$/.test(s))
          : [];

      const lines = [`router ospf ${params.process_id}`];
      if (params.router_id) {
        lines.push(` router-id ${params.router_id}`);
      }
      lines.push(` network ${params.network} ${params.wildcard_mask} area ${params.area}`);
      for (const intf of passiveList) {
        lines.push(` passive-interface ${intf}`);
      }
      lines.push('exit');
      return lines.join('\n');
    },
  },

  {
    id: 'ntp_syslog',
    name: 'NTP & Syslog Baseline',
    category: 'Management',
    description: 'Standardize NTP time synchronization, logging timestamps, and remote Syslog collectors.',
    supportedDeviceTypes: ['router', 'switch', 'nexus', 'ios-xe'],
    examplePrompt: 'ตั้งค่า NTP server 10.0.0.100 และ Syslog server 10.0.0.200 ระดับ informational source interface Loopback0',
    fields: [
      { key: 'ntp_servers', label: 'NTP Servers (comma-separated IPs)', type: 'text', required: true, placeholder: '10.0.0.100, 10.0.0.101' },
      { key: 'syslog_servers', label: 'Syslog Servers (comma-separated IPs)', type: 'text', required: true, placeholder: '10.0.0.200' },
      {
        key: 'logging_trap_level',
        label: 'Syslog Trap Level',
        type: 'select',
        options: ['emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'informational', 'debugging'],
        defaultValue: 'informational',
      },
      { key: 'source_interface', label: 'Source Interface (optional)', type: 'text', required: false, placeholder: 'Loopback0' },
    ],
    schema: Joi.object({
      ntp_servers: Joi.alternatives()
        .try(Joi.array().items(ipv4Address()).min(1).max(6), Joi.string().trim().min(7))
        .required(),
      syslog_servers: Joi.alternatives()
        .try(Joi.array().items(ipv4Address()).min(1).max(6), Joi.string().trim().min(7))
        .required(),
      logging_trap_level: Joi.string()
        .valid('emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'informational', 'debugging')
        .default('informational'),
      source_interface: safeInterface().allow('', null).optional(),
    }).options({ stripUnknown: true }),
    render(params, deviceType = 'router') {
      const parseIpList = (val) => {
        const list = Array.isArray(val)
          ? val
          : String(val || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
        for (const ip of list) {
          const check = ipv4Address().validate(ip);
          if (check.error) {
            throw new Error(`Invalid IPv4 address in server list: "${ip}"`);
          }
        }
        if (list.length === 0) throw new Error('At least one server IPv4 address is required');
        return list;
      };

      const ntpList = parseIpList(params.ntp_servers);
      const syslogList = parseIpList(params.syslog_servers);
      const isNexus = deviceType === 'nexus';
      const lines = [];

      if (!isNexus) {
        lines.push('service timestamps debug datetime msec localtime show-timezone');
        lines.push('service timestamps log datetime msec localtime show-timezone');
      }
      if (params.source_interface) {
        lines.push(
          isNexus
            ? `ntp source-interface ${params.source_interface}`
            : `ntp source ${params.source_interface}`
        );
        lines.push(`logging source-interface ${params.source_interface}`);
      }
      for (const ip of ntpList) {
        lines.push(`ntp server ${ip}`);
      }
      lines.push(`logging trap ${params.logging_trap_level}`);
      for (const ip of syslogList) {
        lines.push(isNexus ? `logging server ${ip}` : `logging host ${ip}`);
      }
      return lines.join('\n');
    },
  },

  {
    id: 'standard_acl',
    name: 'Standard Named ACL',
    category: 'Security',
    description: 'Create an idempotent Standard Named IPv4 Access-List (permit/deny source subnets).',
    supportedDeviceTypes: ['router', 'switch', 'ios-xe'],
    examplePrompt: 'สร้าง Standard ACL ชื่อ MGMT_ACCESS อนุญาต 10.10.0.0 wildcard 0.0.255.255 และอนุญาต host 192.168.1.50',
    fields: [
      { key: 'acl_name', label: 'ACL Name', type: 'text', required: true, placeholder: 'MGMT_ACCESS' },
      { key: 'action', label: 'Action', type: 'select', options: ['permit', 'deny'], defaultValue: 'permit' },
      { key: 'source', label: 'Source IP / "any"', type: 'text', required: true, placeholder: '10.10.0.0' },
      { key: 'wildcard', label: 'Wildcard Mask (blank for host/any)', type: 'text', required: false, placeholder: '0.0.255.255' },
      { key: 'log', label: 'Log Matches', type: 'boolean', defaultValue: false },
    ],
    schema: Joi.object({
      acl_name: safeIdentifier(64).required(),
      entries: Joi.array()
        .items(
          Joi.object({
            action: Joi.string().valid('permit', 'deny').required(),
            source: Joi.alternatives().try(Joi.string().valid('any'), ipv4Address()).required(),
            wildcard: ipv4Address().allow('', null).optional(),
            log: Joi.boolean().default(false),
          })
        )
        .min(1)
        .max(50)
        .optional(),
      action: Joi.string().valid('permit', 'deny').optional(),
      source: Joi.alternatives().try(Joi.string().valid('any'), ipv4Address()).optional(),
      wildcard: ipv4Address().allow('', null).optional(),
      log: Joi.boolean().default(false),
    }).options({ stripUnknown: true }),
    render(params) {
      const entries =
        Array.isArray(params.entries) && params.entries.length > 0
          ? params.entries
          : params.action && params.source
            ? [
                {
                  action: params.action,
                  source: params.source,
                  wildcard: params.wildcard,
                  log: params.log,
                },
              ]
            : [];

      if (entries.length === 0) {
        throw new Error('At least one ACL entry (action + source) is required');
      }

      const lines = [`ip access-list standard ${params.acl_name}`];
      for (const entry of entries) {
        let rule;
        if (entry.source === 'any') {
          rule = ` ${entry.action} any`;
        } else if (entry.wildcard) {
          rule = ` ${entry.action} ${entry.source} ${entry.wildcard}`;
        } else {
          rule = ` ${entry.action} host ${entry.source}`;
        }
        if (entry.log) {
          rule += ' log';
        }
        lines.push(rule);
      }
      lines.push('exit');
      return lines.join('\n');
    },
  },
];

const TEMPLATE_MAP = new Map(TEMPLATES.map((t) => [t.id, t]));

export function listTemplates() {
  return TEMPLATES.map(({ schema: _s, render: _r, ...meta }) => meta);
}

export function getTemplate(templateId) {
  return TEMPLATE_MAP.get(templateId) || null;
}

/**
 * Validate parameters with Joi and render deterministic, idempotent Cisco CLI.
 */
export function renderTemplate(templateId, rawParams = {}, deviceType = 'router') {
  const tpl = getTemplate(templateId);
  if (!tpl) {
    const err = new Error(`Unknown template "${templateId}"`);
    err.code = 'UNKNOWN_TEMPLATE';
    err.status = 404;
    throw err;
  }

  const { error, value } = tpl.schema.validate(rawParams, {
    abortEarly: false,
    convert: true,
  });

  if (error) {
    const err = new Error(
      `Template validation failed: ${error.details.map((d) => d.message).join('; ')}`
    );
    err.code = 'TEMPLATE_VALIDATION_ERROR';
    err.status = 400;
    err.details = error.details;
    throw err;
  }

  let config;
  try {
    config = tpl.render(value, deviceType);
  } catch (renderErr) {
    if (!renderErr.status) {
      renderErr.status = 400;
      renderErr.code = 'TEMPLATE_VALIDATION_ERROR';
    }
    throw renderErr;
  }
  return {
    templateId: tpl.id,
    templateName: tpl.name,
    category: tpl.category,
    validatedParams: value,
    config,
  };
}

/**
 * Build a strict JSON extraction prompt for Template-Guided AI mode.
 */
export function buildTemplateExtractionPrompt(template, userPrompt, device = {}) {
  const fieldSpecs = template.fields.map((f) => ({
    key: f.key,
    type: f.type,
    required: Boolean(f.required),
    options: f.options || undefined,
    example: f.placeholder || f.defaultValue || undefined,
  }));

  return [
    `You are a Cisco network automation parameter extractor.`,
    `Extract ONLY structured JSON parameters for the Golden Template "${template.name}" (${template.id}) from the user's request.`,
    `Target device: ${device.name || 'Cisco Device'} (type: ${device.type || 'router'}).`,
    `Allowed JSON fields:`,
    JSON.stringify(fieldSpecs, null, 2),
    `Rules:`,
    `- Return ONLY a valid JSON object matching the fields above. No markdown fences, no explanation, no CLI commands.`,
    `- Omit optional fields that the user did not mention (unless a clear default applies).`,
    `- Use exact Cisco interface names if mentioned (e.g. GigabitEthernet0/1).`,
    `User request:`,
    userPrompt,
  ].join('\n');
}

export default {
  listTemplates,
  getTemplate,
  renderTemplate,
  buildTemplateExtractionPrompt,
};
