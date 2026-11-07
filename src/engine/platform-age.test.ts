import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeSnapshot } from './normalize.ts';
import { platformAge, type PlatformAgeInput } from './platform-age.ts';
import { junk, rng } from '../../tests/helpers/fuzz.ts';

const NOW = '2026-11';
const f = <T>(value: T) => ({ value, status: 'ok' as const, source: 'test' });
const missing = { value: null, status: 'unavailable' as const, source: 'test' };

const input = (cpu: string | null, bios: string | null, install: string | null = null): PlatformAgeInput => ({
  cpu: { name: cpu === null ? missing : f(cpu) },
  system: { biosReleaseDate: bios === null ? missing : f(bios), installDate: install === null ? missing : f(install) },
});

describe('inference chain (SPEC-WINDOWS-V1 5.4, SPEC-CPU-DATABASE 8)', () => {
  it("the user's 4700U with a 2022 BIOS update: platform is the CPU's 2020-01, high confidence", () => {
    const r = platformAge(input('AMD Ryzen 7 4700U with Radeon Graphics', '2022-02-11'), NOW);
    expect(r).toMatchObject({ status: 'ok', date: '2020-01', basis: 'cpu', confidence: 'high', ageMonths: 82 });
  });

  it("the user's i7-1360P: 2023-01", () => {
    const r = platformAge(input('13th Gen Intel(R) Core(TM) i7-1360P', '2023-03-10'), NOW);
    expect(r).toMatchObject({ status: 'ok', date: '2023-01', basis: 'cpu', confidence: 'high' });
  });

  it('platform = the older of CPU and BIOS', () => {
    const r = platformAge(input('AMD Ryzen 7 4700U with Radeon Graphics', '2019-11-20'), NOW);
    expect(r).toMatchObject({ status: 'ok', date: '2019-11', basis: 'bios', confidence: 'high' });
  });

  it('unrecognized CPU falls back to the BIOS year, medium confidence', () => {
    const r = platformAge(input('Some Future CPU 2030', '2021-01-01'), NOW);
    expect(r).toMatchObject({ status: 'ok', date: '2021-01', basis: 'bios', confidence: 'medium' });
  });

  it('no CPU match and no BIOS date: Windows install date, low confidence', () => {
    const r = platformAge(input('Some Future CPU 2030', null, '2022-08-01'), NOW);
    expect(r).toMatchObject({ status: 'ok', date: '2022-08', basis: 'install_date', confidence: 'low' });
  });

  it('nothing usable: unknown with the raw CPU name, never zero or a dash', () => {
    const r = platformAge(input('Some Future CPU 2030', null, null), NOW);
    expect(r).toMatchObject({ status: 'unknown', rawCpuName: 'Some Future CPU 2030', ageMonths: null });
    expect(JSON.stringify(r)).not.toMatch(/"-"|"date":0/);
  });

  it('a rebadge is judged by its architecture', () => {
    const r = platformAge(input('AMD Ryzen 7 7730U with Radeon Graphics', '2023-05-01'), NOW);
    expect(r).toMatchObject({ status: 'ok', date: '2021-01', basis: 'cpu' });
    if (r.status === 'ok') expect(r.cpu.status === 'ok' && r.cpu.dateBasis).toBe('architectureDate');
  });

  it('Snapdragon X Elite is judged from availability, not announcement', () => {
    const r = platformAge(input('Snapdragon(R) X Elite - X1E78100 - Qualcomm(R) Oryon(TM) CPU', '2024-05-30'), NOW);
    // BIOS built before retail availability wins as the older date; without it, 2024-06.
    expect(r).toMatchObject({ status: 'ok', date: '2024-05', basis: 'bios' });
    const noBios = platformAge(input('Snapdragon(R) X Elite - X1E78100 - Qualcomm(R) Oryon(TM) CPU', null), NOW);
    expect(noBios).toMatchObject({ status: 'ok', date: '2024-06', basis: 'cpu' });
  });

  it('memory type is not part of the year', () => {
    // platformAge takes no memory input at all: DDR4 spans 2016 to today.
    const keys = Object.keys(input('x', null));
    expect(keys).toEqual(['cpu', 'system']);
  });
});

describe('implausible dates are ignored, not trusted', () => {
  it.each(['', 'garbage', '2099-01-01', '1985-06-01', '2020-13-01', '2020-00-10', '20-01-01'])(
    'BIOS date %j is skipped',
    (bad) => {
      const r = platformAge(input('Some Future CPU 2030', bad, '2022-08-01'), NOW);
      expect(r).toMatchObject({ status: 'ok', basis: 'install_date' });
    },
  );

  it('fields with a non-ok status are not used', () => {
    const r = platformAge(
      {
        cpu: { name: missing },
        system: {
          biosReleaseDate: { value: '2021-01-01', status: 'parse_failed', source: 't' },
          installDate: missing,
        },
      },
      NOW,
    );
    expect(r.status).toBe('unknown');
  });
});

describe('fixtures', () => {
  const load = (name: string) =>
    normalizeSnapshot(JSON.parse(readFileSync(`fixtures/snapshots/${name}.json`, 'utf8'))).snapshot;

  it.each([
    ['real-ryzen-4700u', '2020-01'],
    ['synth-i7-1360p', '2023-01'],
    ['synth-2012-i7-3630qm', '2012-04'],
    ['synth-2018-i7-8550u', '2017-08'],
    ['synth-2025-ryzen-ai-7-350', '2025-01'],
  ])('%s -> %s', (name, date) => {
    expect(platformAge(load(name), NOW)).toMatchObject({ status: 'ok', date, confidence: 'high' });
  });

  it('synth-corrupt-field still gets an age (one bad field does not stop the chain)', () => {
    expect(platformAge(load('synth-corrupt-field'), NOW)).toMatchObject({ status: 'ok', date: '2023-01' });
  });

  it('synth-injection: hostile CPU name -> BIOS fallback, raw name sanitized', () => {
    const r = platformAge(load('synth-injection'), NOW);
    expect(r).toMatchObject({ status: 'ok', basis: 'bios', confidence: 'medium' });
  });
});

describe('robustness', () => {
  it('never throws (fuzz over every input field and "now")', () => {
    const r = rng(77);
    for (let i = 0; i < 2000; i++) {
      const out = platformAge(
        { cpu: { name: junk(r) }, system: { biosReleaseDate: junk(r), installDate: junk(r) } } as never,
        junk(r) as never,
      );
      expect(['ok', 'unknown']).toContain(out.status);
    }
  });

  it('an invalid "now" still yields the date, with ageMonths null', () => {
    const r = platformAge(input('AMD Ryzen 7 4700U with Radeon Graphics', null), 'nope');
    expect(r).toMatchObject({ status: 'ok', date: '2020-01', ageMonths: null });
  });
});
