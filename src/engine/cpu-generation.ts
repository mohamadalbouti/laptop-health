// Identifies a processor from the name Windows reports, using the two-layer
// database in src/data (docs/SPEC-CPU-DATABASE.md, ADR 0005).
//
// Pure, never throws. Order: cpu-overrides.json, then cpu-families.json,
// first match wins in file order. No match -> `unknown` with the sanitized
// raw name, so the UI can offer "copy" and the BIOS fallback takes over.
// Nothing here guesses: an unlisted model is unknown, not "closest family".

import families from '../data/cpu-families.json' with { type: 'json' };
import overrides from '../data/cpu-overrides.json' with { type: 'json' };
import { safeText } from './safe-text.ts';

export const PERFORMANCE_TIERS = ['budget', 'entry', 'mainstream', 'performance', 'high_end'] as const;
export type PerformanceTier = (typeof PERFORMANCE_TIERS)[number];

/** YYYY-MM */
export type YearMonth = string;

export interface CpuRecord {
  id: string;
  pattern: string;
  exampleModels: string[];
  vendor: string;
  family: string;
  codename: string;
  /** Official announcement / launch. Informational. */
  launchDate: YearMonth;
  /** First retail devices; only when > 3 months after launchDate. */
  availabilityDate?: YearMonth;
  availabilitySource?: string;
  /** Effective date of the original die this model rebadges. */
  architectureDate?: YearMonth;
  architectureSource?: string;
  performanceTier: PerformanceTier;
  /** Tier depends on brand/suffix (i3 vs i7, U vs H): apply tierRules. */
  tierByModelNumber?: boolean;
  npuTops: number | null;
  memorySoldered: boolean;
  maxMemoryGB: number | null;
  unifiedMemory: boolean;
  notes: string[];
  source: string;
}

export type DateBasis = 'architectureDate' | 'availabilityDate' | 'launchDate';

export type CpuIdentity =
  | {
      status: 'ok';
      raw: string;
      clean: string;
      matchedBy: 'override' | 'family';
      record: CpuRecord;
      tier: PerformanceTier;
      /** The date the age verdict uses (ADR 0005 precedence). */
      effectiveDate: YearMonth;
      dateBasis: DateBasis;
      rebadged: boolean;
      confidence: 'high';
    }
  | {
      status: 'unknown';
      raw: string;
      clean: string;
      reason: 'not_a_string' | 'empty' | 'no_match' | 'internal_error';
    };

interface Compiled {
  record: CpuRecord;
  re: RegExp;
}

const compile = (records: CpuRecord[]): Compiled[] =>
  records.flatMap((record) => {
    try {
      return [{ record, re: new RegExp(record.pattern, 'i') }];
    } catch {
      return []; // tools/check-cpudb.ts fails CI on an invalid pattern
    }
  });

const FAMILY_RECORDS = families.records as CpuRecord[];
const OVERRIDE_RECORDS = overrides.records as CpuRecord[];
const FAMILIES = compile(FAMILY_RECORDS);
const OVERRIDES = compile(OVERRIDE_RECORDS);
const TIER_RULES = (families.tierRules as Array<{ pattern: string; tier: PerformanceTier }>).flatMap((r) => {
  try {
    return [{ re: new RegExp(r.pattern, 'i'), tier: r.tier }];
  } catch {
    return [];
  }
});

export const ALL_RECORDS: ReadonlyArray<{ layer: 'override' | 'family'; record: CpuRecord }> = [
  ...OVERRIDE_RECORDS.map((record) => ({ layer: 'override' as const, record })),
  ...FAMILY_RECORDS.map((record) => ({ layer: 'family' as const, record })),
];

// Trademark signs, built from code points (source stays ASCII).
const TRADEMARKS = new RegExp(`\\((?:R|TM|C)\\)|[${String.fromCodePoint(0xae, 0x2122, 0xa9)}]`, 'gi');

/** Normalize a processor name for matching. Never throws. */
export function cleanCpuName(raw: unknown): string {
  return safeText(raw)
    .replace(TRADEMARKS, ' ')
    .replace(/\s+w(?:ith|\/)\s+Radeon\b.*$/i, '')
    .replace(/\s*@.*$/, '')
    .replace(/\bCPU\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** ADR 0005: architectureDate, else availabilityDate, else launchDate. */
export function effectiveCpuDate(r: Pick<CpuRecord, 'launchDate' | 'availabilityDate' | 'architectureDate'>): {
  date: YearMonth;
  basis: DateBasis;
} {
  if (r.architectureDate) return { date: r.architectureDate, basis: 'architectureDate' };
  if (r.availabilityDate) return { date: r.availabilityDate, basis: 'availabilityDate' };
  return { date: r.launchDate, basis: 'launchDate' };
}

export function identifyCpu(raw: unknown, opts: { skipOverrides?: boolean } = {}): CpuIdentity {
  const shown = safeText(raw);
  try {
    if (typeof raw !== 'string') return { status: 'unknown', raw: shown, clean: '', reason: 'not_a_string' };
    const clean = cleanCpuName(raw);
    if (clean === '') return { status: 'unknown', raw: shown, clean, reason: 'empty' };

    let matchedBy: 'override' | 'family' = 'override';
    let hit = opts.skipOverrides ? undefined : OVERRIDES.find((c) => c.re.test(clean));
    if (!hit) {
      matchedBy = 'family';
      hit = FAMILIES.find((c) => c.re.test(clean));
    }
    if (!hit) return { status: 'unknown', raw: shown, clean, reason: 'no_match' };

    const record = hit.record;
    const { date, basis } = effectiveCpuDate(record);
    const tier =
      (record.tierByModelNumber ? TIER_RULES.find((t) => t.re.test(clean))?.tier : undefined) ??
      record.performanceTier;
    return {
      status: 'ok',
      raw: shown,
      clean,
      matchedBy,
      record,
      tier,
      effectiveDate: date,
      dateBasis: basis,
      rebadged: basis === 'architectureDate',
      confidence: 'high',
    };
  } catch {
    return { status: 'unknown', raw: shown, clean: '', reason: 'internal_error' };
  }
}
