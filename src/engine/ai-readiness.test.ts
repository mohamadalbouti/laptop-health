import { describe, expect, it } from 'vitest';
import { aiReadiness, modelMemory } from './ai-readiness.ts';
import { hardwareFacts } from './hardware-facts.ts';
import { FIXTURE_NAMES, fixture } from '../../tests/helpers/fixtures.ts';
import { junk, mutate, rng } from '../../tests/helpers/fuzz.ts';

const ai = (name: string) => {
  const r = aiReadiness(hardwareFacts(fixture(name)));
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};
const tier = (r: ReturnType<typeof ai>, key: string) => r.tiers.find((t) => t.key === key)!;

describe('three memory cases, never folded together', () => {
  it('discrete: VRAM is the ceiling', () => {
    expect(ai('synth-2025-ryzen-ai-7-350').modelMemory).toEqual({ status: 'ok', mode: 'discrete', gb: 8, estimate: false });
  });

  it('integrated: half the RAM, marked as estimate (real 4700U)', () => {
    const r = ai('real-ryzen-4700u');
    expect(r.modelMemory).toMatchObject({ status: 'ok', mode: 'integrated_estimate', estimate: true });
  });

  it('unified: its own estimate, larger than the shared one (Ryzen AI Max)', () => {
    const s = fixture('synth-i7-1360p');
    s.cpu.name = { value: 'AMD RYZEN AI MAX+ 395 w/ Radeon 8060S', status: 'ok', source: 't' };
    s.gpus.value = [{ ...s.gpus.value[0]!, name: 'AMD Radeon(TM) 8060S Graphics', vendorId: 0x1002 }];
    s.memory.modules.value = [
      { ...s.memory.modules.value[0]!, capacityBytes: 64 * 1024 ** 3 },
      { ...s.memory.modules.value[0]!, capacityBytes: 64 * 1024 ** 3 },
    ];
    const f = hardwareFacts(s);
    expect(f.cpu.status).toBe('ok');
    expect(modelMemory(f)).toEqual({ status: 'ok', mode: 'unified_estimate', gb: 96, estimate: true });
  });
});

describe('unreadable VRAM affects the local tier only', () => {
  it('cloud and agents stay ok and correct', () => {
    const s = fixture('synth-2025-ryzen-ai-7-350');
    for (const g of s.gpus.value) {
      g.dedicatedVideoMemoryBytes = null;
      g.registryMemoryBytes = null;
    }
    const r = aiReadiness(hardwareFacts(s));
    if (r.status !== 'ok') throw new Error();
    expect(tier(r, 'cloud')).toMatchObject({ status: 'ok', level: 2 });
    expect(tier(r, 'agents')).toMatchObject({ status: 'ok', level: 2 });
    expect(tier(r, 'local')).toMatchObject({ status: 'unavailable', level: null, missing: ['vram'] });
    expect(r.modelSizes.every((m) => m.fits === null)).toBe(true);
  });
});

describe('tier levels', () => {
  it('2012 laptop: 8 GB, HDD', () => {
    const r = ai('synth-2012-i7-3630qm');
    expect(tier(r, 'cloud')).toMatchObject({ level: 1 });
    expect(tier(r, 'agents')).toMatchObject({ level: 0, message: { key: 'ai.tier.agents.bad_hdd' } });
    expect(tier(r, 'local')).toMatchObject({ level: 0 }); // 2 GB GT 650M
  });

  it('1360P: 16 GB, NVMe, 16 threads', () => {
    const r = ai('synth-i7-1360p');
    expect(tier(r, 'cloud')).toMatchObject({ level: 2 });
    expect(tier(r, 'agents')).toMatchObject({ level: 1 });
    expect(tier(r, 'local')).toMatchObject({ level: 1 }); // 8 GB shared estimate
  });

  it('model size table follows the model memory', () => {
    const r = ai('synth-2025-ryzen-ai-7-350');
    expect(r.modelSizes.map((m) => m.fits)).toEqual([true, true, false, false, false]);
  });

  it('missing RAM leaves cloud unavailable with the reason', () => {
    const s = fixture('synth-i7-1360p');
    s.memory.modules = { value: [], status: 'unavailable', source: 't' };
    s.memory.totalVisibleBytes = { value: null, status: 'unavailable', source: 't' };
    const r = aiReadiness(hardwareFacts(s));
    if (r.status !== 'ok') throw new Error();
    expect(tier(r, 'cloud')).toMatchObject({ status: 'unavailable', missing: ['ram'] });
  });
});

describe('NPU', () => {
  it('the warning that NPUs do not run open models is always present', () => {
    for (const name of FIXTURE_NAMES) {
      expect(ai(name).notes.map((n) => n.key)).toContain('ai.note.npu_not_for_local_models');
    }
  });

  it('Copilot+ needs 40 TOPS; unknown TOPS is null, not false', () => {
    expect(ai('synth-2025-ryzen-ai-7-350').npu).toMatchObject({ copilotPlus: true });
    expect(ai('synth-i7-1360p').npu).toMatchObject({ tops: 0, copilotPlus: false }); // Raptor Lake: no NPU
    const s = fixture('synth-i7-1360p');
    s.cpu.name = { value: 'Some Future CPU 2030', status: 'ok', source: 't' };
    const r = aiReadiness(hardwareFacts(s));
    expect(r).toMatchObject({ npu: { tops: null, copilotPlus: null } });
  });
});

describe('never throws', () => {
  it('fuzz', () => {
    const r = rng(21);
    for (let i = 0; i < 300; i++) {
      expect(['ok', 'unknown']).toContain(aiReadiness(hardwareFacts(junk(r))).status);
      expect(aiReadiness(junk(r) as never).status).toBe('unknown');
    }
    for (const name of FIXTURE_NAMES) {
      for (let i = 0; i < 50; i++) expect(aiReadiness(hardwareFacts(mutate(fixture(name), r))).status).toBe('ok');
    }
  });
});
