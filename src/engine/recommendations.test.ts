import { describe, expect, it } from 'vitest';
import { recommendTier, recommendations, type Recommendations } from './recommendations.ts';
import { hardwareFacts } from './hardware-facts.ts';
import { platformAge } from './platform-age.ts';
import { verdict } from './verdict.ts';
import { FIXTURE_NAMES, fixture } from '../../tests/helpers/fixtures.ts';
import { mutate, rng } from '../../tests/helpers/fuzz.ts';
import type { Snapshot } from '../../schema/src/snapshot.ts';
import tiers from '../data/buy-tiers.json' with { type: 'json' };

const NOW = '2026-06';
const reco = (s: Snapshot, profile = 'dev', ai = 'cloud') => {
  const f = hardwareFacts(s);
  const r = recommendations(f, platformAge(s, NOW), verdict(f, profile, ai), profile, ai, 2026);
  if (r.status !== 'ok') throw new Error();
  return r;
};
const keys = (r: Extract<Recommendations, { status: 'ok' }>) => r.inside.map((m) => m.key);

describe('upgrades inside this laptop', () => {
  it('soldered memory is never offered as an upgrade (real 4700U, LPDDR4)', () => {
    const k = keys(reco(fixture('real-ryzen-4700u'), 'dev'));
    expect(k).toContain('reco.inside.ram_soldered');
    expect(k).not.toContain('reco.inside.ram_add');
    expect(k).not.toContain('reco.inside.ram_replace');
  });

  it('2012 laptop: replace HDD, replace RAM (slots full), battery at 40%', () => {
    const r = reco(fixture('synth-2012-i7-3630qm'), 'dev');
    expect(keys(r)).toEqual(
      expect.arrayContaining(['reco.inside.ram_replace', 'reco.inside.storage_hdd_to_ssd', 'reco.inside.battery_replace']),
    );
  });

  it('a free slot is offered when there is one (2018, 1 module in 1 slot -> replace; 2 slots -> add)', () => {
    const s = fixture('synth-2018-i7-8550u');
    expect(keys(reco(s))).toContain('reco.inside.ram_replace');
    s.memory.arraySlots = { value: 2, status: 'ok', source: 't' };
    expect(reco(s).inside).toContainEqual({ key: 'reco.inside.ram_add', params: { free: 1, type: 'DDR4', target: 32 } });
  });

  it('SATA SSD suggests NVMe', () => {
    expect(keys(reco(fixture('synth-2018-i7-8550u')))).toContain('reco.inside.storage_sata_to_nvme');
  });

  it('virtualization advice only for work that needs it', () => {
    const s = fixture('synth-i7-1360p');
    s.cpu.virtualizationFirmwareEnabled = { value: false, status: 'ok', source: 't' };
    expect(keys(reco(s, 'virt_lab'))).toContain('reco.inside.enable_virtualization');
    expect(keys(reco(s, 'office'))).not.toContain('reco.inside.enable_virtualization');
  });

  it('unknown soldered state: advise checking, never a confident upgrade', () => {
    const s = fixture('synth-2018-i7-8550u');
    s.memory.modules.value = s.memory.modules.value.map((m) => ({ ...m, formFactor: 0 }));
    s.cpu.name = { value: 'Some Future CPU 2030', status: 'ok', source: 't' };
    expect(keys(reco(s))).toContain('reco.inside.ram_check_manual');
  });
});

describe('ceiling and buying tier', () => {
  it('the 2012 platform is not worth upgrading; 2023 is', () => {
    expect(reco(fixture('synth-2012-i7-3630qm')).ceiling.level).toBe('not_worth');
    expect(reco(fixture('synth-i7-1360p')).ceiling.level).toBe('worth');
  });

  it('tier rule from buy-tiers.json', () => {
    expect(recommendTier('office', 'cloud')).toBe('eco');
    expect(recommendTier('dev', 'agents')).toBe('mid');
    expect(recommendTier('virt_lab', 'cloud')).toBe('high');
    expect(recommendTier('office', 'local')).toBe('high');
    expect(recommendTier('media', 'local')).toBe('pro');
    expect(recommendTier('nope', 'cloud')).toBeNull();
  });

  it('tiers carry reviewedAt so stale prices are visible', () => {
    const r = reco(fixture('synth-i7-1360p'));
    expect(r.tiersReviewedAt).toBe(tiers.reviewedAt);
    expect(r.tiers.map((t) => t.key)).toEqual(['eco', 'mid', 'high', 'pro']);
  });

  it('shopping spec: CPU not older than 2 years, GPU when local AI', () => {
    const r = reco(fixture('synth-i7-1360p'), 'office', 'local');
    expect(r.shopping).toMatchObject({ ramGB: 64, cpuNotBeforeYear: 2024, dedicatedGpu: true, vramGB: 8 });
  });
});

describe('never throws', () => {
  it('on mutated fixtures and mismatched inputs', () => {
    const r = rng(51);
    for (const name of FIXTURE_NAMES) {
      for (let i = 0; i < 30; i++) {
        const s = mutate(fixture(name), r) as Snapshot;
        const f = hardwareFacts(s);
        const out = recommendations(f, platformAge(s, NOW), verdict(f, 'dev', 'local'), 'dev', 'local', 2026);
        expect(out.status).toBe('ok');
      }
    }
    expect(recommendations(null as never, null as never, null as never, 'x', 'y', null).status).toBe('unknown');
  });
});
