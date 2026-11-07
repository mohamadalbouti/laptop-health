// Upgrade and buying guidance (ADR 0010), from v3 renderUpgrade.
//
// Three parts, each independent:
//   inside   - what can be upgraded in THIS laptop, from its own readings
//   ceiling  - whether upgrading is worth it, from the platform age
//   buying   - the recommended tier for the work type, and a shopping spec
// Soldered memory is never offered as an upgrade. Unknown inputs produce
// no advice rather than wrong advice. Pure, never throws.

import tiers from '../data/buy-tiers.json' with { type: 'json' };
import { msg, type Msg } from './fields.ts';
import type { HardwareFacts } from './hardware-facts.ts';
import type { PlatformAge } from './platform-age.ts';
import { needsFor, type Verdict } from './verdict.ts';

export type TierKey = 'eco' | 'mid' | 'high' | 'pro';
export type Ceiling = 'worth' | 'limited' | 'not_worth' | 'unknown';

export interface ShoppingSpec {
  ramGB: number;
  storageGB: number;
  cpuNotBeforeYear: number | null;
  dedicatedGpu: boolean;
  vramGB: number | null;
  virtualization: boolean;
  upgradeableRam: true;
}

export type Recommendations =
  | {
      status: 'ok';
      inside: Msg[];
      ceiling: { level: Ceiling; message: Msg };
      freeFixes: Msg[];
      recommendedTier: TierKey | null;
      tiers: typeof tiers.tiers;
      tiersReviewedAt: string;
      currency: string;
      shopping: ShoppingSpec | null;
    }
  | { status: 'unknown'; reason: 'internal_error' };

const FREE_FIXES = ['restart', 'startup_apps', 'system_files', 'drivers', 'power_plan', 'one_antivirus'].map((k) =>
  msg(`reco.free.${k}`),
);

export function recommendTier(profileKey: string, aiKey: string): TierKey | null {
  const needs = needsFor(profileKey, aiKey);
  if (!needs) return null;
  const r = tiers.recommendRule;
  const heavy = r.heavyProfiles.includes(profileKey);
  const pick = aiKey === 'local' ? (heavy ? r.localAiHeavy : r.localAi) : heavy ? r.heavy : needs.ramGB.good >= 32 ? r.ramGood32 : r.default;
  return pick as TierKey;
}

function insideUpgrades(f: HardwareFacts, profileKey: string, aiKey: string): Msg[] {
  const out: Msg[] = [];
  const needs = needsFor(profileKey, aiKey);
  const ram = f.ramGB.status === 'ok' ? f.ramGB.value : null;
  const belowGood = needs !== null && ram !== null && ram < needs.ramGB.good;

  if (f.memorySoldered.status === 'ok' && f.memorySoldered.value === 'soldered') {
    out.push(msg('reco.inside.ram_soldered'));
  } else if (belowGood && needs) {
    const type = f.memoryType.status === 'ok' ? f.memoryType.name : '';
    if (f.memorySoldered.status !== 'ok') {
      out.push(msg('reco.inside.ram_check_manual', { target: needs.ramGB.good }));
    } else if (f.memorySoldered.value === 'partially_soldered') {
      out.push(msg('reco.inside.ram_partial', { target: needs.ramGB.good, type }));
    } else {
      const total = f.memorySlots.total.status === 'ok' ? f.memorySlots.total.value : null;
      const used = f.memorySlots.used.status === 'ok' ? f.memorySlots.used.value : null;
      const free = total !== null && used !== null ? Math.max(total - used, 0) : null;
      if (free !== null && free > 0) out.push(msg('reco.inside.ram_add', { free, type, target: needs.ramGB.good }));
      else {
        const max = f.memorySlots.maxGB.status === 'ok' ? f.memorySlots.maxGB.value : null;
        out.push(max !== null ? msg('reco.inside.ram_replace', { maxGB: max, type }) : msg('reco.inside.ram_replace_unknown_max', { type }));
      }
    }
  }

  if (f.storage.status === 'ok') {
    if (f.storage.value.hasHdd) out.push(msg('reco.inside.storage_hdd_to_ssd'));
    else if (f.storage.value.hasEmmc && !f.storage.value.hasSsd) out.push(msg('reco.inside.storage_emmc'));
    else if (!f.storage.value.hasNvme) out.push(msg('reco.inside.storage_sata_to_nvme'));
  }
  if (f.lowSpaceVolumes.status === 'ok' && f.lowSpaceVolumes.value.length > 0) {
    out.push(msg('reco.inside.free_space', { volumes: f.lowSpaceVolumes.value.map((v) => v.id).join(', ') }));
  }
  if (needs?.virtualization && f.virtualization.status === 'ok' && !f.virtualization.value) {
    out.push(msg('reco.inside.enable_virtualization'));
  }
  if (f.batteryHealthPct.status === 'ok' && f.batteryHealthPct.value < tiers.batteryReplacePct) {
    out.push(msg('reco.inside.battery_replace', { pct: f.batteryHealthPct.value }));
  }
  return out;
}

function ceilingOf(age: PlatformAge): { level: Ceiling; message: Msg } {
  if (age.status !== 'ok' || age.ageMonths === null) return { level: 'unknown', message: msg('reco.ceiling.unknown') };
  const years = Math.floor(age.ageMonths / 12);
  const c = tiers.upgradeCeiling;
  if (age.ageMonths >= c.notWorthMonths) return { level: 'not_worth', message: msg('reco.ceiling.not_worth', { years }) };
  if (age.ageMonths >= c.limitedMonths) return { level: 'limited', message: msg('reco.ceiling.limited', { year: age.year }) };
  return { level: 'worth', message: msg('reco.ceiling.worth', { year: age.year }) };
}

function shoppingSpec(v: Verdict, aiKey: string, nowYear: number | null): ShoppingSpec | null {
  if (v.status !== 'ok') return null;
  const floorYear = v.needs.cpuFloorDate ? Number(v.needs.cpuFloorDate.slice(0, 4)) : null;
  const recentYear = nowYear === null ? null : nowYear - tiers.shopping.cpuMaxAgeYears;
  const cpuNotBeforeYear = floorYear === null ? recentYear : recentYear === null ? floorYear : Math.max(floorYear, recentYear);
  const dedicatedGpu = v.needs.dedicatedGpu || aiKey === 'local';
  return {
    ramGB: v.needs.ramGB.good,
    storageGB: Math.max(tiers.shopping.storageGB, v.needs.storageFloorGB),
    cpuNotBeforeYear,
    dedicatedGpu,
    vramGB: dedicatedGpu ? tiers.shopping.vramGB : null,
    virtualization: v.needs.virtualization,
    upgradeableRam: true,
  };
}

export function recommendations(
  f: HardwareFacts,
  age: PlatformAge,
  v: Verdict,
  profileKey: string,
  aiKey: string,
  nowYear: number | null,
): Recommendations {
  try {
    return {
      status: 'ok',
      inside: insideUpgrades(f, profileKey, aiKey),
      ceiling: ceilingOf(age),
      freeFixes: FREE_FIXES,
      recommendedTier: recommendTier(profileKey, aiKey),
      tiers: tiers.tiers,
      tiersReviewedAt: tiers.reviewedAt,
      currency: tiers.currency,
      shopping: shoppingSpec(v, aiKey, nowYear),
    };
  } catch {
    return { status: 'unknown', reason: 'internal_error' };
  }
}
