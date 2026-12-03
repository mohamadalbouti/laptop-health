// Diagnostics tab (SPEC-WINDOWS-V1 §6, ADR 0010).
//
// One row per data field: path, source, status, value summary. Counters
// per status, the duration of each collection stage, normalizer repairs
// and engine section errors. This is what turns "the feature doesn't work"
// into an actionable report.
//
// Values are summarized, never dumped: a list shows its item count, a
// string is safeText'd, truncated and redacted. The copied report is
// redacted (user name from paths, IPs) and has no process names or paths.
// Pure, never throws.

import { FIELD_STATUSES, type FieldStatus } from '../../schema/src/field.ts';
import { LH_ELEVATED, Snapshot } from '../../schema/src/snapshot.ts';
import { at, finite, isObj, listField, own, type Msg } from './fields.ts';
import type { NormalizeIssue, SnapshotResult } from './normalize.ts';
import { redactText } from './redact.ts';
import { safeText } from './safe-text.ts';

export type ValueSummary =
  | { kind: 'none' }
  | { kind: 'list'; count: number }
  | { kind: 'value'; text: string };

export interface DiagRow {
  path: string;
  source: string;
  status: FieldStatus;
  value: ValueSummary;
  elevated: boolean;
}

export interface DerivedRow {
  key: string;
  source: string;
  status: 'ok' | 'needs_admin' | 'unavailable' | 'parse_failed' | 'unknown' | 'error';
  value: ValueSummary;
}

export interface Diagnostics {
  status: 'ok';
  rows: DiagRow[];
  derived: DerivedRow[];
  counts: Record<FieldStatus, number>;
  stages: Array<{ stage: string; ms: number }>;
  stagesStatus: FieldStatus;
  totalMs: number | null;
  collector: { name: string; version: string; elevated: boolean | null };
  schema: SnapshotResult['schema'];
  issues: Array<{ path: string; code: NormalizeIssue['code']; detail: string }>;
  sectionErrors: string[];
  notes: Msg[];
}

const STATUS_SET = new Set<string>(FIELD_STATUSES);
const MAX_ROWS = 2000;
const VALUE_LIMIT = 80;

const isField = (v: unknown): v is { value: unknown; status: FieldStatus; source: string } =>
  isObj(v) && typeof v.status === 'string' && STATUS_SET.has(v.status) && typeof v.source === 'string' && 'value' in v;

/** One decimal at most. A small value never becomes a zero it is not. */
function shortNumber(n: number): string {
  if (!Number.isFinite(n) || Number.isInteger(n)) return String(n);
  const r = Math.round(n * 10) / 10;
  if (r !== 0) return String(r);
  return n > 0 ? '<0.1' : '>-0.1';
}

function summarize(value: unknown): ValueSummary {
  if (value === null || value === undefined) return { kind: 'none' };
  if (Array.isArray(value)) return { kind: 'list', count: value.length };
  if (typeof value === 'string') return { kind: 'value', text: redactText(safeText(value.trim(), VALUE_LIMIT)).trim() };
  if (typeof value === 'number') return { kind: 'value', text: shortNumber(value) };
  if (typeof value === 'boolean') return { kind: 'value', text: String(value) };
  return { kind: 'value', text: '{…}' };
}

/** "disks[0].wearPct" and the schema's "disks.value[].wearPct" both become "disks[].wearPct". */
const genericPath = (p: string) => p.replace(/\[\d+\]/g, '[]').replace(/\.value\[\]/g, '[]');

/** Paths of elevated fields, from the schema markers (e.g. "tpm.present", "disks[].wearPct"). */
function elevatedPaths(): Set<string> {
  const out = new Set<string>();
  const walk = (schema: unknown, path: string, depth: number) => {
    if (!isObj(schema) || depth > 12) return;
    if (schema[LH_ELEVATED] === true) out.add(genericPath(path));
    const props = own(schema, 'properties');
    if (isObj(props)) for (const [k, v] of Object.entries(props)) walk(v, path ? `${path}.${k}` : k, depth + 1);
    const items = own(schema, 'items');
    if (items) walk(items, `${path}[]`, depth + 1);
    const anyOf = own(schema, 'anyOf');
    if (Array.isArray(anyOf)) anyOf.forEach((s) => walk(s, path, depth + 1));
  };
  walk(Snapshot, '', 0);
  return out;
}
const ELEVATED = elevatedPaths();

function collectRows(snapshot: unknown): DiagRow[] {
  const rows: DiagRow[] = [];
  const walk = (node: unknown, path: string, depth: number) => {
    if (rows.length >= MAX_ROWS || depth > 12) return;
    if (isField(node)) {
      rows.push({
        path,
        source: safeText(node.source, 80),
        status: node.status,
        value: summarize(node.value),
        elevated: ELEVATED.has(genericPath(path)),
      });
      // Fields inside list items (disks[0].wearPct) are rows of their own;
      // process/connection lists are summarized by count only.
      if (Array.isArray(node.value) && !/^sample\.|^autostart\./.test(path)) {
        node.value.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
      }
      return;
    }
    if (isObj(node)) for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k, depth + 1);
  };
  walk(snapshot, '', 0);
  return rows;
}

export function diagnostics(
  normalized: SnapshotResult,
  derived: DerivedRow[] = [],
  sectionErrors: string[] = [],
): Diagnostics {
  const counts = Object.fromEntries(FIELD_STATUSES.map((s) => [s, 0])) as Record<FieldStatus, number>;
  let rows: DiagRow[] = [];
  let stages: Array<{ stage: string; ms: number }> = [];
  let stagesStatus: FieldStatus = 'unknown';
  const s = normalized?.snapshot as unknown;
  try {
    rows = collectRows(s);
    for (const r of rows) counts[r.status]++;
    const st = listField(at(s, 'collector', 'stageTimings'));
    stagesStatus = st.status;
    if (st.status === 'ok') {
      stages = st.value.flatMap((x) => {
        const ms = finite(own(x, 'ms'));
        return ms === null ? [] : [{ stage: safeText(own(x, 'stage'), 60), ms: Math.round(ms) }];
      });
    }
  } catch {
    sectionErrors = [...sectionErrors, 'diagnostics.rows'];
  }

  let issues: Diagnostics['issues'];
  try {
    issues = (Array.isArray(normalized?.issues) ? normalized.issues : []).slice(0, 500).map((i) => ({
      path: safeText(i.path, 200),
      code: i.code,
      detail: redactText(safeText(i.detail, 200)),
    }));
  } catch {
    issues = [];
  }

  const elevated = at(s, 'collector', 'elevated');
  const notes: Msg[] = [];
  if (counts.needs_admin > 0) notes.push({ key: 'diag.note.needs_admin', params: { count: counts.needs_admin } });
  if (counts.parse_failed > 0) notes.push({ key: 'diag.note.parse_failed', params: { count: counts.parse_failed } });

  return {
    status: 'ok',
    rows,
    derived,
    counts,
    stages,
    stagesStatus,
    totalMs: stages.length ? stages.reduce((a, b) => a + b.ms, 0) : null,
    collector: {
      name: safeText(at(s, 'collector', 'name'), 60),
      version: safeText(at(s, 'collector', 'version'), 40),
      elevated: typeof elevated === 'boolean' ? elevated : null,
    },
    schema: normalized?.schema ?? { received: null, supported: 0, compatibility: 'unknown' },
    issues,
    sectionErrors,
    notes,
  };
}

/** Translator the UI passes in; the engine never holds display text. */
export type Translate = (key: string, params?: Record<string, string | number>) => string;

const valueText = (v: ValueSummary, t: Translate): string =>
  v.kind === 'none' ? '' : v.kind === 'list' ? t('diag.value.items', { count: v.count }) : v.text.trim();

/**
 * Plain-text report for the "copy diagnostics report" button. Redacted:
 * built only from summarized rows (no process names, paths or addresses)
 * and passed through redactText once more as a final guard.
 * `appVersion` is SpecFit's own version, which the snapshot does not hold.
 */
export function diagnosticsReport(d: Diagnostics, t: Translate, appVersion: string): string {
  try {
    const lines: string[] = [];
    lines.push(t('diag.report.title'));
    lines.push(`${t('diag.report.app')}: ${safeText(appVersion, 40)}`);
    lines.push(`${t('diag.report.collector')}: ${d.collector.name} ${d.collector.version}`);
    lines.push(`${t('diag.report.schema')}: ${d.schema.received ?? '-'} / ${d.schema.supported} (${d.schema.compatibility})`);
    lines.push(
      `${t('diag.report.counts')}: ` + FIELD_STATUSES.map((s) => `${t(`diag.status.${s}`)} ${d.counts[s]}`).join(', '),
    );
    lines.push('');
    lines.push(`${t('diag.report.stages')}:`);
    for (const s of d.stages) lines.push(`  ${s.stage}: ${s.ms} ms`);
    lines.push('');
    lines.push(`${t('diag.report.fields')}:`);
    for (const r of d.rows) lines.push(`  ${r.path} | ${r.source} | ${r.status} | ${valueText(r.value, t)}`);
    if (d.derived.length) {
      lines.push('');
      lines.push(`${t('diag.report.derived')}:`);
      for (const r of d.derived) lines.push(`  ${r.key} | ${r.source} | ${r.status} | ${valueText(r.value, t)}`);
    }
    if (d.issues.length) {
      lines.push('');
      lines.push(`${t('diag.report.issues')}:`);
      for (const i of d.issues) lines.push(`  ${i.path} | ${i.code} | ${i.detail}`);
    }
    if (d.sectionErrors.length) {
      lines.push('');
      lines.push(`${t('diag.report.section_errors')}: ${d.sectionErrors.join(', ')}`);
    }
    return redactText(lines.join('\n'));
  } catch {
    return '';
  }
}
