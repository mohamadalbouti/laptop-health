// "Is your hardware right for your work?" (SPEC-WINDOWS-V1 4, ADR 0010).
//
// One row per requirement of the chosen work type and AI usage, each with
// its own status. Rows that cannot be judged are listed but do not count
// toward the score: a missing reading never pulls the verdict down or up.
// Score = sum of row levels / (2 x judged rows), as in v3. Thresholds and
// requirements come from src/data/work-profiles.json. Pure, never throws.

import profilesData from '../data/work-profiles.json' with { type: 'json' };
import { cpuFitness, type CpuFitness, type Level } from './cpu-fitness.ts';
import { modelMemory } from './ai-readiness.ts';
import { msg, type FactStatus, type Msg } from './fields.ts';
import type { HardwareFacts } from './hardware-facts.ts';

export type RowKey = 'cpu' | 'ram' | 'threads' | 'storage_type' | 'storage_size' | 'gpu' | 'virtualization' | 'ai_memory';

export type VerdictRow =
  | { key: RowKey; status: 'ok'; level: Level; have: Record<string, string | number>; need: Record<string, string | number> }
  | { key: RowKey; status: Exclude<FactStatus, 'ok'>; level: null; need: Record<string, string | number> };

export type VerdictLabel = 'fit' | 'borderline' | 'insufficient';

export type Verdict =
  | {
      status: 'ok';
      profile: string;
      ai: string;
      scorePct: number;
      label: VerdictLabel;
      headline: Msg;
      rows: VerdictRow[];
      issues: Msg[];
      cpu: CpuFitness;
      needs: Needs;
    }
  | { status: 'unknown'; reason: 'unknown_profile' | 'unknown_ai_usage' | 'not_enough_data' | 'internal_error'; rows: VerdictRow[] };

export interface Needs {
  ramGB: { min: number; good: number };
  threads: { min: number; good: number };
  storageFloorGB: number;
  dedicatedGpu: boolean;
  virtualization: boolean;
  fastStorage: boolean;
  /** Reference architecture date the CPU must reach (YYYY-MM), when known. */
  cpuFloorDate: string | null;
}

export const PROFILE_KEYS = profilesData.profiles.map((p) => p.key);
export const AI_KEYS = profilesData.aiUsage.map((a) => a.key);

const PROFILES = new Map(profilesData.profiles.map((p) => [p.key, p]));
const AI = new Map(profilesData.aiUsage.map((a) => [a.key, a]));
const MIN_JUDGED_ROWS = 3;
const GOOD_VRAM_GB = 8;
const AI_MEMORY = { min: 8, good: 16 };

const judge = (have: number, min: number, good: number): Level => (have >= good ? 2 : have >= min ? 1 : 0);

export function needsFor(profileKey: string, aiKey: string): Needs | null {
  const p = PROFILES.get(profileKey);
  const a = AI.get(aiKey);
  if (!p || !a) return null;
  return {
    ramGB: { min: Math.max(p.ram.min, a.ram.min), good: Math.max(p.ram.good, a.ram.good) },
    threads: { ...p.threads },
    storageFloorGB: p.storageFloorGB,
    dedicatedGpu: p.needsDedicatedGpu,
    virtualization: p.needsVirtualization,
    fastStorage: p.needsFastStorage,
    cpuFloorDate: null,
  };
}

export function verdict(f: HardwareFacts, profileKey: string, aiKey: string): Verdict {
  const rows: VerdictRow[] = [];
  try {
    if (!PROFILES.has(profileKey)) return { status: 'unknown', reason: 'unknown_profile', rows };
    if (!AI.has(aiKey)) return { status: 'unknown', reason: 'unknown_ai_usage', rows };
    const needs = needsFor(profileKey, aiKey);
    if (!needs) return { status: 'unknown', reason: 'unknown_profile', rows };
    const issues: Msg[] = [];
    // Rows at the minimum: met, but not the recommended level. Named only
    // when the verdict falls short of fit, so "at the limit" says why.
    const atMinimum: Msg[] = [];

    // 1. CPU: age and tier, the weaker decides (cpu-fitness.ts).
    const cpu = cpuFitness(f.cpu, profileKey, aiKey);
    if (cpu.status === 'ok') {
      needs.cpuFloorDate = cpu.age.floor.date;
      rows.push({
        key: 'cpu',
        status: 'ok',
        level: cpu.level,
        have: { date: cpu.age.actual, tier: cpu.tier.actual, limitedBy: cpu.limitedBy },
        need: { floor: cpu.age.floor.reference, floorDate: cpu.age.floor.date, tier: cpu.tier.min },
      });
      if (cpu.level === 0) {
        const which = cpu.limitedBy === 'tier' ? 'tier' : cpu.limitedBy === 'age' ? 'age' : 'both';
        issues.push(msg(`verdict.issue.cpu_${which}`, { date: cpu.age.actual, floorDate: cpu.age.floor.date }));
      } else if (cpu.level === 1) {
        const which = cpu.limitedBy === 'tier' ? 'tier' : cpu.limitedBy === 'age' ? 'age' : 'both';
        atMinimum.push(msg(`verdict.issue.minimum.cpu_${which}`, { date: cpu.age.actual, goodDate: cpu.age.good.date }));
      }
    } else {
      rows.push({ key: 'cpu', status: 'unknown', level: null, need: {} });
      issues.push(msg('verdict.issue.cpu_unknown'));
    }

    // 2. Memory size.
    if (f.ramGB.status === 'ok') {
      const l = judge(f.ramGB.value, needs.ramGB.min, needs.ramGB.good);
      rows.push({ key: 'ram', status: 'ok', level: l, have: { gb: f.ramGB.value }, need: { ...needs.ramGB } });
      if (l === 0) issues.push(msg('verdict.issue.ram_below_min', { gb: f.ramGB.value, min: needs.ramGB.min }));
      else if (l === 1 && f.ramUsedPct.status === 'ok' && f.ramUsedPct.value >= 80) {
        issues.push(msg('verdict.issue.ram_pressure', { gb: f.ramGB.value, usedPct: f.ramUsedPct.value }));
      } else if (l === 1) atMinimum.push(msg('verdict.issue.minimum.ram', { gb: f.ramGB.value, ...needs.ramGB }));
    } else rows.push({ key: 'ram', status: f.ramGB.status, level: null, need: { ...needs.ramGB } });

    // 3. Threads.
    if (f.threads.status === 'ok') {
      const l = judge(f.threads.value, needs.threads.min, needs.threads.good);
      rows.push({
        key: 'threads',
        status: 'ok',
        level: l,
        have: { threads: f.threads.value, ...(f.cores.status === 'ok' ? { cores: f.cores.value } : {}) },
        need: { ...needs.threads },
      });
      if (l === 0) issues.push(msg('verdict.issue.threads_below_min', { threads: f.threads.value, min: needs.threads.min }));
      else if (l === 1) atMinimum.push(msg('verdict.issue.minimum.threads', { threads: f.threads.value, ...needs.threads }));
    } else rows.push({ key: 'threads', status: f.threads.status, level: null, need: { ...needs.threads } });

    // 4. Storage type and 5. size.
    if (f.storage.status === 'ok') {
      const s = f.storage.value;
      const l: Level = s.hasSsd && !s.hasHdd ? (s.hasNvme ? 2 : 1) : s.hasSsd ? 1 : 0;
      rows.push({ key: 'storage_type', status: 'ok', level: l, have: { kind: s.best, hdd: s.hasHdd ? 1 : 0 }, need: { fast: needs.fastStorage ? 1 : 0 } });
      if (l === 0) issues.push(msg(s.hasEmmc && !s.hasHdd ? 'verdict.issue.storage_emmc' : 'verdict.issue.storage_hdd'));
      else if (l === 1) atMinimum.push(msg(s.hasHdd ? 'verdict.issue.minimum.storage_mixed' : 'verdict.issue.minimum.storage_sata'));
      if (s.largestGB !== null) {
        const size = judge(s.largestGB, needs.storageFloorGB / 2, needs.storageFloorGB);
        rows.push({ key: 'storage_size', status: 'ok', level: size, have: { gb: s.largestGB }, need: { gb: needs.storageFloorGB } });
        if (size === 0) issues.push(msg('verdict.issue.storage_small', { gb: s.largestGB, need: needs.storageFloorGB }));
        else if (size === 1) atMinimum.push(msg('verdict.issue.minimum.storage_size', { gb: s.largestGB, need: needs.storageFloorGB }));
      } else rows.push({ key: 'storage_size', status: 'unknown', level: null, need: { gb: needs.storageFloorGB } });
    } else {
      rows.push({ key: 'storage_type', status: f.storage.status, level: null, need: { fast: needs.fastStorage ? 1 : 0 } });
      rows.push({ key: 'storage_size', status: f.storage.status, level: null, need: { gb: needs.storageFloorGB } });
    }

    // 6. Graphics, when the work needs a dedicated card.
    if (needs.dedicatedGpu) {
      const need = { vramGB: GOOD_VRAM_GB };
      const arch = f.memoryArchitecture;
      if (arch.status !== 'ok') rows.push({ key: 'gpu', status: arch.status, level: null, need });
      else if (arch.value === 'discrete') {
        const vram = f.discreteGpu?.vramGB ?? null;
        rows.push({
          key: 'gpu',
          status: 'ok',
          level: vram !== null && vram >= GOOD_VRAM_GB ? 2 : 1,
          have: { kind: 'discrete', name: f.discreteGpu?.name ?? '', ...(vram !== null ? { vramGB: vram } : {}) },
          need,
        });
        if (vram === null || vram < GOOD_VRAM_GB) {
          atMinimum.push(vram === null
            ? msg('verdict.issue.minimum.gpu_vram_unknown', { good: GOOD_VRAM_GB })
            : msg('verdict.issue.minimum.gpu_vram', { gb: vram, good: GOOD_VRAM_GB }));
        }
      } else {
        const unified = arch.value === 'unified';
        rows.push({ key: 'gpu', status: 'ok', level: unified ? 1 : 0, have: { kind: arch.value }, need });
        if (!unified) issues.push(msg('verdict.issue.no_dedicated_gpu'));
        else atMinimum.push(msg('verdict.issue.minimum.gpu_unified'));
      }
    }

    // 7. Virtualization, when the work needs it.
    if (needs.virtualization) {
      if (f.virtualization.status === 'ok') {
        const on = f.virtualization.value;
        rows.push({ key: 'virtualization', status: 'ok', level: on ? 2 : 0, have: { enabled: on ? 1 : 0 }, need: { enabled: 1 } });
        if (!on) issues.push(msg('verdict.issue.virtualization_off'));
      } else rows.push({ key: 'virtualization', status: f.virtualization.status, level: null, need: { enabled: 1 } });
    }

    // 8. Memory available to a local model.
    if (aiKey === 'local') {
      const mem = modelMemory(f);
      const need = { ...AI_MEMORY };
      if (mem.status === 'ok') {
        const l = judge(mem.gb, AI_MEMORY.min, AI_MEMORY.good);
        rows.push({ key: 'ai_memory', status: 'ok', level: l, have: { gb: mem.gb, mode: mem.mode }, need });
        if (l === 0) issues.push(msg('verdict.issue.ai_memory_low', { gb: mem.gb }));
        else if (l === 1) atMinimum.push(msg('verdict.issue.minimum.ai_memory', { gb: mem.gb, good: AI_MEMORY.good }));
      } else rows.push({ key: 'ai_memory', status: mem.status, level: null, need });
    }

    const judged = rows.filter((r): r is Extract<VerdictRow, { status: 'ok' }> => r.status === 'ok');
    const coreKnown = rows.some((r) => r.status === 'ok' && (r.key === 'cpu' || r.key === 'ram'));
    if (judged.length < MIN_JUDGED_ROWS || !coreKnown) return { status: 'unknown', reason: 'not_enough_data', rows };

    const sum = judged.reduce((a, r) => a + r.level, 0);
    const scorePct = Math.round((sum / (judged.length * 2)) * 100);
    const label: VerdictLabel = scorePct >= 80 ? 'fit' : scorePct >= 50 ? 'borderline' : 'insufficient';
    if (label !== 'fit') issues.push(...atMinimum);
    if (issues.length === 0) issues.push(msg(label === 'fit' ? 'verdict.issue.none' : 'verdict.issue.minimum.general'));
    return {
      status: 'ok',
      profile: profileKey,
      ai: aiKey,
      scorePct,
      label,
      headline: msg(`verdict.headline.${label}`),
      rows,
      issues,
      cpu,
      needs,
    };
  } catch {
    return { status: 'unknown', reason: 'internal_error', rows };
  }
}
