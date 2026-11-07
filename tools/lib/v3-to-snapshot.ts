// Converts the hardware section of a v3 report payload into the current
// snapshot schema. Used only to build sanitized fixtures (ADR 0006).
//
// What is NOT carried over, by design:
// - processes, network peers, scheduled tasks, services, startup entries
//   (software inventory: zero value for the age feature, highest risk)
// - computer name, disk model names, volume labels, Windows install date
// v3 lost some raw codes (it stored "DDR4" or "-" instead of the SMBIOS
// number); those are restored only from explicit `overrides`, never guessed.

import { SCHEMA_VERSION, type Snapshot } from '../../schema/src/snapshot.ts';
import type { FieldStatus } from '../../schema/src/field.ts';

type V3 = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface V3Overrides {
  /** Raw SMBIOS memory type, read live (v3 dropped unknown codes to "-"). */
  smbiosMemoryType?: number;
  /** Raw Win32_PhysicalMemory.FormFactor. */
  formFactor?: number;
  /** Placeholder install date (the real one is personal-ish metadata). */
  installDate?: string;
}

export const FIXED_INSTALL_DATE = '2021-06-01';
const GiB = 1024 ** 3;
const SRC = 'v3_report';

const ok = <T>(value: T, source = SRC) =>
  value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))
    ? { value: null, status: 'unavailable' as FieldStatus, source }
    : { value, status: 'ok' as FieldStatus, source };
const status = (s: FieldStatus, source: string) => ({ value: null, status: s, source });
const removed = { value: [], status: 'unavailable' as FieldStatus, source: 'removed_by_sanitizer' };
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' && v !== '-' ? v.trim() : null);
const arr = (v: unknown): V3[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v as V3] : []);

// The exact inverse of v3's own code->label switch (reference line ~112),
// so it recovers the raw code v3 saw even where v3's labels were wrong
// (v3 called 35 "LPDDR4"; SMBIOS says 35 is LPDDR5). Interpreting the code
// is src/data/memory-types.json's job, not this file's.
const MEMTYPE: Record<string, number> = { DDR: 20, DDR2: 21, DDR3: 24, DDR4: 26, DDR5: 34, LPDDR4: 35, LPDDR5: 36 };
const FORM: Record<string, number> = { DIMM: 8, SODIMM: 12 };
const MEDIA: Record<string, number> = { HDD: 3, SSD: 4, SCM: 5, Unspecified: 0 };
const BUS: Record<string, number> = { SCSI: 1, ATAPI: 2, ATA: 3, USB: 7, RAID: 8, iSCSI: 9, SAS: 10, SATA: 11, SD: 12, MMC: 13, NVMe: 17 };
const HEALTH: Record<string, number> = { Healthy: 0, Warning: 1, Unhealthy: 2 };
// v3 stored Win32_Battery.BatteryStatus as Arabic text; reverse it.
const BATTERY_STATUS: Record<string, number> = {
  'تعمل على البطارية': 1,
  'موصولة بالكهرباء': 2,
  'مشحونة بالكامل': 3,
  'شحن منخفض': 4,
  'شحن حرج': 5,
  'قيد الشحن': 6,
};

export function v3ToSnapshot(v3: V3, overrides: V3Overrides = {}, collectedAt = '2026-01-01T00:00:00Z'): Snapshot {
  const meta = (v3.meta ?? {}) as V3;
  const cpu = (v3.cpu ?? {}) as V3;
  const ram = (v3.ram ?? {}) as V3;
  const bat = (v3.battery ?? {}) as V3;
  const perf = (v3.perf ?? {}) as V3;

  // v3 joined "Manufacturer Model" and "Vendor Version" into one string.
  // Splitting them would be a guess ("American" / "Megatrends Inc. X.311"),
  // so the parts are reported unavailable with the combined text as raw.
  const combined = (raw: unknown) => {
    const s = str(raw);
    return s === null
      ? status('unavailable', 'not_in_v3')
      : { value: null, status: 'unavailable' as FieldStatus, source: 'v3_combined_string', raw: s };
  };

  return {
    schemaVersion: SCHEMA_VERSION,
    collectedAt,
    collector: {
      name: 'v3-report-import',
      version: 'v3',
      platform: 'windows',
      elevated: meta.admin === true,
      stageTimings: removed,
    },
    system: {
      osCaption: ok(str(meta.os)),
      osBuild: ok(str(meta.osBuild !== undefined ? String(meta.osBuild) : null)),
      osArchitecture: ok(str(meta.osArch)),
      installDate: ok(overrides.installDate ?? FIXED_INSTALL_DATE, 'sanitizer_placeholder'),
      systemManufacturer: combined(meta.model),
      systemModel: combined(meta.model),
      motherboard: ok(str(meta.motherboard)),
      biosVendor: combined(meta.bios),
      biosVersion: combined(meta.bios),
      biosReleaseDate: ok(str(meta.biosDate)),
      uptimeHours: ok(num(meta.uptimeHours)),
    },
    cpu: {
      name: ok(str(cpu.name)),
      manufacturer: status('unavailable', 'not_in_v3'),
      cores: ok(num(cpu.cores)),
      threads: ok(num(cpu.threads)),
      maxClockMHz: ok(num(cpu.maxClock)),
      currentClockMHz: ok(num(cpu.curClock)),
      l2CacheKB: ok(num(cpu.l2) === null ? null : Math.round((cpu.l2 as number) * 1024)),
      l3CacheKB: ok(num(cpu.l3) === null ? null : Math.round((cpu.l3 as number) * 1024)),
      loadPct: ok(num(cpu.load)),
      virtualizationFirmwareEnabled: ok(typeof cpu.virtFw === 'boolean' ? cpu.virtFw : null),
      hypervisorPresent: ok(typeof cpu.hypervisor === 'boolean' ? cpu.hypervisor : null),
    },
    memory: {
      totalVisibleBytes: ok(num(ram.totalGB) === null ? null : Math.round(ram.totalGB * GiB)),
      availableBytes: ok(num(ram.freeGB) === null ? null : Math.round(ram.freeGB * GiB)),
      arraySlots: ok(num(ram.slotsTotal)),
      arrayMaxCapacityKB: ok(num(ram.maxCapacityGB) ? (ram.maxCapacityGB as number) * 1024 * 1024 : null),
      modules: {
        status: 'ok',
        source: SRC,
        value: arr(ram.modules).map((m) => ({
          slot: str(m.slot),
          bank: str(m.bank),
          capacityBytes: num(m.sizeGB) === null ? null : (m.sizeGB as number) * GiB,
          speedMTs: num(m.speed),
          configuredSpeedMTs: num(m.running),
          smbiosMemoryType: overrides.smbiosMemoryType ?? MEMTYPE[String(m.type)] ?? null,
          formFactor: overrides.formFactor ?? FORM[String(m.form)] ?? null,
          manufacturer: str(m.vendor),
          partNumber: str(m.part),
        })),
      },
      pagefileAllocatedMB: ok(num(ram.pagefileMB)),
      pagefileCurrentUsageMB: ok(
        num(ram.pagefileMB) !== null && num(ram.pagefileUsed) !== null
          ? Math.round(((ram.pagefileMB as number) * (ram.pagefileUsed as number)) / 100)
          : null,
      ),
    },
    gpus: {
      status: 'ok',
      source: SRC,
      value: arr(v3.gpus).map((g) => {
        const [h, v] = String(g.resolution ?? '').split('x').map(Number);
        return {
          name: str(g.name) ?? 'unknown',
          vendorId: null,
          dedicatedVideoMemoryBytes: null,
          sharedSystemMemoryBytes: null,
          registryMemoryBytes: num(g.vramGB) ? Math.round((g.vramGB as number) * GiB) : null,
          driverVersion: str(g.driver),
          driverDate: str(g.driverDate),
          horizontalResolution: Number.isInteger(h) && (h as number) > 0 ? (h as number) : null,
          verticalResolution: Number.isInteger(v) && (v as number) > 0 ? (v as number) : null,
          refreshRateHz: num(g.refresh) || null,
        };
      }),
    },
    // v3 matched PnP names with a substring regex ("Input" contains "npu"),
    // so its NPU list is not comparable to the ComputeAccelerator class.
    computeAccelerators: { value: [], status: 'unavailable', source: 'v3_not_comparable' },
    tpm: {
      present: status('needs_admin', 'elevated_helper'),
      enabled: status('needs_admin', 'elevated_helper'),
      specVersion: status('needs_admin', 'elevated_helper'),
    },
    disks: {
      status: 'ok',
      source: SRC,
      value: arr(v3.disks).map((d) => ({
        friendlyName: null, // model names removed (ADR 0006)
        mediaType: MEDIA[String(d.media)] ?? null,
        busType: BUS[String(d.bus)] ?? null,
        sizeBytes: num(d.sizeGB) === null ? null : (d.sizeGB as number) * GiB,
        healthStatus: HEALTH[String(d.health)] ?? null,
        wearPct: num(d.wear) !== null ? ok(d.wear) : status('needs_admin', 'elevated_helper'),
        temperatureC: num(d.tempC) !== null ? ok(d.tempC) : status('needs_admin', 'elevated_helper'),
        powerOnHours: num(d.powerHours) !== null ? ok(d.powerHours) : status('needs_admin', 'elevated_helper'),
        readErrorsTotal: num(d.readErrors) !== null ? ok(d.readErrors) : status('needs_admin', 'elevated_helper'),
      })),
    },
    volumes: {
      status: 'ok',
      source: SRC,
      value: arr(v3.volumes).map((v) => ({
        deviceId: str(v.letter) ?? '?',
        label: null, // labels can be personal
        fileSystem: null,
        sizeBytes: num(v.sizeGB) === null ? null : (v.sizeGB as number) * GiB,
        freeBytes: num(v.freeGB) === null ? null : (v.freeGB as number) * GiB,
      })),
    },
    battery: {
      present: ok(bat.present === true),
      name: bat.present ? ok(str(bat.name)) : status('unavailable', SRC),
      chargePct: bat.present ? ok(num(bat.chargePct)) : status('unavailable', SRC),
      statusCode: bat.present ? ok(BATTERY_STATUS[String(bat.status)] ?? null) : status('unavailable', SRC),
      designCapacityMWh: bat.present ? ok(num(bat.designCap) || null, 'powercfg') : status('unavailable', SRC),
      fullChargeCapacityMWh: bat.present ? ok(num(bat.fullCap) || null, 'powercfg') : status('unavailable', SRC),
      cycleCount: bat.present && num(bat.cycles) !== null ? ok(bat.cycles, 'powercfg') : status('unavailable', 'powercfg'),
    },
    sample: {
      durationMs: ok(num(meta.sampleSeconds) === null ? null : (meta.sampleSeconds as number) * 1000),
      processes: removed,
      gpuEngineUsage: removed,
      tcpConnections: removed,
    },
    autostart: { startupEntries: removed, scheduledTasks: removed, services: removed },
    perf: {
      diskBusyPct: ok(num(perf.diskBusyPct)),
      diskQueueLength: ok(num(perf.diskQueue)),
    },
  };
}
