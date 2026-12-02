import { describe, it, expect } from 'vitest';
import { buildSideBySideRowsFromDiffLines, computeLineDiff } from './diffUtils';

describe('buildSideBySideRowsFromDiffLines', () => {
  it('maps unchanged, add, and remove lines with aligned line numbers', () => {
    const rows = buildSideBySideRowsFromDiffLines([
      { type: 'unchanged', symbol: ' ', text: 'interface GigabitEthernet0/1' },
      { type: 'remove', symbol: '-', text: 'no ip address 10.0.0.1 255.255.255.0', existingLine: 'ip address 10.0.0.1 255.255.255.0' },
      { type: 'add', symbol: '+', text: 'ip address 10.0.0.2 255.255.255.0' },
    ]);

    expect(rows).toEqual([
      {
        type: 'unchanged',
        leftLineNo: 1,
        leftText: 'interface GigabitEthernet0/1',
        leftType: 'unchanged',
        rightLineNo: 1,
        rightText: 'interface GigabitEthernet0/1',
        rightType: 'unchanged',
      },
      {
        type: 'remove',
        leftLineNo: 2,
        leftText: 'ip address 10.0.0.1 255.255.255.0',
        leftType: 'remove',
        rightLineNo: 2,
        rightText: 'no ip address 10.0.0.1 255.255.255.0',
        rightType: 'remove',
      },
      {
        type: 'add',
        leftLineNo: null,
        leftText: '',
        leftType: 'empty',
        rightLineNo: 3,
        rightText: 'ip address 10.0.0.2 255.255.255.0',
        rightType: 'add',
      },
    ]);
  });
});

describe('computeLineDiff', () => {
  it('handles empty and identical configurations cleanly', () => {
    expect(computeLineDiff('', '')).toEqual({
      rows: [],
      diffLines: [],
      summary: { additions: 0, removals: 0, unchanged: 0 },
    });

    const identical = computeLineDiff('hostname R1\nno ip domain lookup', 'hostname R1\nno ip domain lookup');
    expect(identical.summary).toEqual({ additions: 0, removals: 0, unchanged: 2 });
    expect(identical.rows.every((r) => r.type === 'unchanged')).toBe(true);
  });

  it('pairs removals and additions side-by-side as modified rows', () => {
    const left = ['hostname R1', 'interface Lo0', ' ip address 1.1.1.1 255.255.255.255', 'shutdown'].join('\n');
    const right = ['hostname R1', 'interface Lo0', ' ip address 2.2.2.2 255.255.255.255', 'no shutdown', 'description Loopback'].join('\n');

    const result = computeLineDiff(left, right);
    expect(result.summary).toEqual({ additions: 3, removals: 2, unchanged: 2 });

    expect(result.rows[0].type).toBe('unchanged');
    expect(result.rows[2]).toMatchObject({
      type: 'modified',
      leftType: 'remove',
      leftText: ' ip address 1.1.1.1 255.255.255.255',
      rightType: 'add',
      rightText: ' ip address 2.2.2.2 255.255.255.255',
    });
    expect(result.rows[4]).toMatchObject({
      type: 'add',
      leftType: 'empty',
      rightType: 'add',
      rightText: 'description Loopback',
    });
  });

  it('completes large divergent configs (> 1500 lines) quickly using lookahead fallback', () => {
    const left = Array.from({ length: 1600 }, (_, i) => `access-list 100 permit ip 10.0.${Math.floor(i / 256)}.${i % 256} 0.0.0.0 any`).join('\n');
    const right = Array.from({ length: 1600 }, (_, i) => `access-list 100 permit ip 10.1.${Math.floor(i / 256)}.${i % 256} 0.0.0.0 any`).join('\n');

    const start = performance.now();
    const result = computeLineDiff(left, right);
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(1000);
    expect(result.summary.removals).toBe(1600);
    expect(result.summary.additions).toBe(1600);
    expect(result.rows.length).toBe(1600);
  });
});
