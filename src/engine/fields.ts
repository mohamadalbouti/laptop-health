// Small total helpers for reading normalized snapshot fields (ADR 0010).
// Every accessor tolerates any input shape, so engine modules can be fed
// junk in fuzz tests and still never throw.

export const GiB = 1024 ** 3;

/** Status of a derived value. Mirrors the field statuses the UI explains. */
export type FactStatus = 'ok' | 'needs_admin' | 'unavailable' | 'unknown';

export type Fact<T> = { status: 'ok'; value: T } | { status: Exclude<FactStatus, 'ok'>; value: null };

/** needs_admin first (Unlock can fix it), then unavailable, then unknown. */
export function worstStatus(statuses: FactStatus[]): Exclude<FactStatus, 'ok'> {
  if (statuses.includes('needs_admin')) return 'needs_admin';
  if (statuses.includes('unavailable')) return 'unavailable';
  return 'unknown';
}

export const fact =<T>(value: T): Fact<T> => ({ status: 'ok', value });
export const missing = <T = never>(status: Exclude<FactStatus, 'ok'>): Fact<T> => ({ status, value: null });

/** A translatable message: the UI resolves `key` in src/locales (ADR 0010). */
export interface Msg {
  key: string;
  params?: Record<string, string | number>;
}
export const msg = (key: string, params?: Record<string, string | number>): Msg => (params ? { key, params } : { key });

export const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

export const own = (o: unknown, k: string): unknown =>
  isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;

/** Walk own properties only; never touches prototypes. */
export function at(o: unknown, ...path: string[]): unknown {
  let cur = o;
  for (const k of path) cur = own(cur, k);
  return cur;
}

const toFactStatus = (s: unknown): Exclude<FactStatus, 'ok'> =>
  s === 'needs_admin' ? 'needs_admin' : s === 'unknown' ? 'unknown' : 'unavailable';

/** Read a Field<number>; non-finite numbers are not ok. */
export function numField(f: unknown): Fact<number> {
  const v = own(f, 'value');
  if (own(f, 'status') === 'ok' && typeof v === 'number' && Number.isFinite(v)) return fact(v);
  return missing(toFactStatus(own(f, 'status')));
}

export function boolField(f: unknown): Fact<boolean> {
  const v = own(f, 'value');
  if (own(f, 'status') === 'ok' && typeof v === 'boolean') return fact(v);
  return missing(toFactStatus(own(f, 'status')));
}

export function strField(f: unknown): Fact<string> {
  const v = own(f, 'value');
  if (own(f, 'status') === 'ok' && typeof v === 'string') return fact(v);
  return missing(toFactStatus(own(f, 'status')));
}

/** Read a ListField: items are returned only when the list status is ok. */
export function listField(f: unknown): Fact<unknown[]> {
  const v = own(f, 'value');
  if (own(f, 'status') === 'ok' && Array.isArray(v)) return fact(v);
  return missing(toFactStatus(own(f, 'status')));
}

export const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Round to one decimal place. */
export const round1 = (n: number): number => Math.round(n * 10) / 10;

/** "YYYY-MM..." -> months since year 0, or null. */
export function toMonths(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})/.exec(v);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (y < 1990 || mo < 1 || mo > 12) return null;
  return y * 12 + (mo - 1);
}

/**
 * ISO 8601 date-time with an explicit zone (schema IsoDateTime). Date.parse
 * reads a zone-less date-time as LOCAL time, so "2026-01-01T10:00:00"
 * would mean different instants on different machines.
 */
const ZONED_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Engine guard for the schema contract: dates before this are sentinels, not facts. */
export const EARLIEST_PLAUSIBLE_MS = Date.UTC(1990, 0, 1);

/** Parse a zoned ISO date-time to epoch ms, or null (zone-less input included). */
export function toEpochMs(v: unknown): number | null {
  if (typeof v !== 'string' || v.length > 64 || !ZONED_DATE_TIME.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** "0x800B0100" -> signed 32-bit integer, as WinVerifyTrust HRESULTs arrive. */
export function hresult(hex: string): number {
  return Number.parseInt(hex, 16) | 0;
}
