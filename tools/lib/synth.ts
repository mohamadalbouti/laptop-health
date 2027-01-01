// Synthetic fixtures (ADR 0006). Every value here is invented; nothing is
// copied from a real machine except where `realHardware` is passed in,
// which must come from the sanitizer.
//
// Raw codes used below (the engine maps them via src/data):
//   SMBIOSMemoryType 24 DDR3, 26 DDR4, 30 LPDDR4 (LPDDR4X reports as 30),
//                    34 DDR5, 35 LPDDR5
//   FormFactor 12 SODIMM, 1 Other (typical for soldered LPDDR)
//   MSFT_PhysicalDisk MediaType 3 HDD, 4 SSD; BusType 11 SATA, 17 NVMe
//   WinVerifyTrust 0 trusted, -2146762496 (0x800B0100) TRUST_E_NOSIGNATURE

import { SCHEMA_VERSION, type Snapshot } from '../../schema/src/snapshot.ts';
import type { FieldStatus } from '../../schema/src/field.ts';
import { CH } from '../../tests/helpers/chars.ts';

type Proc = Snapshot['sample']['processes']['value'][number];
type Tcp = Snapshot['sample']['tcpConnections']['value'][number];
type Module = Snapshot['memory']['modules']['value'][number];
type Gpu = Snapshot['gpus']['value'][number];
type Disk = Snapshot['disks']['value'][number];
type Access = NonNullable<Proc['access']>;
type Target = NonNullable<Snapshot['autostart']['scheduledTasks']['value'][number]['targets']>[number];

/** Kernel probe answers (schema v3, ADR 0012 §1). */
export const PROTECTED: Access = { check: 'checked', folder: [], file: [] };
export const USER_WRITABLE: Access = { check: 'checked', folder: ['add_file', 'delete_child'], file: ['write_data', 'delete'] };
const NO_ACCESS: Access = { check: 'no_path', folder: null, file: null };

/** A resolved persistence target (schema v3, ADR 0012 §2). */
export const target = (t: Partial<Target> & { path: string }): Target => ({
  action: 0,
  role: 'executable',
  resolution: 'as_written',
  access: PROTECTED,
  signature: { check: 'checked', trustResult: 0 },
  ...t,
});

const DEFENDER = 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18.25090.3009-0\\MpCmdRun.exe';
export const POWERSHELL = 'C:\\Windows\\system32\\WindowsPowerShell\\v1.0\\powershell.exe';
const SMB1_SCRIPT_RAW = '%windir%\\system32\\WindowsPowerShell\\v1.0\\Modules\\SmbShare\\DisableUnusedSmb1.ps1';
const SMB1_SCRIPT = 'C:\\Windows\\system32\\WindowsPowerShell\\v1.0\\Modules\\SmbShare\\DisableUnusedSmb1.ps1';

export const COLLECTED_AT = '2026-06-01T12:00:00Z';
const UPTIME_HOURS = 30;
const SRC = 'synthetic';
const GiB = 1024 ** 3;
export const TRUST_E_NOSIGNATURE = -2146762496;

const ok = <T>(value: T, source = SRC) => ({ value, status: 'ok' as FieldStatus, source });
const na = (source = 'elevated_helper') => ({ value: null, status: 'needs_admin' as FieldStatus, source });
const un = (source = SRC) => ({ value: null, status: 'unavailable' as FieldStatus, source });
const list = <T>(value: T[], source = SRC) => ({ value, status: 'ok' as FieldStatus, source });

const hoursBefore = (iso: string, h: number) => new Date(Date.parse(iso) - h * 3_600_000).toISOString();

export interface HardwareSpec {
  cpuName: string;
  cpuManufacturer: string;
  cores: number;
  threads: number;
  maxClockMHz: number;
  model: string;
  biosDate: string;
  installDate: string;
  memoryGB: number;
  modules: Module[];
  slots: number;
  gpus: Gpu[];
  npu?: string;
  disk: { mediaType: number; busType: number; sizeGB: number };
  /** Present only in fixtures collected with the elevated helper. */
  elevated?: { tpm: boolean; tpmVersion?: string; wearPct: number; powerOnHours: number };
  battery: { designMWh: number; fullMWh: number; cycles: number } | null;
}

export const module = (sizeGB: number, smbiosMemoryType: number, speed: number, formFactor = 12, slot = 'DIMM 0'): Module => ({
  slot,
  bank: 'BANK 0',
  capacityBytes: sizeGB * GiB,
  speedMTs: speed,
  configuredSpeedMTs: speed,
  smbiosMemoryType,
  formFactor,
  manufacturer: 'Synthetic',
  partNumber: 'SYN-MEM',
});

export const gpu = (name: string, vendorId: number, dedicatedGB: number): Gpu => ({
  name,
  vendorId,
  dedicatedVideoMemoryBytes: dedicatedGB * GiB,
  sharedSystemMemoryBytes: 8 * GiB,
  registryMemoryBytes: dedicatedGB > 0 ? dedicatedGB * GiB : null,
  driverVersion: '31.0.101.5186',
  driverDate: '2025-01-15',
  horizontalResolution: 1920,
  verticalResolution: 1080,
  refreshRateHz: 60,
});

const NVME_LOG = 'ioctl:nvme_health_log';

export function hardware(spec: HardwareSpec): Snapshot {
  const e = spec.elevated;
  const disk: Disk = {
    friendlyName: 'Synthetic Disk',
    mediaType: spec.disk.mediaType,
    busType: spec.disk.busType,
    sizeBytes: spec.disk.sizeGB * GiB,
    healthStatus: 0,
    wearPct: e ? ok(e.wearPct, 'elevated_helper') : na(),
    temperatureC: e ? ok(38, 'elevated_helper') : na(),
    powerOnHours: e ? ok(e.powerOnHours, 'elevated_helper') : na(),
    readErrorsTotal: e ? ok(0, 'elevated_helper') : na(),
    mediaErrorsTotal: spec.disk.busType === 17 ? ok(0, NVME_LOG) : { value: null, status: 'unavailable', source: NVME_LOG, reason: 'not_supported' },
  };
  const b = spec.battery;
  return {
    schemaVersion: SCHEMA_VERSION,
    collectedAt: COLLECTED_AT,
    collector: {
      name: 'synthetic',
      version: '0',
      platform: 'windows',
      elevated: e !== undefined,
      sessionId: 1,
      stageTimings: list([
        { stage: 'hardware', ms: 900, status: 'ok' },
        { stage: 'sample', ms: 3000, status: 'ok' },
      ]),
    },
    system: {
      osCaption: ok('Microsoft Windows 11 Home'),
      osBuild: ok('26100'),
      osArchitecture: ok('64-bit'),
      installDate: ok(spec.installDate),
      systemManufacturer: ok('Contoso'),
      systemModel: ok(spec.model),
      motherboard: ok(`${spec.model} Board`),
      biosVendor: ok('Contoso Firmware'),
      biosVersion: ok('1.00'),
      biosReleaseDate: ok(spec.biosDate),
      uptimeHours: ok(UPTIME_HOURS),
    },
    cpu: {
      name: ok(spec.cpuName),
      manufacturer: ok(spec.cpuManufacturer),
      cores: ok(spec.cores),
      threads: ok(spec.threads),
      maxClockMHz: ok(spec.maxClockMHz),
      currentClockMHz: ok(spec.maxClockMHz),
      l2CacheKB: ok(spec.cores * 512),
      l3CacheKB: ok(8192),
      loadPct: ok(12),
      virtualizationFirmwareEnabled: ok(true),
      hypervisorPresent: ok(false),
    },
    memory: {
      totalVisibleBytes: ok(Math.round(spec.memoryGB * 0.97 * GiB)),
      availableBytes: ok(Math.round(spec.memoryGB * 0.5 * GiB)),
      arraySlots: ok(spec.slots),
      arrayMaxCapacityKB: ok(64 * 1024 * 1024),
      modules: list(spec.modules),
      pagefileAllocatedMB: ok(4096),
      pagefileCurrentUsageMB: ok(200),
    },
    gpus: list(spec.gpus),
    computeAccelerators: list(spec.npu ? [{ name: spec.npu, manufacturer: spec.cpuManufacturer }] : []),
    tpm: e
      ? {
          present: ok(e.tpm, 'elevated_helper'),
          enabled: ok(e.tpm, 'elevated_helper'),
          specVersion: e.tpm && e.tpmVersion ? ok(e.tpmVersion, 'elevated_helper') : un('elevated_helper'),
        }
      : { present: na(), enabled: na(), specVersion: na() },
    disks: list([disk]),
    volumes: list([{ deviceId: 'C:', label: null, fileSystem: 'NTFS', sizeBytes: spec.disk.sizeGB * GiB, freeBytes: 100 * GiB }]),
    battery: b
      ? {
          present: ok(true),
          name: ok('Synthetic Battery'),
          chargePct: ok(80),
          statusCode: ok(2),
          designCapacityMWh: ok(b.designMWh, 'powercfg'),
          fullChargeCapacityMWh: ok(b.fullMWh, 'powercfg'),
          cycleCount: ok(b.cycles, 'powercfg'),
        }
      : { present: ok(false), name: un(), chargePct: un(), statusCode: un(), designCapacityMWh: un(), fullChargeCapacityMWh: un(), cycleCount: un() },
    sample: {
      durationMs: ok(3000),
      processes: list(ordinaryProcesses(COLLECTED_AT, spec.threads, UPTIME_HOURS)),
      gpuEngineUsage: list([]),
      tcpConnections: list([]),
    },
    autostart: {
      startupEntries: list([
        {
          name: 'SecurityHealth',
          command: '%windir%\\system32\\SecurityHealthSystray.exe',
          location: 'hklm_run',
          targets: [target({ path: 'C:\\Windows\\system32\\SecurityHealthSystray.exe', signature: { check: 'skipped_system_dir', trustResult: null } })],
        },
      ]),
      // What a clean Windows 11 really has (ADR 0012, first real run): a
      // Defender task that runs from \\ProgramData\\ and a Microsoft task
      // that starts PowerShell hidden. Both matched the old name rules;
      // both are signed files in protected folders.
      scheduledTasks: list([
        {
          path: '\\Microsoft\\Windows\\Windows Defender\\',
          name: 'Windows Defender Cache Maintenance',
          state: 'Ready',
          actions: [{ execute: DEFENDER, arguments: '-IdleTask -TaskName WdCacheMaintenance' }],
          targets: [target({ path: DEFENDER })],
          lastRunTime: null,
        },
        {
          path: '\\Microsoft\\Windows\\SMB\\',
          name: 'UninstallSMB1ClientTask',
          state: 'Ready',
          actions: [
            {
              execute: '%windir%\\system32\\WindowsPowerShell\\v1.0\\powershell.exe',
              arguments: `-ExecutionPolicy Unrestricted -NonInteractive -NoProfile -WindowStyle Hidden -Command "& ${SMB1_SCRIPT_RAW} -Scenario Client"`,
            },
          ],
          targets: [
            target({ path: POWERSHELL, signature: { check: 'skipped_system_dir', trustResult: null } }),
            target({ path: SMB1_SCRIPT, role: 'argument_file' }),
          ],
          lastRunTime: null,
        },
      ]),
      services: list([]),
    },
    perf: { diskBusyPct: ok(3), diskQueueLength: ok(0) },
  };
}

// ---------------------------------------------------------------------------
// Processes

let nextPid = 1000;
export function proc(p: Partial<Proc> & { name: string }): Proc {
  const pathStatus = p.pathStatus ?? (p.path ? 'ok' : 'needs_admin');
  return {
    pid: p.pid ?? nextPid++,
    parentPid: p.parentPid ?? null,
    name: p.name,
    path: p.path ?? null,
    pathStatus,
    // v3: a path that needs admin means the process could not be opened.
    openStatus: p.openStatus ?? (pathStatus === 'needs_admin' ? 'needs_admin' : 'ok'),
    ...(p.serviceImagePath === undefined ? {} : { serviceImagePath: p.serviceImagePath }),
    sessionId: p.sessionId === undefined ? 1 : p.sessionId,
    access: p.access ?? (p.path ? PROTECTED : NO_ACCESS),
    company: p.company ?? null,
    description: p.description ?? null,
    // `undefined` means "use the default"; an explicit null is kept (a fact
    // the collector could not read).
    workingSetBytes: p.workingSetBytes === undefined ? 50 * 1024 * 1024 : p.workingSetBytes,
    cpuTimeDeltaMs: p.cpuTimeDeltaMs === undefined ? 10 : p.cpuTimeDeltaMs,
    ioBytesDelta: p.ioBytesDelta === undefined ? 0 : p.ioBytesDelta,
    cpuTimeTotalMs: p.cpuTimeTotalMs === undefined ? 5_000 : p.cpuTimeTotalMs,
    startTime: p.startTime === undefined ? hoursBefore(COLLECTED_AT, 2) : p.startTime,
    hasVisibleWindow: p.hasVisibleWindow ?? false,
    signature: p.signature ?? { check: p.path ? 'checked' : 'no_path', trustResult: p.path ? 0 : null, package: null },
  };
}

/**
 * CPU time for a process that averaged `pct` % of the whole machine
 * (all logical processors) over `lifetimeH` hours. The engine's lifetime
 * average should give back `pct`.
 */
export const cpuTotalFor = (pct: number, lifetimeH: number, threads: number): number =>
  Math.round((pct / 100) * lifetimeH * 3_600_000 * threads);

/**
 * A quiet desktop. Every time is relative to the snapshot's own
 * collectedAt, and nothing starts before boot: System at boot, the rest
 * after it. Each process has a small, non-zero lifetime CPU average, so
 * the lifetime indicator is actually computed (and visible in goldens).
 */
export function ordinaryProcesses(collectedAt: string, threads: number, uptimeHours: number): Proc[] {
  nextPid = 1000;
  const sessionH = Math.min(2, uptimeHours);
  const at = (h: number) => hoursBefore(collectedAt, h);
  const busy = (pct: number, h = sessionH) => ({ startTime: at(h), cpuTimeTotalMs: cpuTotalFor(pct, h, threads) });
  return [
    proc({
      pid: 4,
      name: 'System',
      pathStatus: 'unavailable',
      sessionId: 0,
      signature: { check: 'no_path', trustResult: null, package: null },
      ...busy(0.5, uptimeHours),
    }),
    // A service the standard collector cannot open: no handle, so no
    // times, no path and no memory figures (schema v3 openStatus).
    proc({
      name: 'svchost.exe',
      pathStatus: 'needs_admin',
      sessionId: 0,
      startTime: null,
      cpuTimeTotalMs: null,
      cpuTimeDeltaMs: null,
      workingSetBytes: null,
      ioBytesDelta: null,
    }),
    proc({
      ...busy(0.8),
      name: 'explorer.exe',
      path: 'C:\\Windows\\explorer.exe',
      company: 'Microsoft Corporation',
      description: 'Windows Explorer',
      hasVisibleWindow: true,
      signature: { check: 'skipped_system_dir', trustResult: null, package: null },
    }),
    proc({
      ...busy(4),
      name: 'msedge.exe',
      path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      company: 'Microsoft Corporation',
      description: 'Microsoft Edge',
      workingSetBytes: 400 * 1024 * 1024,
      cpuTimeDeltaMs: 300,
      hasVisibleWindow: true,
    }),
    proc({
      ...busy(2.5),
      name: 'Code.exe',
      path: 'C:\\Users\\USER\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
      company: 'Microsoft Corporation',
      description: 'Visual Studio Code',
      workingSetBytes: 600 * 1024 * 1024,
      hasVisibleWindow: true,
      // Installed per user: its folder is writable by the signed-in user.
      access: USER_WRITABLE,
    }),
  ];
}

// ---------------------------------------------------------------------------
// Fixture definitions

const intel = 'GenuineIntel';
const amd = 'AuthenticAMD';

export const i7_1360p = (): Snapshot =>
  hardware({
    cpuName: 'Intel(R) Core(TM) i7-1360P',
    cpuManufacturer: intel,
    cores: 12,
    threads: 16,
    maxClockMHz: 2200,
    model: 'Synthetic 14 (2023)',
    biosDate: '2023-03-10',
    installDate: '2023-04-01',
    memoryGB: 16,
    slots: 2,
    modules: [module(8, 35, 5200, 1, 'Controller0-ChannelA'), module(8, 35, 5200, 1, 'Controller1-ChannelA')],
    gpus: [gpu('Intel(R) Iris(R) Xe Graphics', 0x8086, 0)],
    disk: { mediaType: 4, busType: 17, sizeGB: 512 },
    battery: { designMWh: 66000, fullMWh: 61000, cycles: 120 },
  });

export const i7_3630qm_2012 = (): Snapshot =>
  hardware({
    cpuName: 'Intel(R) Core(TM) i7-3630QM CPU @ 2.40GHz',
    cpuManufacturer: intel,
    cores: 4,
    threads: 8,
    maxClockMHz: 2400,
    model: 'Synthetic 15 (2012)',
    biosDate: '2012-11-05',
    installDate: '2020-02-01',
    memoryGB: 8,
    slots: 2,
    modules: [module(4, 24, 1600, 12, 'DIMM 0'), module(4, 24, 1600, 12, 'DIMM 1')],
    gpus: [gpu('Intel(R) HD Graphics 4000', 0x8086, 0), gpu('NVIDIA GeForce GT 650M', 0x10de, 2)],
    disk: { mediaType: 3, busType: 11, sizeGB: 750 },
    elevated: { tpm: false, wearPct: 0, powerOnHours: 21000 },
    battery: { designMWh: 48000, fullMWh: 19000, cycles: 900 },
  });

export const i7_8550u_2018 = (): Snapshot =>
  hardware({
    cpuName: 'Intel(R) Core(TM) i7-8550U CPU @ 1.80GHz',
    cpuManufacturer: intel,
    cores: 4,
    threads: 8,
    maxClockMHz: 1992,
    model: 'Synthetic 13 (2018)',
    biosDate: '2018-02-20',
    installDate: '2022-08-01',
    memoryGB: 8,
    slots: 1,
    modules: [module(8, 26, 2400, 12)],
    gpus: [gpu('Intel(R) UHD Graphics 620', 0x8086, 0)],
    disk: { mediaType: 4, busType: 11, sizeGB: 256 },
    elevated: { tpm: true, tpmVersion: '2.0, 0, 1.38', wearPct: 12, powerOnHours: 9000 },
    battery: { designMWh: 50000, fullMWh: 36000, cycles: 450 },
  });

export const ryzen_ai_7_350_2025 = (): Snapshot =>
  hardware({
    cpuName: 'AMD Ryzen AI 7 350 w/ Radeon 860M',
    cpuManufacturer: amd,
    cores: 8,
    threads: 16,
    maxClockMHz: 2000,
    model: 'Synthetic 16 (2025)',
    biosDate: '2025-04-15',
    installDate: '2025-05-01',
    memoryGB: 32,
    slots: 2,
    modules: [module(16, 34, 5600, 12, 'DIMM 0'), module(16, 34, 5600, 12, 'DIMM 1')],
    gpus: [gpu('AMD Radeon(TM) 860M Graphics', 0x1002, 0), gpu('NVIDIA GeForce RTX 5060 Laptop GPU', 0x10de, 8)],
    npu: 'NPU Compute Accelerator Device',
    disk: { mediaType: 4, busType: 17, sizeGB: 1024 },
    elevated: { tpm: true, tpmVersion: '2.0, 0, 1.59', wearPct: 1, powerOnHours: 300 },
    battery: { designMWh: 80000, fullMWh: 79500, cycles: 20 },
  });

/** Every elevated field absent: what the standard collector sends. */
export const noAdmin = (): Snapshot => {
  const s = i7_1360p();
  const strip = s as unknown as { tpm: Record<string, unknown>; disks: { value: Record<string, unknown>[] } };
  strip.tpm = {};
  for (const d of strip.disks.value) {
    delete d.wearPct;
    delete d.temperatureC;
    delete d.powerOnHours;
    delete d.readErrorsTotal;
  }
  return s;
};

/**
 * Schema v5 (ADR 0030): what the standard collector reads by itself, with
 * no helper. TPM present and version, the NVMe health log, and for the
 * processes it could not open the times and the service's registered file.
 * - svchost: an ordinary service.
 * - a Store service: its file is unsigned, its package was not read.
 * - a planted service: unsigned, user-writable, busy for 30 hours.
 * - winlogon: no service, so only its times.
 */
export const NATIVE_PLANTED_PID = 4343;
export const NATIVE_STORE_PID = 4344;
export const native = (): Snapshot => {
  const s = i7_1360p();
  const threads = s.cpu.threads.value ?? 16;
  const tbs = 'tbs:Tbsi_GetDeviceInfo';
  s.tpm = { present: ok(true, tbs), enabled: na(), specVersion: ok('2.0', tbs) };
  for (const d of s.disks.value) {
    d.wearPct = ok(3, NVME_LOG);
    d.temperatureC = ok(39, NVME_LOG);
    d.powerOnHours = ok(1800, NVME_LOG);
    d.mediaErrorsTotal = ok(0, NVME_LOG);
  }
  const listed = (p: Partial<Proc> & { name: string }, pct: number): Proc =>
    proc({
      sessionId: 0,
      pathStatus: 'needs_admin',
      cpuTimeDeltaMs: null,
      workingSetBytes: null,
      ioBytesDelta: null,
      startTime: hoursBefore(COLLECTED_AT, UPTIME_HOURS),
      cpuTimeTotalMs: cpuTotalFor(pct, UPTIME_HOURS, threads),
      ...p,
    });
  const procs = s.sample.processes.value;
  const svc = procs.findIndex((p) => p.name === 'svchost.exe' && p.openStatus === 'needs_admin');
  procs[svc] = listed(
    {
      pid: procs[svc]!.pid,
      name: 'svchost.exe',
      serviceImagePath: 'C:\\Windows\\System32\\svchost.exe',
      access: PROTECTED,
      signature: { check: 'skipped_system_dir', trustResult: null },
    },
    0.3,
  );
  procs.push(
    listed(
      {
        pid: NATIVE_PLANTED_PID,
        name: 'svcworker.exe',
        serviceImagePath: 'C:\\ProgramData\\SvcWorker\\svcworker.exe',
        access: USER_WRITABLE,
        signature: { check: 'checked', trustResult: TRUST_E_NOSIGNATURE },
      },
      60,
    ),
    listed(
      {
        pid: NATIVE_STORE_PID,
        name: 'storesvc.exe',
        serviceImagePath: 'C:\\Program Files\\WindowsApps\\Contoso.App_1.0.0.0_x64__abc\\storesvc.exe',
        access: PROTECTED,
        signature: { check: 'checked', trustResult: TRUST_E_NOSIGNATURE },
      },
      0.1,
    ),
    listed({ pid: 4345, name: 'winlogon.exe', sessionId: 1 }, 0.1),
  );
  return s;
};

/**
 * Schema v4 (ADR 0013): the standard collector, then `lh-collect --unlock`.
 * The collector itself is not elevated; the helper filled the TPM, the
 * disk counters and the processes the collector was denied (openStatus
 * ok_elevated: no sample delta, package not reported). One of them is a
 * session-0 worker in a user-writable folder, unsigned, busy for 30 hours:
 * without the helper it is only "needs elevation".
 */
export const UNLOCKED_WORKER_PID = 4242;
export const unlocked = (): Snapshot => {
  const s = i7_1360p();
  const threads = s.cpu.threads.value ?? 16;
  const helper = 'elevated_helper:Win32_Tpm';
  s.tpm = { present: ok(true, helper), enabled: ok(true, helper), specVersion: ok('2.0, 0, 1.59', helper) };
  const counters = 'elevated_helper:MSFT_StorageReliabilityCounter';
  for (const d of s.disks.value) {
    d.wearPct = ok(4, counters);
    d.temperatureC = ok(41, counters);
    d.powerOnHours = ok(2100, counters);
    d.readErrorsTotal = ok(0, counters);
  }
  const byHelper = (p: Partial<Proc> & { name: string; path: string }): Proc => {
    const out = proc({ ...p, pathStatus: 'ok', openStatus: 'ok_elevated', sessionId: 0, cpuTimeDeltaMs: null, ioBytesDelta: null });
    delete (out.signature as { package?: unknown }).package;
    return out;
  };
  const procs = s.sample.processes.value;
  const svc = procs.findIndex((p) => p.name === 'svchost.exe' && p.openStatus === 'needs_admin');
  procs[svc] = byHelper({
    pid: procs[svc]!.pid,
    name: 'svchost.exe',
    path: 'C:\\Windows\\System32\\svchost.exe',
    startTime: hoursBefore(COLLECTED_AT, UPTIME_HOURS),
    cpuTimeTotalMs: cpuTotalFor(0.3, UPTIME_HOURS, threads),
    workingSetBytes: 30 * 1024 * 1024,
    signature: { check: 'skipped_system_dir', trustResult: null },
  });
  procs.push(
    byHelper({
      pid: UNLOCKED_WORKER_PID,
      name: 'svcworker.exe',
      path: 'C:\\ProgramData\\SvcWorker\\svcworker.exe',
      startTime: hoursBefore(COLLECTED_AT, UPTIME_HOURS),
      cpuTimeTotalMs: cpuTotalFor(60, UPTIME_HOURS, threads),
      workingSetBytes: GiB,
      access: USER_WRITABLE,
      signature: { check: 'checked', trustResult: TRUST_E_NOSIGNATURE },
    }),
  );
  s.collector.stageTimings.value.push({ stage: 'elevated', ms: 4200, status: 'ok' });
  return s;
};

/** Exactly one corrupted field; the rest of the report must survive. */
export const corruptField = (): Snapshot => {
  const s = i7_1360p() as unknown as { cpu: Record<string, unknown> };
  s.cpu.cores = { value: 'twelve', status: 'ok', source: 'wmi' };
  return s as unknown as Snapshot;
};

/**
 * A miner disguised as svchost: user-writable Temp path, unsigned, a
 * Stratum pool port, and 74% average CPU over a 60-hour lifetime
 * (lifetime % = cpuTotal / lifetime / threads, as in v3).
 */
export const miner = (realHardware?: Snapshot): Snapshot => {
  const s = structuredClone(realHardware ?? i7_8550u_2018());
  const threads = s.cpu.threads.value ?? 8;
  const now = s.collectedAt ?? COLLECTED_AT;
  const lifetimeH = 60;
  // The miner has run since boot: the machine must have been up at least
  // that long (fixture-consistency.ts: no process starts before boot).
  s.system.uptimeHours = ok(72);
  const m = proc({
    pid: 6666,
    name: 'svchost.exe',
    path: 'C:\\Users\\USER\\AppData\\Local\\Temp\\svchost.exe',
    company: null,
    description: null,
    workingSetBytes: 2 * GiB,
    cpuTimeDeltaMs: 0.74 * 3000 * threads,
    cpuTimeTotalMs: cpuTotalFor(74, lifetimeH, threads),
    startTime: hoursBefore(now, lifetimeH),
    access: USER_WRITABLE,
    signature: { check: 'checked', trustResult: TRUST_E_NOSIGNATURE, package: null },
  });
  s.sample.processes.value.push(m);
  const conn: Tcp = { pid: 6666, remoteAddress: '203.0.113.50', remotePort: 3333, localPort: 51000, state: 5 };
  s.sample.tcpConnections.value.push(conn);
  s.sample.gpuEngineUsage.value.push({ pid: 6666, utilizationPct: 95 });
  s.autostart.scheduledTasks.value.push({
    path: '\\Microsoft\\Windows\\Update\\',
    name: 'WindowsUpdateCheck',
    state: 'Ready',
    actions: [{ execute: 'C:\\Users\\USER\\AppData\\Local\\Temp\\svchost.exe', arguments: '--donate-level 1' }],
    targets: [
      target({
        path: 'C:\\Users\\USER\\AppData\\Local\\Temp\\svchost.exe',
        access: USER_WRITABLE,
        signature: { check: 'checked', trustResult: TRUST_E_NOSIGNATURE },
      }),
    ],
    lastRunTime: hoursBefore(now, lifetimeH),
  });
  // The most common miner persistence line. powershell.exe is signed and
  // protected; that must not vouch for the code it is handed.
  s.autostart.startupEntries.value.push({
    name: 'Updater',
    command: 'powershell.exe -w hidden -enc SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoAZQBjAHQAKQA=',
    location: 'hkcu_run',
    targets: [target({ path: POWERSHELL, resolution: 'system32', signature: { check: 'skipped_system_dir', trustResult: null } })],
  });
  return s;
};

/** Hostile strings everywhere a system string reaches the UI (SPEC-SECURITY §5). */
export const injection = (): Snapshot => {
  const s = i7_1360p();
  const script = '<script>alert(1)</script>';
  const img = '<img src=x onerror=alert(1)>';
  const spoof = `invoice${CH.RLO}fdp.exe`; // displays as "invoiceexe.pdf"
  const long = 'A'.repeat(10_000);
  s.sample.processes.value.push(
    proc({ pid: 7001, name: `${script}.exe`, path: `C:\\Users\\USER\\${img}\\x.exe`, description: script, company: img }),
    proc({ pid: 7002, name: spoof, path: `C:\\Users\\USER\\Downloads\\${spoof}`, description: `${CH.ZWSP}${CH.BOM}hidden${CH.NUL}` }),
    proc({ pid: 7003, name: long, path: `C:\\${long}`, description: long }),
  );
  s.autostart.startupEntries.value.push(
    { name: script, command: `cmd /c ${img}`, location: 'hkcu_run' },
    { name: spoof, command: long, location: 'hkcu_run' },
  );
  s.autostart.services.value.push({ name: img, displayName: `${CH.RLO}${script}`, startMode: 'Auto', state: 'Running', pathName: long });
  s.cpu.name = ok(`${script} ${CH.RLO}U0631-i7`);
  return s;
};

/**
 * DELIBERATELY INCONSISTENT. A busy background process whose start time is
 * after collectedAt (what a collector bug or a clock change would send).
 * The engine guard must report its lifetime CPU as unavailable, never
 * compute a value from a negative lifetime. Keeps the guard covered now
 * that every other fixture is consistent.
 */
export const BAD_START_PID = 8100;
export const badStartTime = (): Snapshot => {
  const s = i7_1360p();
  s.sample.processes.value.push(
    proc({
      pid: BAD_START_PID,
      name: 'worker.exe',
      path: 'C:\\Program Files\\Worker\\worker.exe',
      cpuTimeTotalMs: cpuTotalFor(90, 2, 16),
      startTime: hoursBefore(COLLECTED_AT, -1),
    }),
  );
  return s;
};

/**
 * Fixtures that break a consistency rule on purpose, with the exact
 * problems they are allowed to have. Any other problem still fails.
 */
export const DELIBERATELY_INCONSISTENT: Record<string, string[]> = {
  'synth-bad-start-time': [
    `sample.processes[pid=${BAD_START_PID}].startTime: 2026-06-01T13:00:00.000Z is after collectedAt ${COLLECTED_AT}`,
  ],
};

export const SYNTHETIC: Record<string, () => Snapshot> = {
  'synth-i7-1360p': i7_1360p,
  'synth-2012-i7-3630qm': i7_3630qm_2012,
  'synth-2018-i7-8550u': i7_8550u_2018,
  'synth-2025-ryzen-ai-7-350': ryzen_ai_7_350_2025,
  'synth-no-admin': noAdmin,
  'synth-corrupt-field': corruptField,
  'synth-miner': () => miner(),
  'synth-injection': injection,
  'synth-bad-start-time': badStartTime,
  'synth-v2-collector': () => v2Collector(),
  'synth-unlocked': unlocked,
  'synth-native': native,
};

/**
 * The clean i7-1360P machine as a schema v2 collector sent it: no access
 * facts, no openStatus or sessionId, no package facts, task actions as one
 * joined string, no persistence targets. Keeps the engine's v2 path
 * (name-list fallback, basis name_list; ADR 0012) under a golden file now
 * that the real fixture is v3.
 */
export const v2Collector = (): Snapshot => {
  const s = i7_1360p() as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  s.schemaVersion = 2;
  delete s.collector.sessionId;
  for (const d of s.disks.value) delete d.mediaErrorsTotal;
  for (const p of s.sample.processes.value) {
    delete p.openStatus;
    delete p.sessionId;
    delete p.access;
    delete p.signature.package;
  }
  for (const t of s.autostart.scheduledTasks.value) {
    t.actions = t.actions.map((a: { execute: string; arguments: string }) => (a.arguments ? `${a.execute} ${a.arguments}` : a.execute));
    delete t.targets;
  }
  for (const e of s.autostart.startupEntries.value) delete e.targets;
  return s as unknown as Snapshot;
};

/** Real sanitized hardware + synthetic processes (ADR 0006). */
export function withSyntheticProcesses(realHardware: Snapshot): Snapshot {
  const s = structuredClone(realHardware);
  // Times follow the real snapshot's own clock, not the synthetic one:
  // using COLLECTED_AT here put every process five months after this
  // snapshot was taken, and lifetime CPU was never computed on it.
  const collectedAt = s.collectedAt ?? COLLECTED_AT;
  const threads = s.cpu.threads.value ?? 8;
  const uptime = s.system.uptimeHours.status === 'ok' && s.system.uptimeHours.value !== null ? s.system.uptimeHours.value : UPTIME_HOURS;
  s.sample.processes = list(ordinaryProcesses(collectedAt, threads, uptime));
  s.sample.gpuEngineUsage = list([]);
  s.sample.tcpConnections = list([]);
  // The synthetic processes live in sessions 0 and 1, so the scan does
  // too, whatever session the real capture ran in.
  s.collector.sessionId = 1;
  return s;
}
