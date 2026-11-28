// One history line per collection round (ADR 0007, ADR 0014 §B).
//
// Aggregate numbers only (0007 §6): no process name, no path, no address,
// no text. The counts are judgments, so the engine builds the record; the
// app's append_history command checks every value's range and rejects any
// other key (src-tauri/src/data.rs). Pure, never throws.

import type { Prepared } from './analyze.ts';
import { at, numField, toEpochMs } from './fields.ts';

export const HISTORY_SCHEMA_VERSION = 1;

export interface HistoryRecord {
  schemaVersion: number;
  collectedAtMs: number | null;
  /** 1 when the round ran with the elevated helper (Unlock). */
  elevated: 0 | 1;
  ramUsedPct: number | null;
  cpuLoadPct: number | null;
  diskBusyPct: number | null;
  batteryHealthPct: number | null;
  uptimeHours: number | null;
  processes: number | null;
  review: number;
  strong: number;
  poolPort: number;
  needsAdminFields: number;
}

const isError = (v: unknown): boolean =>
  v !== null && typeof v === 'object' && (v as { status?: unknown }).status === 'error';

/** A number inside [lo, hi], rounded to one decimal, else null. */
function bounded(v: number | null, lo: number, hi: number): number | null {
  if (v === null || !Number.isFinite(v) || v < lo || v > hi) return null;
  return Math.round(v * 10) / 10;
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : 0;
}

/** The history line for a prepared snapshot. */
export function historyRecord(p: Prepared, elevated: boolean): HistoryRecord {
  const s = p.normalized.snapshot as unknown;
  const ms = toEpochMs(at(s, 'collectedAt'));
  const facts = isError(p.facts) ? null : (p.facts as Exclude<Prepared['facts'], { status: 'error' }>);
  const risk = isError(p.risk) ? null : (p.risk as Exclude<Prepared['risk'], { status: 'error' }>);
  const diag = isError(p.diagnostics) ? null : (p.diagnostics as Exclude<Prepared['diagnostics'], { status: 'error' }>);
  const num = (...path: string[]) => {
    const f = numField(at(s, ...path));
    return f.status === 'ok' ? f.value : null;
  };
  const ram = facts && facts.ramUsedPct.status === 'ok' ? facts.ramUsedPct.value : null;
  const battery = facts && facts.batteryHealthPct.status === 'ok' ? facts.batteryHealthPct.value : null;
  const riskOk = risk && risk.status === 'ok' ? risk : null;
  return {
    schemaVersion: HISTORY_SCHEMA_VERSION,
    collectedAtMs: ms !== null && ms >= 946_684_800_000 && ms <= 7_258_118_400_000 ? ms : null,
    elevated: elevated ? 1 : 0,
    ramUsedPct: bounded(ram, 0, 100),
    cpuLoadPct: bounded(num('cpu', 'loadPct'), 0, 100),
    diskBusyPct: bounded(num('perf', 'diskBusyPct'), 0, 100),
    batteryHealthPct: bounded(battery, 0, 200),
    uptimeHours: bounded(num('system', 'uptimeHours'), 0, 1_000_000),
    processes: riskOk ? count(riskOk.scanned) : null,
    review: riskOk ? count(riskOk.counts.review) : 0,
    strong: riskOk ? count(riskOk.counts.strong) : 0,
    poolPort: riskOk ? count(riskOk.counts.poolPort) : 0,
    needsAdminFields: diag && diag.status === 'ok' ? count(diag.counts.needs_admin) : 0,
  };
}
