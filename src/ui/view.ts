// Reading the normalized snapshot for display. Arithmetic and unit
// conversion only: no threshold, no classification, no judgment (those
// are the engine's, CLAUDE.md). Pure, never throws on any input.

import { at, finite, isObj, own } from '../engine/fields.ts';
import { FIELD_STATUSES, type FieldStatus } from '../../schema/src/field.ts';

export type Shown = { status: 'ok'; value: unknown } | { status: Exclude<FieldStatus, 'ok'>; value: null };

const STATUS = new Set<string>(FIELD_STATUSES);

/** A schema field at a path; a missing or malformed one reads as unavailable. */
export function field(s: unknown, ...path: string[]): Shown {
  const f = at(s, ...path);
  const status = own(f, 'status');
  if (status === 'ok') return { status: 'ok', value: own(f, 'value') };
  if (typeof status === 'string' && STATUS.has(status)) return { status: status as Exclude<FieldStatus, 'ok'>, value: null };
  return { status: 'unavailable', value: null };
}

export const num = (v: unknown): number | null => finite(v);
export const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** A list field's items (only when ok), plus its status. */
export function list(s: unknown, ...path: string[]): { status: FieldStatus; items: Record<string, unknown>[] } {
  const f = field(s, ...path);
  if (f.status !== 'ok') return { status: f.status, items: [] };
  return { status: 'ok', items: Array.isArray(f.value) ? f.value.filter(isObj) : [] };
}

export const GB = 1024 ** 3;
export const MB = 1024 ** 2;
export const round1 = (n: number): number => Math.round(n * 10) / 10;

export interface ProcRow {
  pid: number;
  name: string;
  path: string | null;
  description: string | null;
  company: string | null;
  ramMB: number | null;
  /** Share of the whole processor over the sample. */
  cpuPct: number | null;
  ioMBs: number | null;
  visible: boolean | null;
  sessionId: number | null;
}

/** Running programs from the sample, largest memory first. */
export function processes(s: unknown): { status: FieldStatus; rows: ProcRow[]; sampleSec: number | null } {
  const procs = list(s, 'sample', 'processes');
  const durMs = num(field(s, 'sample', 'durationMs').value);
  const threads = num(field(s, 'cpu', 'threads').value);
  const rows = procs.items.map((p): ProcRow => {
    const ws = num(p.workingSetBytes);
    const cpu = num(p.cpuTimeDeltaMs);
    const io = num(p.ioBytesDelta);
    return {
      pid: num(p.pid) ?? -1,
      name: str(p.name) ?? '',
      path: str(p.path),
      description: str(p.description),
      company: str(p.company),
      ramMB: ws === null ? null : Math.round(ws / MB),
      cpuPct: cpu !== null && durMs && threads ? round1(Math.min(100, (cpu / (durMs * threads)) * 100)) : null,
      ioMBs: io !== null && durMs ? round1(io / MB / (durMs / 1000)) : null,
      visible: typeof p.hasVisibleWindow === 'boolean' ? p.hasVisibleWindow : null,
      sessionId: num(p.sessionId),
    };
  });
  rows.sort((a, b) => (b.ramMB ?? -1) - (a.ramMB ?? -1));
  return { status: procs.status, rows, sampleSec: durMs ? round1(durMs / 1000) : null };
}

/** Bar width in percent, clamped. The colour is always neutral. */
export const pct = (n: number | null): number => (n === null ? 0 : Math.max(0, Math.min(100, n)));
