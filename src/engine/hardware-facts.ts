// Derived hardware facts shared by AI readiness, the verdict and the
// recommendations (ADR 0010). Reads the normalized snapshot, interprets raw
// codes through src/data, and gives every fact an explicit status. Pure,
// never throws: a failure in one fact leaves the others intact.

import gpuClasses from '../data/gpu-classes.json' with { type: 'json' };
import { identifyCpu, type CpuIdentity } from './cpu-generation.ts';
import {
  GiB,
  at,
  boolField,
  fact,
  finite,
  hresult,
  listField,
  missing,
  numField,
  own,
  round1,
  strField,
  type Fact,
} from './fields.ts';
import { memoryType, type MemoryTypeResult } from './memory-type.ts';
import { safeText } from './safe-text.ts';

export type StorageKind = 'nvme' | 'sata_ssd' | 'ssd_other' | 'emmc' | 'hdd';
export interface StorageFact {
  /** The best internal disk's class. */
  best: StorageKind;
  hasHdd: boolean;
  /** A real SSD (NVMe, SATA or other bus). eMMC is NOT counted here. */
  hasSsd: boolean;
  /** eMMC / SD storage (BusType 12 or 13): solid state, but far slower than an SSD. */
  hasEmmc: boolean;
  hasNvme: boolean;
  /** Size of the largest internal disk, GB (decimal-free GiB). */
  largestGB: number | null;
}

export type GpuClass = 'integrated' | 'discrete' | 'unknown';
export interface GpuFact {
  name: string;
  class: GpuClass;
  /** Dedicated video memory in GiB, null when it could not be read. */
  vramGB: number | null;
}

export type MemoryArchitecture = 'discrete' | 'integrated' | 'unified';
export type Soldered = 'soldered' | 'partially_soldered' | 'socketed';

export interface HardwareFacts {
  cpu: CpuIdentity;
  threads: Fact<number>;
  cores: Fact<number>;
  /** Installed memory in GB; from modules when readable, else visible memory. */
  ramGB: Fact<number>;
  ramBasis: 'modules' | 'visible' | null;
  ramUsedPct: Fact<number>;
  memoryType: MemoryTypeResult;
  memorySoldered: Fact<Soldered>;
  memorySlots: { total: Fact<number>; used: Fact<number>; maxGB: Fact<number> };
  storage: Fact<StorageFact>;
  gpus: GpuFact[];
  gpuListStatus: Fact<null>['status'] | 'ok';
  discreteGpu: GpuFact | null;
  memoryArchitecture: Fact<MemoryArchitecture>;
  virtualization: Fact<boolean>;
  virtualizationBasis: 'firmware' | 'hypervisor' | null;
  npuDevices: Fact<string[]>;
  npuTops: Fact<number>;
  batteryHealthPct: Fact<number>;
  lowSpaceVolumes: Fact<LowSpaceVolume[]>;
}

const compile = (patterns: string[]): RegExp[] =>
  patterns.flatMap((p) => {
    try {
      return [new RegExp(p, 'i')];
    } catch {
      return [];
    }
  });

const IGNORE = compile(gpuClasses.ignorePatterns);
const INTEGRATED = compile(gpuClasses.integratedPatterns);
const DISCRETE = compile(gpuClasses.discreteNamePatterns);
const DISCRETE_VENDORS = new Set(gpuClasses.discreteVendorIds.map((h) => hresult(h) >>> 0));

/** Integer GiB for sizes, keeping one decimal below 10 (e.g. 0.5 GB). */
const gib = (bytes: number): number => (bytes >= 10 * GiB ? Math.round(bytes / GiB) : round1(bytes / GiB));

export function classifyGpu(g: unknown): GpuFact | null {
  const name = safeText(own(g, 'name'), 200);
  if (IGNORE.some((re) => re.test(name))) return null;
  const dedicated = finite(own(g, 'dedicatedVideoMemoryBytes'));
  const registry = finite(own(g, 'registryMemoryBytes'));
  const bytes = dedicated !== null && dedicated > 0 ? dedicated : registry !== null && registry > 0 ? registry : null;
  const vramGB = bytes === null ? null : gib(bytes);
  const vendor = finite(own(g, 'vendorId'));

  let cls: GpuClass;
  if (INTEGRATED.some((re) => re.test(name))) cls = 'integrated';
  else if (DISCRETE.some((re) => re.test(name))) cls = 'discrete';
  else if (vendor !== null && DISCRETE_VENDORS.has(vendor >>> 0)) cls = 'discrete';
  else if (vramGB !== null) cls = vramGB >= gpuClasses.discreteMinDedicatedGiB ? 'discrete' : 'integrated';
  else cls = 'unknown';
  return { name, class: cls, vramGB: cls === 'integrated' ? null : vramGB };
}

function storageFact(snapshot: unknown): Fact<StorageFact> {
  const disks = listField(at(snapshot, 'disks'));
  if (disks.status !== 'ok') return missing(disks.status);
  let hasHdd = false;
  let hasSsd = false;
  let hasNvme = false;
  let hasEmmc = false;
  let other = false;
  let largest: number | null = null;
  for (const d of disks.value) {
    const bus = finite(own(d, 'busType'));
    if (bus === 7) continue; // USB: external, not the laptop's own storage
    const media = finite(own(d, 'mediaType'));
    const size = finite(own(d, 'sizeBytes'));
    if (size !== null && size > 0) largest = Math.max(largest ?? 0, size);
    // Schema contract on Disk.busType: eMMC is told apart by bus alone,
    // because Windows usually reports it as MediaType 4 ("SSD") as well.
    if (bus === 12 || bus === 13) hasEmmc = true;
    else if (media === 3) hasHdd = true;
    else if (bus === 17) {
      hasSsd = true;
      hasNvme = true;
    } else if (media === 4 || media === 5) {
      hasSsd = true;
      if (bus !== 11) other = true;
    }
  }
  if (!hasHdd && !hasSsd && !hasEmmc) return missing('unknown');
  const best: StorageKind = hasNvme ? 'nvme' : hasSsd ? (other ? 'ssd_other' : 'sata_ssd') : hasEmmc ? 'emmc' : 'hdd';
  return fact({ best, hasHdd, hasSsd, hasEmmc, hasNvme, largestGB: largest === null ? null : Math.round(largest / GiB) });
}

function ramFacts(snapshot: unknown): { ramGB: Fact<number>; basis: 'modules' | 'visible' | null } {
  const modules = listField(at(snapshot, 'memory', 'modules'));
  if (modules.status === 'ok' && modules.value.length > 0) {
    const sizes = modules.value.map((m) => finite(own(m, 'capacityBytes')));
    if (sizes.every((s): s is number => s !== null && s > 0)) {
      return { ramGB: fact(Math.round(sizes.reduce((a, b) => a + b, 0) / GiB)), basis: 'modules' };
    }
  }
  const visible = numField(at(snapshot, 'memory', 'totalVisibleBytes'));
  if (visible.status === 'ok' && visible.value > 0) return { ramGB: fact(Math.round(visible.value / GiB)), basis: 'visible' };
  return { ramGB: missing(visible.status === 'ok' ? 'unknown' : visible.status), basis: null };
}

/** SMBIOS FormFactor codes for removable modules: 8 DIMM, 12 SODIMM. */
const SOCKETED_FORM_FACTORS = new Set([8, 12]);

function solderedFact(snapshot: unknown, cpu: CpuIdentity, type: MemoryTypeResult): Fact<Soldered> {
  if (cpu.status === 'ok' && cpu.record.memorySoldered) return fact('soldered');
  if (type.status === 'ok' && type.lowPower) return fact('soldered');
  const modules = listField(at(snapshot, 'memory', 'modules'));
  if (modules.status !== 'ok') return missing(modules.status);
  const forms = modules.value.map((m) => finite(own(m, 'formFactor')));
  if (forms.length === 0 || forms.some((f) => f === null || f === 0)) return missing('unknown');
  const socketed = forms.filter((f) => f !== null && SOCKETED_FORM_FACTORS.has(f)).length;
  if (socketed === forms.length) return fact('socketed');
  return fact(socketed === 0 ? 'soldered' : 'partially_soldered');
}

function memoryTypeOf(snapshot: unknown): MemoryTypeResult {
  const modules = listField(at(snapshot, 'memory', 'modules'));
  if (modules.status !== 'ok') return { status: 'unavailable' };
  for (const m of modules.value) {
    const r = memoryType(finite(own(m, 'smbiosMemoryType')));
    if (r.status === 'ok') return r;
  }
  const first = modules.value[0];
  return first === undefined ? { status: 'unavailable' } : memoryType(finite(own(first, 'smbiosMemoryType')));
}

function batteryHealth(snapshot: unknown): Fact<number> {
  const present = boolField(at(snapshot, 'battery', 'present'));
  if (present.status !== 'ok') return missing(present.status);
  if (!present.value) return missing('unavailable');
  const design = numField(at(snapshot, 'battery', 'designCapacityMWh'));
  const full = numField(at(snapshot, 'battery', 'fullChargeCapacityMWh'));
  if (design.status !== 'ok') return missing(design.status);
  if (full.status !== 'ok') return missing(full.status);
  if (design.value <= 0 || full.value < 0) return missing('unknown');
  return fact(Math.round((full.value / design.value) * 100));
}

/**
 * How urgent an alert is: 1 attention, 2 high, 3 critical. The UI draws
 * each level in its own colour (amber, orange, red) and decides nothing.
 */
export type AlertLevel = 1 | 2 | 3;

export interface LowSpaceVolume {
  id: string;
  usedPct: number;
  level: AlertLevel;
}

/** Used-space thresholds for each level; below the first, no alert. */
const LOW_SPACE_LEVELS: ReadonlyArray<readonly [number, AlertLevel]> = [[95, 3], [90, 2], [85, 1]];

function lowSpace(snapshot: unknown): Fact<LowSpaceVolume[]> {
  const vols = listField(at(snapshot, 'volumes'));
  if (vols.status !== 'ok') return missing(vols.status);
  const out: LowSpaceVolume[] = [];
  for (const v of vols.value) {
    const size = finite(own(v, 'sizeBytes'));
    const free = finite(own(v, 'freeBytes'));
    if (size === null || free === null || size <= 0 || free < 0) continue;
    const usedPct = Math.round(((size - free) / size) * 100);
    const level = LOW_SPACE_LEVELS.find(([min]) => usedPct >= min)?.[1];
    if (level !== undefined) out.push({ id: safeText(own(v, 'deviceId'), 40), usedPct, level });
  }
  return fact(out);
}

const guard = <T>(f: () => Fact<T>): Fact<T> => {
  try {
    return f();
  } catch {
    return missing('unknown');
  }
};

export function hardwareFacts(snapshot: unknown): HardwareFacts {
  let cpu: CpuIdentity;
  try {
    cpu = identifyCpu(strField(at(snapshot, 'cpu', 'name')).value ?? undefined);
  } catch {
    cpu = identifyCpu(undefined);
  }

  let ram: { ramGB: Fact<number>; basis: 'modules' | 'visible' | null } = { ramGB: missing('unknown'), basis: null };
  try {
    ram = ramFacts(snapshot);
  } catch {
    // keep unknown
  }

  let type: MemoryTypeResult = { status: 'unavailable' };
  try {
    type = memoryTypeOf(snapshot);
  } catch {
    // keep unavailable
  }

  let gpus: GpuFact[] = [];
  const gpuList = listField(at(snapshot, 'gpus'));
  try {
    if (gpuList.status === 'ok') gpus = gpuList.value.map(classifyGpu).filter((g): g is GpuFact => g !== null);
  } catch {
    gpus = [];
  }
  const discrete =
    gpus
      .filter((g) => g.class === 'discrete')
      .sort((a, b) => (b.vramGB ?? -1) - (a.vramGB ?? -1))[0] ?? null;

  const memoryArchitecture = guard<MemoryArchitecture>(() => {
    if (cpu.status === 'ok' && cpu.record.unifiedMemory) return fact('unified');
    if (discrete) return fact('discrete');
    if (gpuList.status !== 'ok') return missing(gpuList.status);
    if (gpus.some((g) => g.class === 'unknown')) return missing('unknown');
    return fact('integrated');
  });

  // Windows reports VirtualizationFirmwareEnabled = false while a hypervisor
  // (Hyper-V, WSL2, VBS) is running, because the hypervisor owns VT-x. A
  // running hypervisor proves virtualization is enabled.
  let virtualizationBasis: 'firmware' | 'hypervisor' | null = null;
  const virtualization = guard<boolean>(() => {
    const hv = boolField(at(snapshot, 'cpu', 'hypervisorPresent'));
    if (hv.status === 'ok' && hv.value) {
      virtualizationBasis = 'hypervisor';
      return fact(true);
    }
    const fw = boolField(at(snapshot, 'cpu', 'virtualizationFirmwareEnabled'));
    if (fw.status === 'ok') virtualizationBasis = 'firmware';
    return fw;
  });

  const npuDevices = guard<string[]>(() => {
    const l = listField(at(snapshot, 'computeAccelerators'));
    if (l.status !== 'ok') return missing(l.status);
    return fact(l.value.map((d) => safeText(own(d, 'name'), 200)).filter((n) => n !== ''));
  });

  const npuTops = guard<number>(() =>
    cpu.status !== 'ok' ? missing('unknown') : cpu.record.npuTops === null ? missing('unknown') : fact(cpu.record.npuTops),
  );

  const ramUsedPct = guard<number>(() => {
    const total = numField(at(snapshot, 'memory', 'totalVisibleBytes'));
    const avail = numField(at(snapshot, 'memory', 'availableBytes'));
    if (total.status !== 'ok') return missing(total.status);
    if (avail.status !== 'ok') return missing(avail.status);
    if (total.value <= 0 || avail.value < 0 || avail.value > total.value) return missing('unknown');
    return fact(Math.round(((total.value - avail.value) / total.value) * 100));
  });

  const slotsTotal = guard<number>(() => numField(at(snapshot, 'memory', 'arraySlots')));
  const slotsUsed = guard<number>(() => {
    const l = listField(at(snapshot, 'memory', 'modules'));
    return l.status === 'ok' ? fact(l.value.length) : missing(l.status);
  });
  const maxGB = guard<number>(() => {
    const kb = numField(at(snapshot, 'memory', 'arrayMaxCapacityKB'));
    return kb.status === 'ok' && kb.value > 0 ? fact(Math.round((kb.value * 1024) / GiB)) : kb.status === 'ok' ? missing('unknown') : kb;
  });

  return {
    cpu,
    threads: guard(() => numField(at(snapshot, 'cpu', 'threads'))),
    cores: guard(() => numField(at(snapshot, 'cpu', 'cores'))),
    ramGB: ram.ramGB,
    ramBasis: ram.basis,
    ramUsedPct,
    memoryType: type,
    memorySoldered: guard(() => solderedFact(snapshot, cpu, type)),
    memorySlots: { total: slotsTotal, used: slotsUsed, maxGB },
    storage: guard(() => storageFact(snapshot)),
    gpus,
    gpuListStatus: gpuList.status,
    discreteGpu: discrete,
    memoryArchitecture,
    virtualization,
    virtualizationBasis,
    npuDevices,
    npuTops,
    batteryHealthPct: guard(() => batteryHealth(snapshot)),
    lowSpaceVolumes: guard(() => lowSpace(snapshot)),
  };
}
