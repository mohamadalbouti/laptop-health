// CPU fitness for a work type (SPEC-CPU-DATABASE section 3, ADR 0005).
//
// Two independent axes:
//   age  - the CPU's effective date against named reference architectures
//   tier - the performance tier against the profile's minimum and "good"
// Level per axis: 0 below minimum, 1 meets minimum, 2 good.
// The verdict is the WEAKER axis, and `limitedBy` names it, so the UI can
// say "recent (2021), but its budget tier is the limit, not its age".
// An unidentified CPU is `unknown`: no guessed level. Pure, never throws.

import profilesData from '../data/work-profiles.json' with { type: 'json' };
import { PERFORMANCE_TIERS, type CpuIdentity, type PerformanceTier, type YearMonth } from './cpu-generation.ts';

export type Level = 0 | 1 | 2;

interface Threshold {
  reference: string;
  date: YearMonth;
  v3Year: number;
}

export interface ThresholdRef {
  key: string;
  reference: string;
  date: YearMonth;
}

export type CpuFitness =
  | {
      status: 'ok';
      level: Level;
      limitedBy: 'age' | 'tier' | 'both' | 'none';
      age: { level: Level; actual: YearMonth; floor: ThresholdRef; good: ThresholdRef };
      tier: { level: Level; actual: PerformanceTier; min: PerformanceTier; good: PerformanceTier };
    }
  | { status: 'unknown'; reason: 'cpu_unknown' | 'unknown_profile' | 'unknown_ai_usage' | 'internal_error' };

const THRESHOLDS = profilesData.cpuThresholds as Record<string, Threshold>;
const PROFILES = new Map(profilesData.profiles.map((p) => [p.key, p]));
const AI = new Map(profilesData.aiUsage.map((a) => [a.key, a]));

const ref = (key: string): ThresholdRef | null => {
  const t = Object.prototype.hasOwnProperty.call(THRESHOLDS, key) ? THRESHOLDS[key] : undefined;
  return t ? { key, reference: t.reference, date: t.date } : null;
};

/** The later (stricter) of two thresholds; null-safe. */
const later = (a: ThresholdRef | null, b: ThresholdRef | null): ThresholdRef | null =>
  !a ? b : !b ? a : b.date > a.date ? b : a;

const levelOf = (ok: boolean, good: boolean): Level => (good ? 2 : ok ? 1 : 0);

export function cpuFitness(cpu: CpuIdentity, profileKey: string, aiKey = 'none'): CpuFitness {
  try {
    const profile = PROFILES.get(profileKey);
    if (!profile) return { status: 'unknown', reason: 'unknown_profile' };
    const ai = AI.get(aiKey);
    if (!ai) return { status: 'unknown', reason: 'unknown_ai_usage' };
    if (cpu.status !== 'ok') return { status: 'unknown', reason: 'cpu_unknown' };

    const floor = later(ref(profile.cpuFloor), ai.cpuFloor ? ref(ai.cpuFloor) : null);
    const good = later(ref(profile.cpuGood), ai.cpuGood ? ref(ai.cpuGood) : null);
    if (!floor || !good) return { status: 'unknown', reason: 'internal_error' };

    const actual = cpu.effectiveDate;
    const ageLevel = levelOf(actual >= floor.date, actual >= good.date);

    const idx = (t: string) => PERFORMANCE_TIERS.indexOf(t as PerformanceTier);
    const min = profile.tier.min as PerformanceTier;
    const tierGood = profile.tier.good as PerformanceTier;
    const tierLevel = levelOf(idx(cpu.tier) >= idx(min), idx(cpu.tier) >= idx(tierGood));

    const level = Math.min(ageLevel, tierLevel) as Level;
    const limitedBy =
      level === 2 ? 'none' : ageLevel === tierLevel ? 'both' : ageLevel < tierLevel ? 'age' : 'tier';

    return {
      status: 'ok',
      level,
      limitedBy,
      age: { level: ageLevel, actual, floor, good },
      tier: { level: tierLevel, actual: cpu.tier, min, good: tierGood },
    };
  } catch {
    return { status: 'unknown', reason: 'internal_error' };
  }
}
