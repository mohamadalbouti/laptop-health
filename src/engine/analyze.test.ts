import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyze, evaluate, prepare, type Analysis, type Section, type SectionError } from './analyze.ts';
import { AI_KEYS, PROFILE_KEYS } from './verdict.ts';
import { diagnosticsReport } from './diagnostics.ts';
import { scoreAll } from './risk-score.ts';
import { FIXTURE_NAMES, rawFixture } from '../../tests/helpers/fixtures.ts';
import { junk, mutate, rng } from '../../tests/helpers/fuzz.ts';

/** A small, reviewable projection of the analysis for golden files. */
function golden(a: Analysis) {
  const ok = <T,>(s: Section<T>): Exclude<T, SectionError> | null =>
    (s as { status?: unknown }).status === 'error' ? null : (s as Exclude<T, SectionError>);
  const age = ok(a.age);
  const ai = ok(a.ai);
  const risk = ok(a.risk);
  const v = ok(a.verdict);
  const reco = ok(a.recommendations);
  const diag = ok(a.diagnostics);
  return {
    now: a.now,
    sectionErrors: a.sectionErrors,
    age: age && (age.status === 'ok' ? { date: age.date, basis: age.basis, confidence: age.confidence } : { status: age.status, raw: age.rawCpuName }),
    ai:
      ai && ai.status === 'ok'
        ? { tiers: ai.tiers.map((t) => `${t.key}:${t.status}:${t.level}`), memory: ai.modelMemory, copilotPlus: ai.npu.copilotPlus }
        : ai,
    risk:
      risk && risk.status === 'ok'
        ? {
            banner: risk.banner,
            flagged: risk.flagged.map((p) => ({
              pid: p.pid,
              name: p.name.slice(0, 40),
              level: p.level,
              score: p.score,
              hits: Object.entries(p.indicators).filter(([, i]) => i.status === 'hit').map(([k]) => k),
            })),
            persistence: risk.persistence.map((x) => `${x.kind}:${x.status}:${[...x.matched, ...x.dropped].join('+')}`),
            excluded: Object.entries(risk.coverage).filter(([, c]) => c.excluded > 0).map(([k, c]) => `${k}:${c.excluded}`),
            locationBasis: risk.locationBasis,
            coverage: risk.coverageMessages.lifetimeCpu,
            // Every scanned process, flagged or not: name:status:pct (or :reason).
            // A fixture whose lifetime CPU is never computed shows up here.
            lifetimeCpu: scoreAll(a.normalized.snapshot).map((p) => {
              const i = p.indicators.lifetimeCpu;
              return `${p.name.slice(0, 40)}:${i.status}:${String(i.detail?.pct ?? i.detail?.reason ?? '')}`;
            }),
            limitedWithoutAdmin: risk.limitedWithoutAdmin,
          }
        : risk,
    verdict:
      v && v.status === 'ok'
        ? { label: v.label, scorePct: v.scorePct, rows: v.rows.map((r) => `${r.key}:${r.status}:${r.level}`), issues: v.issues.map((i) => i.key) }
        : v,
    reco: reco && reco.status === 'ok' ? { inside: reco.inside.map((m) => m.key), ceiling: reco.ceiling.level, tier: reco.recommendedTier } : reco,
    diagnostics: diag && { counts: diag.counts, issues: diag.issues.length },
  };
}

describe('golden: every fixture, dev + cloud', () => {
  for (const name of FIXTURE_NAMES) {
    it(name, async () => {
      const a = analyze(rawFixture(name), { profile: 'dev', aiUsage: 'cloud' });
      expect(a.sectionErrors).toEqual([]);
      await expect(`${JSON.stringify(golden(a), null, 2)}\n`).toMatchFileSnapshot(`../../fixtures/golden/${name}.json`);
    });
  }
});

describe('the two real devices of the user', () => {
  it('4700U: 2020-01 from the CPU, integrated memory estimate, nothing flagged', () => {
    const a = analyze(rawFixture('real-ryzen-4700u'));
    expect(a.age).toMatchObject({ status: 'ok', date: '2020-01', basis: 'cpu' });
    expect(a.risk).toMatchObject({ status: 'ok', flagged: [] });
  });
  it('1360P: 2023-01', () => {
    expect(analyze(rawFixture('synth-i7-1360p')).age).toMatchObject({ status: 'ok', date: '2023-01' });
  });
});

describe('no empty tab', () => {
  it('no-admin and corrupt-field fixtures produce every section', () => {
    for (const name of ['synth-no-admin', 'synth-corrupt-field']) {
      const a = analyze(rawFixture(name));
      for (const k of ['facts', 'age', 'ai', 'risk', 'diagnostics', 'verdict', 'recommendations'] as const) {
        expect((a[k] as { status?: string }).status, `${name}.${k}`).not.toBe('error');
      }
    }
  });

  it('switching work type re-evaluates without re-preparing', () => {
    const p = prepare(rawFixture('synth-i7-1360p'));
    const office = evaluate(p, 'office', 'none');
    const datasci = evaluate(p, 'datasci', 'local');
    expect(office.verdict).toMatchObject({ status: 'ok', label: 'fit' });
    expect(datasci.verdict).toMatchObject({ status: 'ok' });
    expect((datasci.verdict as { label: string }).label).not.toBe('fit');
  });

  it('now comes from collectedAt, not the clock', () => {
    expect(analyze(rawFixture('synth-i7-1360p')).now).toBe('2026-06');
  });
});

describe('never throws', () => {
  it('fuzz: junk payloads and mutated fixtures, every profile', () => {
    const r = rng(81);
    for (let i = 0; i < 200; i++) {
      const a = analyze(junk(r), { profile: PROFILE_KEYS[i % PROFILE_KEYS.length]!, aiUsage: AI_KEYS[i % AI_KEYS.length]! });
      expect(a.diagnostics).toBeDefined();
    }
    for (const name of FIXTURE_NAMES) {
      const base = rawFixture(name);
      for (let i = 0; i < 40; i++) {
        const a = analyze(mutate(base, r), { profile: 'virt_lab', aiUsage: 'local' });
        expect(a.sectionErrors).toEqual([]);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Every message key the engine can emit exists in both languages (ADR 0010).

type Tree = { [k: string]: string | Tree };
const flatten = (t: Tree, p = ''): string[] =>
  Object.entries(t).flatMap(([k, v]) => (typeof v === 'string' ? [`${p}${k}`] : flatten(v, `${p}${k}.`)));
const EN = new Set(flatten(JSON.parse(readFileSync('src/locales/en.json', 'utf8')) as Tree));
const AR = new Set(flatten(JSON.parse(readFileSync('src/locales/ar.json', 'utf8')) as Tree));

function collectKeys(v: unknown, into: Set<string>, depth = 0): void {
  if (depth > 20 || v === null || typeof v !== 'object') return;
  if (Array.isArray(v)) return v.forEach((x) => collectKeys(x, into, depth + 1));
  const o = v as Record<string, unknown>;
  if (typeof o.key === 'string' && /^(ai|risk|verdict|reco|diag)\./.test(o.key)) into.add(o.key);
  for (const x of Object.values(o)) collectKeys(x, into, depth + 1);
}

describe('message keys', () => {
  it('every emitted key exists in en.json and ar.json', () => {
    const keys = new Set<string>();
    for (const name of FIXTURE_NAMES) {
      const p = prepare(rawFixture(name));
      collectKeys(p, keys);
      for (const profile of PROFILE_KEYS) for (const ai of AI_KEYS) collectKeys(evaluate(p, profile, ai), keys);
      if (p.diagnostics.status === 'ok') diagnosticsReport(p.diagnostics, (k) => (keys.add(k), k), '1.0.0');
    }
    expect(keys.size).toBeGreaterThan(40);
    const missing = [...keys].filter((k) => !EN.has(k) || !AR.has(k));
    expect(missing).toEqual([]);
  });

  it('data-driven keys used by the UI exist: tiers, GPU kinds, model sizes', async () => {
    const tiers = (await import('../data/buy-tiers.json', { with: { type: 'json' } })).default;
    const need = [
      ...tiers.tiers.flatMap((t) => [`reco.tier.${t.key}.fit`, `reco.gpu.${t.gpu}`]),
      ...['b1_3', 'b7_8', 'b13_14', 'b20_30', 'b70_plus'].map((k) => `ai.model_size.${k}`),
    ];
    expect(need.filter((k) => !EN.has(k) || !AR.has(k))).toEqual([]);
  });
});
