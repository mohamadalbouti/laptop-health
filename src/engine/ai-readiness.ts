// AI readiness (SPEC-WINDOWS-V1 5.5, ADR 0010).
//
// Three tiers, each judged independently:
//   cloud  - memory is the real limit
//   agents - memory + fast disk + threads
//   local  - memory available to the model decides
// Memory available to a local model has three cases, never folded together:
//   discrete   - the card's own VRAM is the ceiling
//   integrated - an estimate from shared system memory, marked as estimate
//   unified    - a separate estimate for unified-memory platforms
// A discrete card whose VRAM cannot be read makes ONLY the local tier
// unavailable; cloud and agents stay correct.
// The NPU warning is always present: an NPU does not speed up open models.
// Pure, never throws.

import cfg from '../data/ai-readiness.json' with { type: 'json' };
import { msg, worstStatus, type FactStatus, type Msg } from './fields.ts';
import type { HardwareFacts } from './hardware-facts.ts';
import type { Level } from './cpu-fitness.ts';

export type TierKey = 'cloud' | 'agents' | 'local';
type Missing = Exclude<FactStatus, 'ok'>;

export type TierResult =
  | { key: TierKey; status: 'ok'; level: Level; message: Msg }
  | { key: TierKey; status: Missing; level: null; missing: string[]; message: Msg };

export type ModelMemory =
  | { status: 'ok'; mode: 'discrete' | 'integrated_estimate' | 'unified_estimate'; gb: number; estimate: boolean }
  | { status: Missing; mode: 'discrete' | 'integrated_estimate' | 'unified_estimate' | null; gb: null; reason: string };

export type AiReadiness =
  | {
      status: 'ok';
      tiers: TierResult[];
      modelMemory: ModelMemory;
      modelSizes: Array<{ key: string; memoryGB: number; fits: boolean | null }>;
      npu: {
        devices: string[] | null;
        devicesStatus: FactStatus;
        tops: number | null;
        copilotPlus: boolean | null;
        copilotPlusMinTops: number;
      };
      notes: Msg[];
    }
  | { status: 'unknown'; reason: 'internal_error' };

const level = (have: number, min: number, good: number): Level => (have >= good ? 2 : have >= min ? 1 : 0);

const LEVEL_WORD = ['bad', 'ok', 'good'] as const;

export function modelMemory(f: HardwareFacts): ModelMemory {
  const arch = f.memoryArchitecture;
  if (arch.status !== 'ok') return { status: arch.status, mode: null, gb: null, reason: 'gpu_unreadable' };

  if (arch.value === 'discrete') {
    const vram = f.discreteGpu?.vramGB ?? null;
    if (vram === null) return { status: 'unavailable', mode: 'discrete', gb: null, reason: 'vram_unreadable' };
    return { status: 'ok', mode: 'discrete', gb: vram, estimate: false };
  }

  const mode = arch.value === 'unified' ? 'unified_estimate' : 'integrated_estimate';
  if (f.ramGB.status !== 'ok') return { status: f.ramGB.status, mode, gb: null, reason: 'ram_unreadable' };
  const fraction = arch.value === 'unified' ? cfg.modelMemory.unifiedFraction : cfg.modelMemory.sharedFraction;
  return { status: 'ok', mode, gb: Math.floor(f.ramGB.value * fraction), estimate: true };
}

function cloudTier(f: HardwareFacts): TierResult {
  if (f.ramGB.status !== 'ok') {
    return { key: 'cloud', status: f.ramGB.status, level: null, missing: ['ram'], message: msg('ai.tier.missing_inputs') };
  }
  const t = cfg.tiers.cloud.ramGB;
  const l = level(f.ramGB.value, t.min, t.good);
  return { key: 'cloud', status: 'ok', level: l, message: msg(`ai.tier.cloud.${LEVEL_WORD[l]}`, { ramGB: f.ramGB.value }) };
}

function agentsTier(f: HardwareFacts): TierResult {
  const t = cfg.tiers.agents;
  if (f.ramGB.status !== 'ok' || f.storage.status !== 'ok' || f.threads.status !== 'ok') {
    const inputs: Array<[string, FactStatus]> = [
      ['ram', f.ramGB.status],
      ['storage', f.storage.status],
      ['threads', f.threads.status],
    ];
    return {
      key: 'agents',
      status: worstStatus(inputs.map(([, s]) => s)),
      level: null,
      missing: inputs.filter(([, s]) => s !== 'ok').map(([n]) => n),
      message: msg('ai.tier.missing_inputs'),
    };
  }
  const ram = f.ramGB.value;
  const ssd = f.storage.value.hasSsd;
  const hdd = f.storage.value.hasHdd && !ssd;
  const threads = f.threads.value;
  const l: Level =
    ram >= t.ramGB.good && ssd && threads >= t.threadsGood ? 2 : ram >= t.ramGB.min && (ssd || !t.needsSsd) ? 1 : 0;
  const key = l === 0 && hdd ? 'ai.tier.agents.bad_hdd' : `ai.tier.agents.${LEVEL_WORD[l]}`;
  return { key: 'agents', status: 'ok', level: l, message: msg(key, { ramGB: ram }) };
}

function localTier(mem: ModelMemory): TierResult {
  if (mem.status !== 'ok') {
    return {
      key: 'local',
      status: mem.status,
      level: null,
      missing: [mem.reason === 'ram_unreadable' ? 'ram' : 'vram'],
      message: msg(`ai.tier.local.${mem.reason}`),
    };
  }
  const t = cfg.tiers.local.modelMemoryGB;
  const l = level(mem.gb, t.min, t.good);
  return { key: 'local', status: 'ok', level: l, message: msg(`ai.tier.local.${LEVEL_WORD[l]}`, { memoryGB: mem.gb }) };
}

export function aiReadiness(f: HardwareFacts): AiReadiness {
  try {
    const mem = modelMemory(f);
    const tops = f.npuTops.status === 'ok' ? f.npuTops.value : null;
    const notes: Msg[] = [msg('ai.note.npu_not_for_local_models')];
    if (mem.status === 'ok') notes.push(msg(`ai.note.memory_${mem.mode}`, { memoryGB: mem.gb }));
    notes.push(msg('ai.note.quantized_sizes'));

    return {
      status: 'ok',
      tiers: [cloudTier(f), agentsTier(f), localTier(mem)],
      modelMemory: mem,
      modelSizes: cfg.modelSizes.map((s) => ({
        key: s.key,
        memoryGB: s.memoryGB,
        fits: mem.status === 'ok' ? mem.gb >= s.memoryGB : null,
      })),
      npu: {
        devices: f.npuDevices.status === 'ok' ? f.npuDevices.value : null,
        devicesStatus: f.npuDevices.status,
        tops,
        copilotPlus: tops === null ? null : tops >= cfg.copilotPlusMinTops,
        copilotPlusMinTops: cfg.copilotPlusMinTops,
      },
      notes,
    };
  } catch {
    return { status: 'unknown', reason: 'internal_error' };
  }
}
