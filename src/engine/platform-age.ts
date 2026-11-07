// Platform age (SPEC-WINDOWS-V1 5.4, SPEC-CPU-DATABASE 8, ADR 0005).
//
// Chain, first usable wins:
//   1. CPU identified          -> effective CPU date, high confidence
//      (platform = the older of that and the BIOS date, when both exist)
//   2. BIOS release date       -> medium confidence
//   3. Windows install date    -> low confidence, shown as such
//   4. nothing                 -> unknown, with the raw CPU name
// Memory type is deliberately not an input: DDR4 spans 2016 to today.
// Pure, never throws. `now` is passed in (YYYY-MM); the engine has no clock.

import { identifyCpu, type CpuIdentity, type YearMonth } from './cpu-generation.ts';

interface FieldLike {
  value: unknown;
  status: string;
  source?: string;
}

export interface PlatformAgeInput {
  cpu: { name: FieldLike };
  system: { biosReleaseDate: FieldLike; installDate: FieldLike };
}

export type PlatformAge =
  | {
      status: 'ok';
      date: YearMonth;
      year: number;
      /** Null when `now` is not a valid YYYY-MM. */
      ageMonths: number | null;
      basis: 'cpu' | 'bios' | 'install_date';
      confidence: 'high' | 'medium' | 'low';
      cpu: CpuIdentity;
      biosDate: YearMonth | null;
      installDate: YearMonth | null;
    }
  | {
      status: 'unknown';
      ageMonths: null;
      cpu: CpuIdentity;
      /** Sanitized, for display and the copy button. */
      rawCpuName: string;
      biosDate: null;
      installDate: null;
    };

const MIN_YEAR = 1990;

/** "YYYY-MM" or "YYYY-MM-DD..." -> months since year 0, or null. */
function toMonths(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})(?:$|-\d{2})/.exec(v);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (y < MIN_YEAR || mo < 1 || mo > 12) return null;
  return y * 12 + (mo - 1);
}

const fromMonths = (n: number): YearMonth => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;

function fieldValue(f: unknown): unknown {
  if (f === null || typeof f !== 'object') return undefined;
  const o = f as Record<string, unknown>;
  return o.status === 'ok' ? o.value : undefined;
}

/** A date is plausible if it parses, is >= 1990 and not after `now`. */
function plausible(v: unknown, now: number | null): number | null {
  const n = toMonths(v);
  if (n === null) return null;
  if (now !== null && n > now) return null;
  return n;
}

export function platformAge(input: PlatformAgeInput, now: string): PlatformAge {
  let cpu: CpuIdentity = identifyCpu(undefined);
  try {
    const nowM = toMonths(now);
    const sys = (input as { system?: Record<string, unknown> })?.system ?? {};
    const cpuName = fieldValue((input as { cpu?: { name?: unknown } })?.cpu?.name);
    cpu = identifyCpu(cpuName);

    const bios = plausible(fieldValue(sys.biosReleaseDate), nowM);
    const install = plausible(fieldValue(sys.installDate), nowM);

    const ok = (date: number, basis: 'cpu' | 'bios' | 'install_date', confidence: 'high' | 'medium' | 'low'): PlatformAge => ({
      status: 'ok',
      date: fromMonths(date),
      year: Math.floor(date / 12),
      ageMonths: nowM === null ? null : nowM - date,
      basis,
      confidence,
      cpu,
      biosDate: bios === null ? null : fromMonths(bios),
      installDate: install === null ? null : fromMonths(install),
    });

    if (cpu.status === 'ok') {
      const cpuM = toMonths(cpu.effectiveDate);
      if (cpuM !== null) {
        return bios !== null && bios < cpuM ? ok(bios, 'bios', 'high') : ok(cpuM, 'cpu', 'high');
      }
    }
    if (bios !== null) return ok(bios, 'bios', 'medium');
    if (install !== null) return ok(install, 'install_date', 'low');
  } catch {
    // fall through to unknown
  }
  return { status: 'unknown', ageMonths: null, cpu, rawCpuName: cpu.raw, biosDate: null, installDate: null };
}
