import { describe, expect, it } from 'vitest';
import { ALL_RECORDS, cleanCpuName, effectiveCpuDate, identifyCpu, type CpuIdentity } from './cpu-generation.ts';
import { CH } from '../../tests/helpers/chars.ts';
import { junk, rng } from '../../tests/helpers/fuzz.ts';

const ok = (name: unknown) => {
  const r = identifyCpu(name);
  if (r.status !== 'ok') throw new Error(`expected a match for ${JSON.stringify(name)}, got ${r.reason}`);
  return r;
};

describe("the user's machines come first", () => {
  it('AMD Ryzen 7 4700U -> Renoir 2020-01', () => {
    const r = ok('AMD Ryzen 7 4700U with Radeon Graphics');
    expect(r.record.codename).toBe('Renoir');
    expect(r.record.launchDate).toBe('2020-01');
    expect(r.effectiveDate).toBe('2020-01');
    expect(r.dateBasis).toBe('launchDate');
    expect(r.tier).toBe('mainstream');
  });

  it('Intel Core i7-1360P -> Raptor Lake 2023-01', () => {
    const r = ok('13th Gen Intel(R) Core(TM) i7-1360P');
    expect(r.record.codename).toBe('Raptor Lake');
    expect(r.effectiveDate).toBe('2023-01');
    expect(r.tier).toBe('mainstream');
  });
});

describe('SPEC-CPU-DATABASE section 10: mandatory positive cases', () => {
  it('Pentium Silver N6000 -> 2021-01, budget', () => {
    const r = ok('Intel(R) Pentium(R) Silver N6000 @ 1.10GHz');
    expect([r.effectiveDate, r.tier]).toEqual(['2021-01', 'budget']);
  });

  it('Intel N100 -> 2023-01, budget', () => {
    const r = ok('Intel(R) N100');
    expect([r.effectiveDate, r.tier]).toEqual(['2023-01', 'budget']);
  });

  it('Ryzen 7 7730U -> launch 2023, architecture 2021, rebadge note, judged by architecture', () => {
    const r = ok('AMD Ryzen 7 7730U with Radeon Graphics');
    expect(r.matchedBy).toBe('override');
    expect(r.record.launchDate).toBe('2023-01');
    expect(r.record.architectureDate).toBe('2021-01');
    expect(r.record.notes).toContain('rebadged_older_architecture');
    expect(r.effectiveDate).toBe('2021-01');
    expect(r.dateBasis).toBe('architectureDate');
    expect(r.rebadged).toBe(true);
  });

  it('Ryzen AI 9 HX 370 -> 2024-06', () => {
    expect(ok('AMD Ryzen AI 9 HX 370 w/ Radeon 890M').effectiveDate).toBe('2024-06');
  });

  it('Ryzen AI 7 350 -> 2025-01 (same AI 300 brand, different family)', () => {
    const r = ok('AMD Ryzen AI 7 350 w/ Radeon 860M');
    expect(r.effectiveDate).toBe('2025-01');
    expect(r.record.codename).toBe('Krackan Point');
  });

  it('Ryzen AI Max+ 395 -> 2025-01, unified memory', () => {
    const r = ok('AMD RYZEN AI MAX+ 395 w/ Radeon 8060S');
    expect(r.effectiveDate).toBe('2025-01');
    expect(r.record.unifiedMemory).toBe(true);
  });

  it('Core Ultra 7 258V -> 2024-09, soldered, NPU 47 (Intel ARK; the spec said 48, the source wins)', () => {
    const r = ok('Intel(R) Core(TM) Ultra 7 258V');
    expect(r.effectiveDate).toBe('2024-09');
    expect(r.record.memorySoldered).toBe(true);
    expect(r.record.npuTops).toBe(47);
  });

  it('Core Ultra 9 285H -> 2025-01, NPU 13', () => {
    const r = ok('Intel(R) Core(TM) Ultra 9 285H');
    expect([r.effectiveDate, r.record.npuTops]).toEqual(['2025-01', 13]);
  });

  it('Snapdragon X Elite -> announced 2023-10, judged by availability 2024-06, ARM warning', () => {
    const r = ok('Snapdragon(R) X Elite - X1E78100 - Qualcomm(R) Oryon(TM) CPU');
    expect(r.record.launchDate).toBe('2023-10');
    expect(r.record.availabilityDate).toBe('2024-06');
    expect(r.effectiveDate).toBe('2024-06');
    expect(r.dateBasis).toBe('availabilityDate');
    expect(r.record.notes).toContain('arm_compatibility_warning');
  });
});

describe('SPEC-CPU-DATABASE section 10: mandatory negative cases', () => {
  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['نص عشوائي', 'no_match'],
    ['Intel Core i99-99999Z', 'no_match'],
    ['Some Future CPU 2030', 'no_match'],
  ])('%j -> unknown (%s)', (name, reason) => {
    const r = identifyCpu(name);
    expect(r).toMatchObject({ status: 'unknown', reason });
  });

  it('null / undefined / non-strings -> unknown, never a throw', () => {
    for (const v of [null, undefined, 42, {}, [], true]) {
      expect(identifyCpu(v).status).toBe('unknown');
    }
  });

  it('unknown keeps the raw name (sanitized) for the copy button', () => {
    const r = identifyCpu('Some Future CPU 2030');
    expect(r).toMatchObject({ status: 'unknown', raw: 'Some Future CPU 2030' });
  });
});

describe('section 6 coverage: every listed family has a record matching a real model', () => {
  it.each([
    ['Intel(R) Core(TM) i5-2410M CPU @ 2.30GHz', 'Sandy Bridge', '2011-01'],
    ['Intel(R) Core(TM) i7-3630QM CPU @ 2.40GHz', 'Ivy Bridge', '2012-04'],
    ['Intel(R) Core(TM) i7-4700HQ CPU @ 2.40GHz', 'Haswell', '2013-04'],
    ['Intel(R) Core(TM) i5-5200U CPU @ 2.20GHz', 'Broadwell', '2015-01'],
    ['Intel(R) Core(TM) i5-6200U CPU @ 2.30GHz', 'Skylake', '2015-07'],
    ['Intel(R) Core(TM) i7-7500U CPU @ 2.70GHz', 'Kaby Lake', '2016-07'],
    ['Intel(R) Core(TM) i7-7700HQ CPU @ 2.80GHz', 'Kaby Lake', '2017-01'],
    ['Intel(R) Core(TM) i7-8550U CPU @ 1.80GHz', 'Kaby Lake R', '2017-08'],
    ['Intel(R) Core(TM) i7-8750H CPU @ 2.20GHz', 'Coffee Lake', '2018-04'],
    ['Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz', 'Coffee Lake Refresh', '2019-04'],
    ['Intel(R) Core(TM) i7-1065G7 CPU @ 1.30GHz', 'Ice Lake', '2019-08'],
    ['Intel(R) Core(TM) i5-10210U CPU @ 1.60GHz', 'Comet Lake', '2019-07'],
    ['11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz', 'Tiger Lake', '2020-09'],
    ['12th Gen Intel(R) Core(TM) i7-12700H', 'Alder Lake', '2022-01'],
    ['13th Gen Intel(R) Core(TM) i7-13700H', 'Raptor Lake', '2023-01'],
    ['Intel(R) Core(TM) i9-14900HX', 'Raptor Lake Refresh', '2023-01'],
    ['Intel(R) Core(TM) Ultra 7 155H', 'Meteor Lake', '2023-12'],
    ['Intel(R) Core(TM) Ultra 5 226V', 'Lunar Lake', '2024-09'],
    ['Intel(R) Core(TM) Ultra 7 255H', 'Arrow Lake', '2025-01'],
    ['Intel(R) Core(TM) Ultra X9 388H', 'Panther Lake', '2026-01'],
    ['Intel(R) Celeron(R) N4000 CPU @ 1.10GHz', 'Gemini Lake', '2017-10'],
    ['Intel(R) Celeron(R) N4020 CPU @ 1.10GHz', 'Gemini Lake Refresh', '2017-10'],
    ['Intel(R) Celeron(R) N5100 @ 1.10GHz', 'Jasper Lake', '2021-01'],
    ['Intel(R) N200', 'Alder Lake-N', '2023-01'],
    ['Intel(R) N150', 'Twin Lake', '2023-01'],
    ['AMD Ryzen 5 2500U with Radeon Vega Mobile Gfx', 'Raven Ridge', '2017-10'],
    ['AMD Ryzen 5 3500U with Radeon Vega Mobile Gfx', 'Picasso', '2019-01'],
    ['AMD Ryzen 7 4800H with Radeon Graphics', 'Renoir', '2020-01'],
    ['AMD Ryzen 7 5800H with Radeon Graphics', 'Cezanne', '2021-01'],
    ['AMD Ryzen 5 5500U with Radeon Graphics', 'Lucienne', '2020-01'],
    ['AMD Ryzen 7 6800H with Radeon Graphics', 'Rembrandt', '2022-01'],
    ['AMD Ryzen 7 7840U w/ Radeon 780M Graphics', 'Phoenix', '2023-01'],
    ['AMD Ryzen 7 8845HS w/ Radeon 780M Graphics', 'Hawk Point', '2023-01'],
    ['AMD Ryzen AI 9 365 w/ Radeon 880M', 'Strix Point', '2024-06'],
    ['AMD Ryzen AI 5 340 w/ Radeon 840M', 'Krackan Point', '2025-01'],
    ['AMD Ryzen AI Max 385', 'Strix Halo', '2025-01'],
    ['AMD Ryzen AI 9 HX 470', 'Gorgon Point', '2024-06'],
    ['Snapdragon X Plus - X1P42100 - Qualcomm Oryon', 'Oryon (X1)', '2024-09'],
    ['Snapdragon X2 Elite Extreme X2E-96-100', 'Oryon Gen 3 (X2)', '2026-04'],
    ['Snapdragon X2 Plus', 'Oryon Gen 3 (X2)', '2026-01'],
  ])('%s -> %s, judged %s', (name, codename, date) => {
    const r = ok(name);
    expect(r.record.codename).toBe(codename);
    expect(r.effectiveDate).toBe(date);
  });
});

describe('rebadges and near-misses from section 7', () => {
  it.each([
    ['AMD Ryzen 5 7530U with Radeon Graphics', '2023-01', '2021-01'],
    ['AMD Ryzen 5 7430U with Radeon Graphics', '2023-10', '2021-01'],
    ['AMD Ryzen 7 7735HS with Radeon Graphics', '2023-01', '2022-01'],
    ['AMD Ryzen 5 7535HS with Radeon Graphics', '2023-01', '2022-01'],
    ['AMD Ryzen 7 5825U with Radeon Graphics', '2022-01', '2021-01'],
    ['AMD Ryzen 7 5700U with Radeon Graphics', '2021-01', '2020-01'],
    ['AMD Ryzen 3 5300U with Radeon Graphics', '2021-01', '2020-01'],
  ])('%s: launch %s, judged by architecture %s', (name, launch, arch) => {
    const r = ok(name);
    expect(r.record.launchDate).toBe(launch);
    expect(r.effectiveDate).toBe(arch);
    expect(r.rebadged).toBe(true);
  });

  it('7520U / 7320U are Mendocino: a new die, not a rebadge, with its own note', () => {
    for (const name of ['AMD Ryzen 5 7520U with Radeon Graphics', 'AMD Ryzen 3 7320U with Radeon Graphics']) {
      const r = ok(name);
      expect(r.record.codename).toBe('Mendocino');
      expect(r.rebadged).toBe(false);
      expect(r.record.notes).toContain('older_core_architecture');
      expect(r.record.notes).not.toContain('rebadged_older_architecture');
      expect(r.tier).toBe('entry');
    }
  });

  it('unverified rebadges (7435HS, 7235HS) are unknown, not guessed from the family', () => {
    expect(identifyCpu('AMD Ryzen 7 7435HS').status).toBe('unknown');
    expect(identifyCpu('AMD Ryzen 5 7235HS').status).toBe('unknown');
  });

  it('later sub-batches are left to the BIOS fallback instead of inheriting a wrong date', () => {
    expect(identifyCpu('Intel(R) Core(TM) i7-7660U CPU @ 2.50GHz').status).toBe('unknown');
    expect(identifyCpu('Intel(R) Core(TM) i7-8565U CPU @ 1.80GHz').status).toBe('unknown');
    expect(identifyCpu('Intel(R) Core(TM) i5-10310U CPU @ 1.70GHz').status).toBe('unknown');
  });

  it('Panther Lake has no availabilityDate: systems shipped the month it was unveiled', () => {
    const r = ok('Intel(R) Core(TM) Ultra X9 388H');
    expect(r.record.availabilityDate).toBeUndefined();
    expect(r.dateBasis).toBe('launchDate');
  });
});

describe('two independent axes: age and tier', () => {
  it('tier follows the model number where the family spans brands', () => {
    expect(ok('Intel(R) Core(TM) i3-1215U').tier).toBe('entry');
    expect(ok('12th Gen Intel(R) Core(TM) i7-12700H').tier).toBe('performance');
    expect(ok('12th Gen Intel(R) Core(TM) i9-12900HX').tier).toBe('high_end');
    expect(ok('AMD Ryzen 7 7840U w/ Radeon 780M Graphics').tier).toBe('mainstream');
    expect(ok('AMD Ryzen 7 7840HS w/ Radeon 780M Graphics').tier).toBe('performance');
    expect(ok('Intel(R) Core(TM) i3-N305').tier).toBe('budget');
  });

  it('a recent budget chip keeps its true date (v3 wrote 2014 for every Pentium)', () => {
    const r = ok('Intel(R) Pentium(R) Silver N6000 @ 1.10GHz');
    expect(r.effectiveDate).toBe('2021-01');
    expect(r.tier).toBe('budget');
  });
});

describe('effectiveCpuDate precedence (ADR 0005)', () => {
  const base = { launchDate: '2023-10' };
  it('architectureDate first', () => {
    expect(effectiveCpuDate({ ...base, availabilityDate: '2024-06', architectureDate: '2022-01' })).toEqual({
      date: '2022-01',
      basis: 'architectureDate',
    });
  });
  it('then availabilityDate', () => {
    expect(effectiveCpuDate({ ...base, availabilityDate: '2024-06' })).toEqual({ date: '2024-06', basis: 'availabilityDate' });
  });
  it('then launchDate', () => {
    expect(effectiveCpuDate(base)).toEqual({ date: '2023-10', basis: 'launchDate' });
  });
});

describe('name cleaning and hostile input', () => {
  it('removes trademarks, clock speed and the integrated GPU suffix', () => {
    expect(cleanCpuName('Intel(R) Core(TM) i7-8550U CPU @ 1.80GHz')).toBe('Intel Core i7-8550U');
    expect(cleanCpuName('AMD Ryzen 7 4700U with Radeon Graphics')).toBe('AMD Ryzen 7 4700U');
    expect(cleanCpuName('AMD Ryzen AI 9 HX 370 w/ Radeon 890M')).toBe('AMD Ryzen AI 9 HX 370');
  });

  it('bidi and invisible characters cannot hide or forge a match', () => {
    expect(ok(`AMD Ryzen 7 ${CH.ZWSP}4700U${CH.RLO}`).record.codename).toBe('Renoir');
    expect(identifyCpu(`<script>${CH.RLO}</script>`).status).toBe('unknown');
  });

  it('extra whitespace and odd casing still match', () => {
    expect(ok('  amd   ryzen 7   4700u  ').record.codename).toBe('Renoir');
  });

  it('never throws (fuzz)', () => {
    const r = rng(2026);
    for (let i = 0; i < 3000; i++) {
      const out: CpuIdentity = identifyCpu(junk(r));
      expect(['ok', 'unknown']).toContain(out.status);
    }
  });

  it('a 10,000-character name is handled quickly', () => {
    const t = performance.now();
    identifyCpu('Ryzen '.repeat(2000));
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe('database integrity', () => {
  it('every exampleModel resolves to its own record (families checked without overrides)', () => {
    for (const { layer, record } of ALL_RECORDS) {
      for (const ex of record.exampleModels) {
        const r = identifyCpu(ex, { skipOverrides: layer === 'family' });
        expect(r, `${record.id}: ${ex}`).toMatchObject({ status: 'ok', record: { id: record.id } });
      }
    }
  });
});
