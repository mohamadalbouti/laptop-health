import { describe, expect, it } from 'vitest';
import { classifyGpu, hardwareFacts } from './hardware-facts.ts';
import { GiB } from './fields.ts';
import { FIXTURE_NAMES, fixture } from '../../tests/helpers/fixtures.ts';
import { junk, mutate, rng } from '../../tests/helpers/fuzz.ts';

const gpu = (name: string, vendorId: number | null, dedicatedGB: number | null, registryGB: number | null = null) => ({
  name,
  vendorId,
  dedicatedVideoMemoryBytes: dedicatedGB === null ? null : dedicatedGB * GiB,
  registryMemoryBytes: registryGB === null ? null : registryGB * GiB,
});

describe('GPU classification', () => {
  it('a Ryzen APU carve-out is integrated, not a 0.5 GB discrete card (real 4700U)', () => {
    expect(classifyGpu(gpu('AMD Radeon(TM) Graphics', null, null, 0.5))).toEqual({
      name: 'AMD Radeon(TM) Graphics',
      class: 'integrated',
      vramGB: null,
    });
  });
  it('integrated by name even with a large BIOS carve-out', () => {
    expect(classifyGpu(gpu('AMD Radeon(TM) 8060S Graphics', 0x1002, 32))?.class).toBe('integrated');
    expect(classifyGpu(gpu('AMD Radeon(TM) 860M Graphics', 0x1002, 2))?.class).toBe('integrated');
    expect(classifyGpu(gpu('Intel(R) Iris(R) Xe Graphics', 0x8086, 0.125))?.class).toBe('integrated');
    expect(classifyGpu(gpu('Intel(R) Arc(TM) Graphics', 0x8086, 0.125))?.class).toBe('integrated');
  });
  it('discrete by name or NVIDIA vendor id, with VRAM', () => {
    expect(classifyGpu(gpu('NVIDIA GeForce RTX 5060 Laptop GPU', 0x10de, 8))).toMatchObject({ class: 'discrete', vramGB: 8 });
    expect(classifyGpu(gpu('Intel(R) Arc(TM) A370M Graphics', 0x8086, 4))?.class).toBe('discrete');
    expect(classifyGpu(gpu('Some NVIDIA thing', 0x10de, null))).toMatchObject({ class: 'discrete', vramGB: null });
  });
  it('falls back to memory size, then unknown', () => {
    expect(classifyGpu(gpu('Mystery GPU', null, 6))?.class).toBe('discrete');
    expect(classifyGpu(gpu('Mystery GPU', null, 0.25))?.class).toBe('integrated');
    expect(classifyGpu(gpu('Mystery GPU', null, null))?.class).toBe('unknown');
  });
  it('virtual display adapters are ignored', () => {
    expect(classifyGpu(gpu('Microsoft Basic Display Adapter', null, null))).toBeNull();
  });
});

describe('facts from fixtures', () => {
  it('real 4700U: LPDDR4 is soldered, integrated graphics, 4700U identified', () => {
    const f = hardwareFacts(fixture('real-ryzen-4700u'));
    expect(f.cpu.status).toBe('ok');
    expect(f.memorySoldered).toEqual({ status: 'ok', value: 'soldered' });
    expect(f.discreteGpu).toBeNull();
    expect(f.memoryArchitecture).toEqual({ status: 'ok', value: 'integrated' });
  });

  it('2012 machine: HDD, SODIMM, discrete GT 650M', () => {
    const f = hardwareFacts(fixture('synth-2012-i7-3630qm'));
    expect(f.storage).toMatchObject({ status: 'ok', value: { best: 'hdd', hasHdd: true, hasSsd: false } });
    expect(f.memorySoldered).toEqual({ status: 'ok', value: 'socketed' });
    expect(f.discreteGpu).toMatchObject({ class: 'discrete', vramGB: 2 });
    expect(f.ramGB).toEqual({ status: 'ok', value: 8 });
    expect(f.ramBasis).toBe('modules');
    expect(f.batteryHealthPct).toEqual({ status: 'ok', value: 40 });
  });

  it('2018 machine: SATA SSD', () => {
    expect(hardwareFacts(fixture('synth-2018-i7-8550u')).storage).toMatchObject({ value: { best: 'sata_ssd' } });
  });

  it('2025 machine: NVMe, RTX 5060 8 GB, NPU listed', () => {
    const f = hardwareFacts(fixture('synth-2025-ryzen-ai-7-350'));
    expect(f.storage).toMatchObject({ value: { best: 'nvme', largestGB: 1024 } });
    expect(f.discreteGpu).toMatchObject({ vramGB: 8 });
    expect(f.memoryArchitecture.value).toBe('discrete');
    expect(f.npuDevices).toEqual({ status: 'ok', value: ['NPU Compute Accelerator Device'] });
    expect(f.npuTops.status).toBe('ok');
  });

  it('a running hypervisor proves virtualization is on, even when firmware reports false', () => {
    const s = fixture('synth-i7-1360p');
    s.cpu.virtualizationFirmwareEnabled = { value: false, status: 'ok', source: 't' };
    s.cpu.hypervisorPresent = { value: true, status: 'ok', source: 't' };
    const f = hardwareFacts(s);
    expect(f.virtualization).toEqual({ status: 'ok', value: true });
    expect(f.virtualizationBasis).toBe('hypervisor');
  });

  it('USB disks do not count as the laptop storage', () => {
    const s = fixture('synth-2012-i7-3630qm');
    s.disks.value.push({ ...s.disks.value[0]!, mediaType: 4, busType: 7 });
    expect(hardwareFacts(s).storage).toMatchObject({ value: { best: 'hdd' } });
  });

  it('missing lists give the list status, not a guess', () => {
    const s = fixture('synth-i7-1360p');
    s.disks = { value: [], status: 'unavailable', source: 't' };
    s.gpus = { value: [], status: 'unavailable', source: 't' };
    const f = hardwareFacts(s);
    expect(f.storage).toEqual({ status: 'unavailable', value: null });
    expect(f.memoryArchitecture).toEqual({ status: 'unavailable', value: null });
  });
});

describe('never throws', () => {
  it('on junk and on mutated fixtures', () => {
    const r = rng(11);
    for (let i = 0; i < 500; i++) expect(() => hardwareFacts(junk(r))).not.toThrow();
    for (const name of FIXTURE_NAMES) {
      const base = fixture(name);
      for (let i = 0; i < 100; i++) expect(() => hardwareFacts(mutate(base, r))).not.toThrow();
    }
  });
});

describe('low free space: three alert levels (attention, high, critical)', () => {
  const withVolumes = (usedPcts: number[]) => {
    const s = structuredClone(fixture('synth-i7-1360p')) as Record<string, unknown>;
    s.volumes = {
      status: 'ok',
      source: 'synthetic',
      value: usedPcts.map((pct, i) => ({
        deviceId: `${String.fromCharCode(67 + i)}:`, label: null, fileSystem: 'NTFS',
        sizeBytes: 1000 * GiB, freeBytes: (1000 - pct * 10) * GiB,
      })),
    };
    return s;
  };

  it('85 to 89% is attention (1), 90 to 94% high (2), 95% and up critical (3)', () => {
    const f = hardwareFacts(withVolumes([84, 85, 89, 90, 94, 95, 100]));
    expect(f.lowSpaceVolumes.status).toBe('ok');
    if (f.lowSpaceVolumes.status !== 'ok') return;
    expect(f.lowSpaceVolumes.value.map((v) => [v.usedPct, v.level])).toEqual([
      [85, 1], [89, 1], [90, 2], [94, 2], [95, 3], [100, 3],
    ]);
  });
});
