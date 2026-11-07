// Calibration guard for the link between the date convention and the CPU
// thresholds (ADR 0005, SPEC-CPU-DATABASE sections 5 and 11).
//
// v3 judged "CPU year >= threshold year" with integer years from its own
// tables. The corrected database dates many CPUs earlier (launch quarter,
// not market year), and some later (availabilityDate). This test proves
// that, for every reference CPU and every threshold, the new
// "effective date >= reference architecture date" gives the SAME pass/fail
// as v3, except for the differences listed below, each intentional.

import { describe, expect, it } from 'vitest';
import profiles from '../data/work-profiles.json' with { type: 'json' };
import { ALL_RECORDS, identifyCpu } from './cpu-generation.ts';
import { cpuFitness } from './cpu-fitness.ts';

// [processor name as Windows reports it, the year v3 assigned it]
const REFERENCE_CPUS: Array<[string, number]> = [
  ['Intel(R) Core(TM) i7-3630QM CPU @ 2.40GHz', 2012],
  ['Intel(R) Core(TM) i7-4700HQ CPU @ 2.40GHz', 2013],
  ['Intel(R) Core(TM) i5-6200U CPU @ 2.30GHz', 2015],
  ['Intel(R) Core(TM) i7-7500U CPU @ 2.70GHz', 2017],
  ['Intel(R) Core(TM) i7-7700HQ CPU @ 2.80GHz', 2017],
  ['Intel(R) Core(TM) i7-8550U CPU @ 1.80GHz', 2018],
  ['Intel(R) Core(TM) i7-8750H CPU @ 2.20GHz', 2018],
  ['Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz', 2019],
  ['Intel(R) Core(TM) i7-1065G7 CPU @ 1.30GHz', 2020],
  ['Intel(R) Core(TM) i5-10210U CPU @ 1.60GHz', 2020],
  ['Intel(R) Core(TM) i7-10750H CPU @ 2.60GHz', 2020],
  ['11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', 2021],
  ['11th Gen Intel(R) Core(TM) i7-11370H @ 3.30GHz', 2021],
  ['11th Gen Intel(R) Core(TM) i7-11800H @ 2.30GHz', 2021],
  ['12th Gen Intel(R) Core(TM) i7-12700H', 2022],
  ['12th Gen Intel(R) Core(TM) i9-12900HX', 2022],
  ['13th Gen Intel(R) Core(TM) i7-1360P', 2023],
  ['Intel(R) Core(TM) i9-14900HX', 2024],
  ['Intel(R) Core(TM) 7 150U', 2024],
  ['Intel(R) Core(TM) Ultra 7 155H', 2024],
  ['Intel(R) Core(TM) Ultra 7 258V', 2024],
  ['Intel(R) Core(TM) Ultra 9 285H', 2025],
  ['Intel(R) Core(TM) Ultra X9 388H', 2026],
  ['AMD Ryzen 5 2500U with Radeon Vega Mobile Gfx', 2018],
  ['AMD Ryzen 5 3500U with Radeon Vega Mobile Gfx', 2019],
  ['AMD Ryzen 7 4700U with Radeon Graphics', 2020],
  ['AMD Ryzen 7 5800H with Radeon Graphics', 2021],
  ['AMD Ryzen 7 5700U with Radeon Graphics', 2020],
  ['AMD Ryzen 7 5825U with Radeon Graphics', 2021],
  ['AMD Ryzen 7 6800H with Radeon Graphics', 2022],
  ['AMD Ryzen 5 7520U with Radeon Graphics', 2022],
  ['AMD Ryzen 7 7730U with Radeon Graphics', 2021],
  ['AMD Ryzen 7 7735HS with Radeon Graphics', 2022],
  ['AMD Ryzen 7 7840U w/ Radeon 780M Graphics', 2023],
  ['AMD Ryzen 7 8845HS w/ Radeon 780M Graphics', 2024],
  ['AMD Ryzen AI 9 HX 370 w/ Radeon 890M', 2024],
  ['AMD Ryzen AI 7 350 w/ Radeon 860M', 2024],
  ['AMD RYZEN AI MAX+ 395 w/ Radeon 8060S', 2025],
  ['Snapdragon(R) X Elite - X1E78100 - Qualcomm(R) Oryon(TM) CPU', 2024],
];

/**
 * Intentional differences from v3, by name and threshold year. A
 * rebadge is judged by its architecture (SPEC-CPU-DATABASE section 7),
 * which v3 did not know for Intel or for Hawk Point.
 */
const INTENDED: Record<string, { years: number[]; reason: string }> = {
  'Intel(R) Core(TM) i9-14900HX': { years: [2024], reason: 'Raptor Lake Refresh: judged by Raptor Lake 2023-01' },
  'Intel(R) Core(TM) 7 150U': { years: [2024], reason: 'Core Series 1 is Raptor Lake: judged by 2023-01' },
  'AMD Ryzen 7 8845HS w/ Radeon 780M Graphics': { years: [2024], reason: 'Hawk Point is a Phoenix refresh: judged by 2023-01' },
};

const thresholds = Object.entries(profiles.cpuThresholds);

describe('calibration: same pass/fail as v3 at every threshold', () => {
  it.each(REFERENCE_CPUS)('%s (v3 year %i)', (name, v3Year) => {
    const cpu = identifyCpu(name);
    expect(cpu.status, name).toBe('ok');
    if (cpu.status !== 'ok') return;
    for (const [key, t] of thresholds) {
      const v3Pass = v3Year >= t.v3Year;
      const newPass = cpu.effectiveDate >= t.date;
      const intended = INTENDED[name]?.years.includes(t.v3Year) ?? false;
      if (intended) {
        expect(newPass, `${name} @ ${key}: listed as an intended change`).not.toBe(v3Pass);
      } else {
        expect(newPass, `${name} @ ${key} (${t.date}) effective ${cpu.effectiveDate}`).toBe(v3Pass);
      }
    }
  });

  it('every intended difference is still a difference (the list cannot go stale)', () => {
    for (const name of Object.keys(INTENDED)) {
      expect(REFERENCE_CPUS.some(([n]) => n === name), name).toBe(true);
    }
  });
});

describe('thresholds are bound to the database', () => {
  it.each(thresholds)('%s: its date equals the reference record\'s effective date', (_key, t) => {
    const rec = ALL_RECORDS.find((r) => r.record.id === t.reference);
    expect(rec, t.reference).toBeDefined();
    const ex = rec!.record.exampleModels[0]!;
    const cpu = identifyCpu(ex);
    expect(cpu.status === 'ok' && cpu.effectiveDate).toBe(t.date);
  });

  it('every profile and AI level names an existing threshold', () => {
    const keys = new Set(Object.keys(profiles.cpuThresholds));
    for (const p of profiles.profiles) {
      expect(keys.has(p.cpuFloor), `${p.key}.cpuFloor`).toBe(true);
      expect(keys.has(p.cpuGood), `${p.key}.cpuGood`).toBe(true);
    }
    for (const a of profiles.aiUsage) {
      if (a.cpuFloor !== null) expect(keys.has(a.cpuFloor), `${a.key}.cpuFloor`).toBe(true);
      if (a.cpuGood !== null) expect(keys.has(a.cpuGood), `${a.key}.cpuGood`).toBe(true);
    }
  });

  it('the eight work types of SPEC-WINDOWS-V1 4.1 are all present', () => {
    expect(profiles.profiles.map((p) => p.key).sort()).toEqual(
      ['datasci', 'design3d', 'dev', 'gaming', 'general', 'media', 'office', 'virt_lab'],
    );
  });
});

describe('availabilityDate keeps verdicts honest (ADR 0005)', () => {
  it('Snapdragon X Elite passes the 2024 (Meteor Lake) threshold only because devices shipped 2024-06', () => {
    // Judged by the 2023-10 announcement it would fail local-AI "good",
    // making every X Elite laptop look 8 months older than any real one.
    const r = cpuFitness(identifyCpu('Snapdragon(R) X Elite - X1E78100 - Qualcomm(R) Oryon(TM) CPU'), 'office', 'local');
    expect(r).toMatchObject({ status: 'ok', age: { level: 2 } });
  });
});

describe('profile-level outcomes for the user machines', () => {
  it.each([
    ['AMD Ryzen 7 4700U with Radeon Graphics', 'office', 'none', 2],
    ['AMD Ryzen 7 4700U with Radeon Graphics', 'dev', 'none', 1],
    ['AMD Ryzen 7 4700U with Radeon Graphics', 'virt_lab', 'none', 1],
    ['AMD Ryzen 7 4700U with Radeon Graphics', 'media', 'none', 0],
    ['AMD Ryzen 7 4700U with Radeon Graphics', 'dev', 'agents', 0],
    ['13th Gen Intel(R) Core(TM) i7-1360P', 'dev', 'agents', 2],
    ['13th Gen Intel(R) Core(TM) i7-1360P', 'media', 'none', 2],
    ['13th Gen Intel(R) Core(TM) i7-1360P', 'dev', 'local', 1],
  ])('%s / %s / AI %s -> age level %i (as v3 computed it)', (name, profile, ai, level) => {
    expect(cpuFitness(identifyCpu(name), profile, ai)).toMatchObject({ status: 'ok', age: { level } });
  });
});
