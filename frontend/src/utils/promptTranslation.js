/**
 * Pure helper utilities for the Config Studio Workbench:
 * - Golden Template default parameter builder
 * - Client-side EN <-> TH network prompt keyword translator
 * - Curated example prompts for Freeform AI mode
 */

export const PROMPT_TRANSLATION_DICT = {
  en: {
    'configure': 'ตั้งค่า',
    'set up': 'กำหนด',
    'set': 'กำหนด',
    'create': 'สร้าง',
    'enable': 'เปิดใช้งาน',
    'disable': 'ปิดใช้งาน',
    'add': 'เพิ่ม',
    'remove': 'ลบ',
    'delete': 'ลบ',
    'interface': 'interface',
    'with': 'ด้วย',
    'and': 'และ',
    'on': 'บน',
    'for': 'สำหรับ',
    'to': 'ไป',
    'via': 'ผ่าน',
    'using': 'ใช้',
    'named': 'ชื่อ',
    'as': 'เป็น',
    'description': 'description',
    'routing': 'routing',
    'static route': 'static route',
    'static routes': 'static routes',
    'trunk port': 'trunk port',
    'access port': 'access port',
    'port-channel': 'port-channel',
    'members': 'สมาชิก',
    'allowing': 'อนุญาต',
    'maximum': 'จำกัด',
    'default gateway': 'default gateway',
    'next-hop': 'next-hop',
    'area': 'area',
    'network': 'network',
    'neighbor': 'neighbor',
    'remote-as': 'remote-as',
    'mapped': 'แมป',
    'destination': 'destination',
    'priority': 'priority',
    'virtual': 'virtual',
    'group': 'group',
    'domain': 'domain',
    'peer-keepalive': 'peer-keepalive',
    'active mode': 'active mode',
  },
  th: {
    'ตั้งค่า': 'configure',
    'กำหนด': 'set',
    'สร้าง': 'create',
    'เปิดใช้งาน': 'enable',
    'ปิดใช้งาน': 'disable',
    'เพิ่ม': 'add',
    'ลบ': 'remove',
    'ด้วย': 'with',
    'และ': 'and',
    'บน': 'on',
    'สำหรับ': 'for',
    'ไป': 'to',
    'ผ่าน': 'via',
    'ใช้': 'using',
    'ชื่อ': 'named',
    'เป็น': 'as',
    'สมาชิก': 'members',
    'อนุญาต': 'allowing',
    'จำกัด': 'maximum',
    'แมป': 'mapped',
    'พร้อม': 'with',
    'กับ': 'with',
  },
};

export const EXAMPLE_PROMPTS = [
  'Configure OSPF routing for area 0 on GigabitEthernet0/0',
  'Set up static routes to 10.0.0.0/24 via 192.168.1.1',
  'Configure EIGRP AS 100 on network 192.168.0.0/16',
  'Configure trunk port on interface GigabitEthernet1/0/1 allowing VLANs 10,20,30',
  'Create VLAN 100 named PRODUCTION and VLAN 200 named GUEST',
  'Set up port-security on interface FastEthernet0/1 with maximum 2 MAC addresses',
  'Configure inter-VLAN routing for VLANs 10, 20, 30',
  'Set up SVI for VLAN 10 with IP 192.168.10.1/24',
  'Enable IP routing and configure default gateway 192.168.1.254',
];

export function buildDefaultTemplateParams(template) {
  if (!template?.fields) return {};
  const defaults = {};
  for (const field of template.fields) {
    if (field.defaultValue !== undefined) {
      defaults[field.key] = field.defaultValue;
    } else if (field.type === 'boolean') {
      defaults[field.key] = false;
    } else if (field.type === 'select' && field.options?.length) {
      defaults[field.key] = field.options[0];
    } else {
      defaults[field.key] = '';
    }
  }
  return defaults;
}

export function translatePromptText(promptText, sourceLang = 'en') {
  const dict = PROMPT_TRANSLATION_DICT[sourceLang];
  if (!dict || !promptText) return promptText;

  let translatedText = promptText;
  const sortedKeys = Object.keys(dict).sort((a, b) => b.length - a.length);

  for (const key of sortedKeys) {
    if (sourceLang === 'th') {
      translatedText = translatedText.split(key).join(dict[key]);
    } else {
      const regex = new RegExp(`\\b${key}\\b`, 'gi');
      translatedText = translatedText.replace(regex, dict[key]);
    }
  }

  return translatedText;
}
