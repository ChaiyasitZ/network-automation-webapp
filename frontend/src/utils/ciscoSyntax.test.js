import { describe, it, expect } from 'vitest';
import { tokenizeCiscoLine } from './ciscoSyntax';

describe('tokenizeCiscoLine', () => {
  it('styles comment lines starting with ! in italic muted gray', () => {
    const tokens = tokenizeCiscoLine(' ! Last configuration change');
    expect(tokens).toEqual([
      { text: ' ! Last configuration change', className: 'text-gray-500 italic' },
    ]);
  });

  it('styles leading "no" negation and command keyword', () => {
    const tokens = tokenizeCiscoLine(' no shutdown');
    expect(tokens.map((t) => t.text).join('')).toBe(' no shutdown');
    expect(tokens.find((t) => t.text === 'no')?.className).toContain('text-rose-400');
    expect(tokens.find((t) => t.text === 'shutdown')?.className).toContain('text-amber-300');
  });

  it('highlights section keywords and Cisco interface identifiers', () => {
    const tokens = tokenizeCiscoLine('interface GigabitEthernet0/1.10');
    expect(tokens.find((t) => t.text === 'interface')?.className).toContain('text-sky-400');
    expect(tokens.find((t) => t.text === 'GigabitEthernet0/1.10')?.className).toContain('text-cyan-300');
  });

  it('highlights IPv4 addresses, CIDR prefixes, and standalone integers', () => {
    const ipTokens = tokenizeCiscoLine(' ip address 192.168.10.1 255.255.255.0');
    expect(ipTokens.find((t) => t.text === '192.168.10.1')?.className).toContain('text-emerald-300');
    expect(ipTokens.find((t) => t.text === '255.255.255.0')?.className).toContain('text-emerald-300');

    const vlanTokens = tokenizeCiscoLine('vlan 100');
    expect(vlanTokens.find((t) => t.text === 'vlan')?.className).toContain('text-sky-400');
    expect(vlanTokens.find((t) => t.text === '100')?.className).toContain('text-purple-300');
  });

  it('preserves every input character losslessly across diverse CLI lines', () => {
    const samples = [
      '',
      'hostname Core-SW-01',
      '  description Uplink to Core (10G)',
      'ip access-list extendedMGMT',
      ' ip access-list extended VTY-IN',
      ' permit 10.20.0.0/16',
      '!',
      'line vty 0 4',
    ];

    for (const line of samples) {
      const reconstructed = tokenizeCiscoLine(line).map((t) => t.text).join('');
      expect(reconstructed).toBe(line);
    }
  });
});
