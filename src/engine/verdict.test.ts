import { describe, expect, it } from 'vitest';
import { AI_KEYS, PROFILE_KEYS, verdict, type Verdict } from './verdict.ts';
import { hardwareFacts } from './hardware-facts.ts';
import { FIXTURE_NAMES, fixture } from '../../tests/helpers/fixtures.ts';
import { junk, mutate, rng } from '../../tests/helpers/fuzz.ts';

const v = (name: string, profile: string, ai = 'none') => verdict(hardwareFacts(fixture(name)), profile, ai);
const ok = (r: Verdict) => {
  if (r.status !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r;
};
const row = (r: Verdict, key: string) => r.rows.find((x) => x.key === key);

describe('the eight work types', () => {
  it('all eight exist and produce a verdict for a known machine', () => {
    expect(PROFILE_KEYS.sort()).toEqual(['datasci', 'design3d', 'dev', 'gaming', 'general', 'media', 'office', 'virt_lab']);
    for (const p of PROFILE_KEYS) for (const a of AI_KEYS) expect(v('synth-i7-1360p', p, a).status).toBe('ok');
  });
});

describe('verdicts', () => {
  it('2012 laptop for development: insufficient, CPU age and HDD named', () => {
    const r = ok(v('synth-2012-i7-3630qm', 'dev', 'cloud'));
    expect(r.label).toBe('insufficient');
    expect(r.issues.map((i) => i.key)).toEqual(
      expect.arrayContaining(['verdict.issue.cpu_age', 'verdict.issue.ram_below_min', 'verdict.issue.storage_hdd']),
    );
  });

  it('2025 Ryzen AI 7 350 with RTX 5060: fit for media', () => {
    const r = ok(v('synth-2025-ryzen-ai-7-350', 'media', 'cloud'));
    expect(r.label).toBe('fit');
    expect(row(r, 'gpu')).toMatchObject({ status: 'ok', level: 2, have: { kind: 'discrete', vramGB: 8 } });
  });

  it('general use on the 1360P is fit, office/cloud too', () => {
    expect(ok(v('synth-i7-1360p', 'general')).label).toBe('fit');
    expect(ok(v('synth-i7-1360p', 'office', 'cloud')).label).toBe('fit');
  });

  it('GPU and virtualization rows appear only when the work needs them', () => {
    expect(row(ok(v('synth-i7-1360p', 'office')), 'gpu')).toBeUndefined();
    expect(row(ok(v('synth-i7-1360p', 'gaming')), 'gpu')).toMatchObject({ level: 0 });
    expect(row(ok(v('synth-i7-1360p', 'virt_lab')), 'virtualization')).toMatchObject({ level: 2 });
    expect(row(ok(v('synth-i7-1360p', 'office')), 'virtualization')).toBeUndefined();
  });

  it('AI usage raises the memory requirement', () => {
    expect(row(ok(v('synth-i7-1360p', 'office', 'none')), 'ram')).toMatchObject({ need: { min: 8, good: 16 } });
    expect(row(ok(v('synth-i7-1360p', 'office', 'local')), 'ram')).toMatchObject({ need: { min: 32, good: 64 } });
    expect(row(ok(v('synth-i7-1360p', 'office', 'local')), 'ai_memory')).toBeDefined();
  });
});

describe('a verdict short of fit always says why', () => {
  it('borderline with every row at the minimum explains each row, not "no bottleneck"', () => {
    const r = ok(v('real-ryzen-4700u', 'dev', 'cloud'));
    expect(r.label).toBe('borderline');
    const keys = r.issues.map((i) => i.key);
    expect(keys).not.toContain('verdict.issue.none');
    expect(keys).toEqual([
      'verdict.issue.minimum.cpu_age',
      'verdict.issue.minimum.ram',
      'verdict.issue.minimum.threads',
      'verdict.issue.minimum.storage_size',
    ]);
    const ram = row(r, 'ram');
    expect(r.issues[1]?.params).toEqual(ram?.status === 'ok' ? { gb: ram.have.gb, ...ram.need } : null);
  });

  it('a row already explained is not explained twice', () => {
    const r = ok(v('real-ryzen-4700u', 'dev', 'cloud'));
    for (const k of new Set(r.issues.map((i) => i.key))) expect(r.issues.filter((i) => i.key === k)).toHaveLength(1);
  });

  it('fit keeps "no clear bottleneck"', () => {
    expect(ok(v('synth-i7-1360p', 'general')).issues.map((i) => i.key)).toEqual(['verdict.issue.none']);
  });

  it('every verdict below fit names at least one reason', () => {
    for (const name of FIXTURE_NAMES) {
      for (const p of PROFILE_KEYS) {
        for (const a of AI_KEYS) {
          const r = verdict(hardwareFacts(fixture(name)), p, a);
          if (r.status !== 'ok' || r.label === 'fit') continue;
          expect(r.issues.map((i) => i.key), `${name} ${p} ${a}`).not.toContain('verdict.issue.none');
        }
      }
    }
  });
});

describe('missing readings never move the score', () => {
  it('an unreadable row is listed but not scored', () => {
    const s = fixture('synth-i7-1360p');
    const base = ok(verdict(hardwareFacts(s), 'dev', 'none'));
    s.disks = { value: [], status: 'needs_admin', source: 't' };
    const r = ok(verdict(hardwareFacts(s), 'dev', 'none'));
    expect(row(r, 'storage_type')).toEqual({ key: 'storage_type', status: 'needs_admin', level: null, need: { fast: 1 } });
    const judgedBase = base.rows.filter((x) => x.status === 'ok' && !x.key.startsWith('storage'));
    const sum = judgedBase.reduce((a, x) => a + (x.level ?? 0), 0);
    expect(r.scorePct).toBe(Math.round((sum / (judgedBase.length * 2)) * 100));
  });

  it('unknown CPU and RAM: verdict is unknown, not a low score', () => {
    const s = fixture('synth-i7-1360p');
    s.cpu.name = { value: 'Some Future CPU 2030', status: 'ok', source: 't' };
    s.memory.modules = { value: [], status: 'unavailable', source: 't' };
    s.memory.totalVisibleBytes = { value: null, status: 'unavailable', source: 't' };
    expect(verdict(hardwareFacts(s), 'office', 'none')).toMatchObject({ status: 'unknown', reason: 'not_enough_data' });
  });

  it('unknown profile and AI usage are reported as such', () => {
    expect(v('synth-i7-1360p', 'pentest')).toMatchObject({ status: 'unknown', reason: 'unknown_profile' });
    expect(v('synth-i7-1360p', 'office', 'magic')).toMatchObject({ status: 'unknown', reason: 'unknown_ai_usage' });
    expect(v('synth-i7-1360p', '__proto__').status).toBe('unknown');
  });
});

describe('never throws', () => {
  it('fuzz', () => {
    const r = rng(41);
    for (let i = 0; i < 300; i++) {
      expect(['ok', 'unknown']).toContain(verdict(hardwareFacts(junk(r)), 'dev', 'cloud').status);
      expect(['ok', 'unknown']).toContain(verdict(junk(r) as never, junk(r) as never, junk(r) as never).status);
    }
    for (const name of FIXTURE_NAMES) {
      for (let i = 0; i < 30; i++) expect(() => verdict(hardwareFacts(mutate(fixture(name), r)), 'virt_lab', 'local')).not.toThrow();
    }
  });
});
