import { describe, expect, it } from 'vitest';
import { cpuFitness } from './cpu-fitness.ts';
import { identifyCpu } from './cpu-generation.ts';
import { junk, rng } from '../../tests/helpers/fuzz.ts';

const fit = (name: string, profile: string, ai = 'none') => cpuFitness(identifyCpu(name), profile, ai);

describe('two axes, the weaker one decides and is named', () => {
  it('recent budget chip: age is fine, tier is the limit (SPEC-CPU-DATABASE section 3 example)', () => {
    const r = fit('Intel(R) Pentium(R) Silver N6000 @ 1.10GHz', 'dev');
    expect(r).toMatchObject({ status: 'ok', level: 0, limitedBy: 'tier', age: { level: 1 }, tier: { level: 0 } });
  });

  it('older mainstream chip: tier is fine, age is the limit', () => {
    const r = fit('Intel(R) Core(TM) i7-8550U CPU @ 1.80GHz', 'dev');
    expect(r).toMatchObject({ status: 'ok', level: 0, limitedBy: 'age', tier: { level: 2 } });
  });

  it('both short', () => {
    const r = fit('Intel(R) Celeron(R) N4000 CPU @ 1.10GHz', 'media');
    expect(r).toMatchObject({ status: 'ok', level: 0, limitedBy: 'both' });
  });

  it('nothing limits a good fit', () => {
    expect(fit('Intel(R) Core(TM) Ultra 9 285H', 'gaming')).toMatchObject({ level: 2, limitedBy: 'none' });
  });

  it('a budget chip is fine for office and general use', () => {
    expect(fit('Intel(R) N100', 'general')).toMatchObject({ level: 2 });
    expect(fit('Intel(R) N100', 'office')).toMatchObject({ level: 1, limitedBy: 'tier' });
  });

  it('the AI usage raises the age bar, never lowers it', () => {
    const office = fit('AMD Ryzen 7 4700U with Radeon Graphics', 'office', 'none');
    const local = fit('AMD Ryzen 7 4700U with Radeon Graphics', 'office', 'local');
    expect(office).toMatchObject({ age: { level: 2 } });
    expect(local).toMatchObject({ age: { level: 0, floor: { reference: 'intel-alder-lake' } } });
  });

  it('reports the named reference architecture, not a bare year', () => {
    const r = fit('AMD Ryzen 7 4700U with Radeon Graphics', 'dev');
    expect(r).toMatchObject({ age: { floor: { key: 'comet-lake-u', reference: 'intel-comet-lake-u', date: '2019-07' } } });
  });
});

describe('unknown, never guessed', () => {
  it('unidentified CPU', () => {
    expect(fit('Some Future CPU 2030', 'office')).toEqual({ status: 'unknown', reason: 'cpu_unknown' });
  });
  it('unknown profile or AI usage', () => {
    expect(fit('Intel(R) N100', 'astronaut')).toEqual({ status: 'unknown', reason: 'unknown_profile' });
    expect(fit('Intel(R) N100', 'office', 'telepathy')).toEqual({ status: 'unknown', reason: 'unknown_ai_usage' });
  });
  it('prototype keys are not profiles', () => {
    expect(fit('Intel(R) N100', '__proto__').status).toBe('unknown');
    expect(fit('Intel(R) N100', 'office', 'constructor').status).toBe('unknown');
  });
  it('never throws (fuzz)', () => {
    const r = rng(5);
    for (let i = 0; i < 1000; i++) {
      const out = cpuFitness(junk(r) as never, junk(r) as never, junk(r) as never);
      expect(['ok', 'unknown']).toContain(out.status);
    }
  });
});
