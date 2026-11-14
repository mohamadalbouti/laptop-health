// The engine's single entry point (ADR 0010).
//
//   collector JSON -> normalize -> sections -> results JSON -> UI
//
// prepare() does everything that does not depend on the user's choices;
// evaluate() runs the work-type verdict and recommendations, so switching
// the work type or AI usage recomputes instantly without re-analyzing.
// Every section runs in its own boundary: one failing section returns
// { status: 'error' } and the rest are complete (SPEC-WINDOWS-V1 §5.3-A).
// `now` is the snapshot's collectedAt, never the clock. Pure, never throws.

import { aiReadiness, type AiReadiness } from './ai-readiness.ts';
import { diagnostics, type DerivedRow, type Diagnostics } from './diagnostics.ts';
import { at, toMonths } from './fields.ts';
import { hardwareFacts, type HardwareFacts } from './hardware-facts.ts';
import { normalizeSnapshot, type SnapshotResult } from './normalize.ts';
import { platformAge, type PlatformAge } from './platform-age.ts';
import { recommendations, type Recommendations } from './recommendations.ts';
import { riskReport, type RiskReport } from './risk-score.ts';
import { verdict, type Verdict } from './verdict.ts';

export type SectionError = { status: 'error'; section: string };
export type Section<T> = T | SectionError;

export interface Prepared {
  normalized: SnapshotResult;
  /** YYYY-MM of the snapshot, or null when collectedAt is unreadable. */
  now: string | null;
  facts: Section<HardwareFacts>;
  age: Section<PlatformAge>;
  ai: Section<AiReadiness>;
  risk: Section<RiskReport>;
  diagnostics: Section<Diagnostics>;
  sectionErrors: string[];
}

export interface Evaluated {
  profile: string;
  aiUsage: string;
  verdict: Section<Verdict>;
  recommendations: Section<Recommendations>;
}

export type Analysis = Prepared & Evaluated;

export const DEFAULT_PROFILE = 'office';
export const DEFAULT_AI_USAGE = 'cloud';

const isError = (v: unknown): v is SectionError =>
  v !== null && typeof v === 'object' && (v as { status?: unknown }).status === 'error';

function section<T>(name: string, errors: string[], f: () => T): Section<T> {
  try {
    return f();
  } catch {
    errors.push(name);
    return { status: 'error', section: name };
  }
}

const UNKNOWN_AGE: PlatformAge = {
  status: 'unknown',
  ageMonths: null,
  cpu: { status: 'unknown', raw: '', clean: '', reason: 'internal_error' },
  rawCpuName: '',
  biosDate: null,
  installDate: null,
};

function derivedRows(p: Omit<Prepared, 'diagnostics'>): DerivedRow[] {
  const rows: DerivedRow[] = [];
  const age = p.age;
  if (isError(age)) rows.push({ key: 'platform_age', source: 'engine', status: 'error', value: { kind: 'none' } });
  else {
    const cpu = age.cpu;
    rows.push(
      cpu.status === 'ok'
        ? { key: 'cpu_release', source: `cpu_database:${cpu.matchedBy}`, status: 'ok', value: { kind: 'value', text: `${cpu.record.codename} ${cpu.effectiveDate}` } }
        : { key: 'cpu_release', source: 'cpu_database', status: 'unknown', value: { kind: 'value', text: cpu.raw } },
    );
    rows.push(
      age.status === 'ok'
        ? { key: 'platform_age', source: age.basis, status: 'ok', value: { kind: 'value', text: `${age.date} (${age.confidence})` } }
        : { key: 'platform_age', source: 'chain', status: 'unknown', value: { kind: 'none' } },
    );
  }
  const risk = p.risk;
  if (isError(risk) || risk.status !== 'ok') {
    rows.push({ key: 'pool_port_check', source: 'tcp_table', status: 'error', value: { kind: 'none' } });
  } else {
    const c = risk.coverage.poolPort;
    rows.push({
      key: 'pool_port_check',
      source: 'tcp_table',
      status: c.evaluated > 0 ? 'ok' : c.needsAdmin > 0 ? 'needs_admin' : 'unavailable',
      value: { kind: 'value', text: String(risk.counts.poolPort) },
    });
    // ADR 0012: the location judgment is the kernel's answer when the
    // collector sent one, the old folder-name list otherwise. Visible here.
    const b = risk.locationBasis;
    rows.push({
      key: 'writable_location',
      source: b.nameList === 0 ? 'kernel_probe' : b.kernelProbe === 0 ? 'name_list' : 'kernel_probe+name_list',
      status: b.kernelProbe + b.nameList > 0 ? 'ok' : 'unavailable',
      value: { kind: 'value', text: `${b.kernelProbe}/${b.nameList}` },
    });
    rows.push({
      key: 'lifetime_cpu',
      source: 'process_times',
      status: risk.coverage.lifetimeCpu.evaluated > 0 ? 'ok' : risk.coverage.lifetimeCpu.needsAdmin > 0 ? 'needs_admin' : 'unavailable',
      value: { kind: 'value', text: `${risk.coverage.lifetimeCpu.evaluated}/${risk.scanned}` },
    });
  }
  return rows;
}

export function prepare(raw: unknown): Prepared {
  const errors: string[] = [];
  const normalized = normalizeSnapshot(raw); // never throws (normalize.test.ts)
  const s = normalized.snapshot;

  const collectedAt = at(s, 'collectedAt');
  const now = typeof collectedAt === 'string' && toMonths(collectedAt) !== null ? collectedAt.slice(0, 7) : null;

  const facts = section('facts', errors, () => hardwareFacts(s));
  const age = section('age', errors, () => platformAge(s, now ?? ''));
  const ai = section('ai', errors, () => {
    if (isError(facts)) throw new Error('facts unavailable');
    return aiReadiness(facts);
  });
  const risk = section('risk', errors, () => riskReport(s));

  const partial = { normalized, now, facts, age, ai, risk, sectionErrors: errors };
  const diag = section('diagnostics', errors, () => diagnostics(normalized, derivedRows(partial), [...errors]));
  return { ...partial, diagnostics: diag, sectionErrors: errors };
}

export function evaluate(p: Prepared, profile: string, aiUsage: string): Evaluated {
  const errors: string[] = [];
  const v = section('verdict', errors, () => {
    if (isError(p.facts)) throw new Error('facts unavailable');
    return verdict(p.facts, profile, aiUsage);
  });
  const reco = section('recommendations', errors, () => {
    if (isError(p.facts)) throw new Error('facts unavailable');
    const age = isError(p.age) ? UNKNOWN_AGE : p.age;
    const verdictValue = isError(v) ? verdict(p.facts, '', '') : v;
    const nowYear = p.now ? Number(p.now.slice(0, 4)) : null;
    return recommendations(p.facts, age, verdictValue, profile, aiUsage, nowYear);
  });
  return { profile, aiUsage, verdict: v, recommendations: reco };
}

export function analyze(raw: unknown, opts: { profile?: string; aiUsage?: string } = {}): Analysis {
  const p = prepare(raw);
  return { ...p, ...evaluate(p, opts.profile ?? DEFAULT_PROFILE, opts.aiUsage ?? DEFAULT_AI_USAGE) };
}
