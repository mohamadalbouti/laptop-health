import { describe, expect, it } from 'vitest';
import { memoryType } from './memory-type.ts';
import { rng, junk } from '../../tests/helpers/fuzz.ts';

// SMBIOS DSP0134 §7.18.2 "Memory Device — Type". One case per code.
const EXPECTED: Array<[number, string]> = [
  [3, 'DRAM'],
  [15, 'SDRAM'],
  [18, 'DDR'],
  [19, 'DDR2'],
  [20, 'DDR2 FB-DIMM'],
  [24, 'DDR3'],
  [25, 'FBD2'],
  [26, 'DDR4'],
  [27, 'LPDDR'],
  [28, 'LPDDR2'],
  [29, 'LPDDR3'],
  [30, 'LPDDR4'],
  [32, 'HBM'],
  [33, 'HBM2'],
  [34, 'DDR5'],
  [35, 'LPDDR5'],
  [36, 'HBM3'],
];

describe('memoryType', () => {
  it.each(EXPECTED)('SMBIOS code %i is %s', (code, name) => {
    expect(memoryType(code)).toMatchObject({ status: 'ok', code, name });
  });

  it('LPDDR3 (29), common in 2014-2018 thin laptops, is low-power and soldered-class', () => {
    expect(memoryType(29)).toMatchObject({ status: 'ok', name: 'LPDDR3', lowPower: true, generation: 3 });
  });

  it('30 says LPDDR4 and notes that LPDDR4X shares the code (no fake precision)', () => {
    const r = memoryType(30);
    expect(r).toMatchObject({ status: 'ok', name: 'LPDDR4', alsoReportedAs: ['LPDDR4X'] });
  });

  it('HBM codes are recognized but not low-power laptop memory', () => {
    expect(memoryType(32)).toMatchObject({ status: 'ok', lowPower: false, family: 'HBM' });
    expect(memoryType(33)).toMatchObject({ status: 'ok', lowPower: false, family: 'HBM' });
  });

  it('a code not in the table is unknown with the raw code, never a dash', () => {
    for (const code of [0, 1, 2, 21, 22, 23, 31, 37, 99, 255, 4096]) {
      const r = memoryType(code);
      expect(r, String(code)).toEqual({ status: 'unknown', code });
      expect(JSON.stringify(r)).not.toContain('"-"');
    }
  });

  it('no value at all is unavailable, distinct from unknown', () => {
    expect(memoryType(null)).toEqual({ status: 'unavailable' });
    expect(memoryType(undefined)).toEqual({ status: 'unavailable' });
  });

  it('never throws (fuzz)', () => {
    const r = rng(29);
    for (let i = 0; i < 1000; i++) {
      const out = memoryType(junk(r) as never);
      expect(['ok', 'unknown', 'unavailable']).toContain(out.status);
    }
  });
});
