import { describe, expect, it } from 'vitest';
import { normalizeSnapshot } from '../../src/engine/normalize.ts';
import { findKeyLeaks, findTextLeaks } from './leak-patterns.ts';
import { SanitizeError, extractV3Payload, refuseLeaks, sanitizeCollectorSnapshot, sanitizeV3Report, scrubString } from './sanitize.ts';
import { SYNTHETIC } from './synth.ts';
import { SCHEMA_VERSION } from '../../schema/src/snapshot.ts';
import { FIXED_INSTALL_DATE } from './v3-to-snapshot.ts';

// A hostile v3 payload: every field ADR 0006 says must not survive is
// planted with a recognizable value.
const PLANTED = {
  meta: {
    computer: 'DESKTOP-PLANTED9',
    model: 'Contoso Book 14',
    os: 'Microsoft Windows 11 Pro',
    osBuild: '26100',
    osArch: '64-bit',
    installDate: '2019-03-14',
    bios: 'Contoso Firmware 1.07',
    biosDate: '2021-05-02',
    motherboard: 'Contoso MB',
    uptimeHours: 5,
    admin: false,
    sampleSeconds: 3,
  },
  cpu: { name: 'Intel(R) Core(TM) i7-1360P', cores: 12, threads: 16, maxClock: 2200, curClock: 2200, l2: 9, l3: 18, load: 4 },
  ram: {
    totalGB: 15.7,
    freeGB: 8,
    slotsTotal: 2,
    maxCapacityGB: 64,
    pagefileMB: 2048,
    pagefileUsed: 10,
    modules: { slot: 'DIMM 0', bank: 'BANK 0', sizeGB: 16, speed: 4800, running: 4800, vendor: 'Contoso', part: 'CT16', type: '-', form: '-', serial: 'SN-PLANTED-1' },
  },
  gpus: [{ name: 'Intel(R) Iris(R) Xe Graphics', vramGB: 2, driver: '31.0.101.5', driverDate: '2024-01-01', resolution: '1920x1200', refresh: 60 }],
  disks: { name: 'PLANTED-DISK-MODEL', serial: 'PLANTED-DISK-SERIAL', media: 'SSD', bus: 'NVMe', sizeGB: 512, health: 'Healthy', wear: -1, tempC: -1, powerHours: -1, readErrors: -1 },
  volumes: { letter: 'C:', label: 'Planted Label', sizeGB: 500, freeGB: 100 },
  battery: { present: true, name: 'BAT1', chargePct: 80, status: 'قيد الشحن', designCap: 60000, fullCap: 50000, cycles: 300 },
  processes: [{ name: 'evil.exe', path: 'C:\\Users\\plantedperson\\AppData\\Local\\Temp\\evil.exe', peers: ['203.0.114.9:3333'] }],
  security: { peers: ['10.20.30.40'] },
  startup: [{ name: 'Planted', command: 'C:\\Users\\plantedperson\\run.exe' }],
  services: [{ name: 'PlantedSvc' }],
  tasks: [{ name: 'PlantedTask' }],
  perf: { diskBusyPct: 1, diskQueue: 0 },
  history: [{ at: '2026-01-01', host: 'DESKTOP-PLANTED9' }],
};

const html = (payload: unknown) =>
  `<html><body><div>x</div><script id="payload" type="application/json">${JSON.stringify(payload)}</script></body></html>`;

describe('extractV3Payload', () => {
  it('reads the payload script', () => {
    expect(extractV3Payload(html({ meta: {} }))).toEqual({ meta: {} });
  });

  it('throws a SanitizeError for non-reports and bad JSON', () => {
    expect(() => extractV3Payload('<html></html>')).toThrow(SanitizeError);
    expect(() => extractV3Payload('<script id="payload">{nope</script>')).toThrow(SanitizeError);
    expect(() => extractV3Payload('<script id="payload">[1,2]</script>')).toThrow(SanitizeError);
  });
});

describe('scrubString', () => {
  it('replaces user directories but keeps Public/Default', () => {
    expect(scrubString('C:\\Users\\alice\\x.exe')).toBe('C:\\Users\\USER\\x.exe');
    expect(scrubString('C:\\Users\\Public\\x')).toBe('C:\\Users\\Public\\x');
  });
  it('replaces IPv4 and named identities', () => {
    expect(scrubString('10.1.2.3 on HOSTX1', ['HOSTX1'])).toBe('REDACTED_IP on DEVICE');
  });
  it('replaces the machine part of an account SID', () => {
    expect(scrubString('Task-S-1-5-21-1111111111-2222222222-3333333333-1002')).toBe('Task-S-1-5-21-REDACTED-1002');
  });
});

describe('sanitizeV3Report', () => {
  const { snapshot, json } = sanitizeV3Report(html(PLANTED), { smbiosMemoryType: 34 });

  it('output contains none of the planted personal values', () => {
    for (const planted of [
      'DESKTOP-PLANTED9',
      'plantedperson',
      'PLANTED-DISK-MODEL',
      'PLANTED-DISK-SERIAL',
      'SN-PLANTED-1',
      'Planted Label',
      'evil.exe',
      'PlantedSvc',
      'PlantedTask',
      '10.20.30.40',
      '2019-03-14',
    ]) {
      expect(json, planted).not.toContain(planted);
    }
  });

  it('passes the same leak checks CI runs', () => {
    expect(findTextLeaks(json)).toEqual([]);
    expect(findKeyLeaks(JSON.parse(json))).toEqual([]);
  });

  it('drops software inventory but keeps hardware', () => {
    expect(snapshot.sample.processes.value).toEqual([]);
    expect(snapshot.sample.tcpConnections.value).toEqual([]);
    expect(snapshot.autostart.services.value).toEqual([]);
    expect(snapshot.cpu.name.value).toBe('Intel(R) Core(TM) i7-1360P');
    expect(snapshot.system.biosReleaseDate.value).toBe('2021-05-02');
    expect(snapshot.system.installDate.value).toBe(FIXED_INSTALL_DATE);
    expect(snapshot.disks.value[0]?.friendlyName).toBeNull();
    expect(snapshot.disks.value[0]?.busType).toBe(17);
    expect(snapshot.volumes.value[0]?.label).toBeNull();
  });

  it('does not guess parts of v3 combined strings', () => {
    expect(snapshot.system.biosVendor.status).toBe('unavailable');
    expect(snapshot.system.biosVendor.raw).toBe('Contoso Firmware 1.07');
    expect(snapshot.system.systemModel.value).toBeNull();
    expect(snapshot.system.systemModel.raw).toBe('Contoso Book 14');
  });

  it('wraps v3 single-element objects into arrays', () => {
    expect(snapshot.memory.modules.value).toHaveLength(1);
    expect(snapshot.disks.value).toHaveLength(1);
  });

  it('restores raw codes only from explicit overrides', () => {
    expect(snapshot.memory.modules.value[0]?.smbiosMemoryType).toBe(34);
    expect(snapshot.memory.modules.value[0]?.formFactor).toBeNull();
    const plain = sanitizeV3Report(html(PLANTED)).snapshot;
    expect(plain.memory.modules.value[0]?.smbiosMemoryType).toBeNull();
  });

  it('reports -1 sentinels as needs_admin, not as values', () => {
    expect(snapshot.disks.value[0]?.wearPct?.status).toBe('needs_admin');
    expect(snapshot.tpm.present?.status).toBe('needs_admin');
  });

  it('maps the Arabic battery status back to the raw code', () => {
    expect(snapshot.battery.statusCode.value).toBe(6);
  });

  it('produces a snapshot the normalizer accepts without repairs', () => {
    const r = normalizeSnapshot(JSON.parse(json));
    expect(r.issues).toEqual([]);
  });

  it('refuses to write when a leak survives', () => {
    const leaky = structuredClone(PLANTED);
    leaky.cpu.name = 'CPU at 185.199.108.153';
    // IPv4 and IPv6 are both scrubbed (same parser as the leak guard)...
    expect(() => sanitizeV3Report(html(leaky))).not.toThrow();
    leaky.cpu.name = 'CPU fe80::1c2b:3a4d';
    expect(sanitizeV3Report(html(leaky)).json).not.toContain('fe80');
    // ...and anything the scrub misses is refused before writing.
    expect(() => refuseLeaks({}, '{"name":"CPU fe80::1c2b:3a4d"}')).toThrow(SanitizeError);
    expect(() => refuseLeaks({ computerName: 'DESKTOP-REAL' }, '{}')).toThrow(SanitizeError);
    expect(() => refuseLeaks({}, '{"at":"12:34:56","mac":"aa:bb:cc:dd:ee:ff"}')).not.toThrow();
  });
});

describe('sanitizeCollectorSnapshot: a real lh-collect snapshot (current schema)', () => {
  // A full snapshot with everything ADR 0006 says must not survive planted
  // in it, as a real capture would carry it.
  const planted = () => {
    const s = structuredClone(SYNTHETIC['synth-miner']!()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    s.collectedAt = '2026-11-14T21:37:05.123Z';
    s.system.installDate = { value: '2019-03-14', status: 'ok', source: 'wmi' };
    s.system.systemModel = { value: 'Book of DESKTOP-PLANTED9', status: 'ok', source: 'wmi' };
    s.disks.value[0].friendlyName = 'PLANTED-DISK-MODEL';
    s.volumes.value[0].label = 'Planted Label';
    s.collector.stageTimings = { value: [{ stage: 'sample', ms: 10, status: 'ok' }], status: 'ok', source: 'collector' };
    s.sample.processes.value[0].path = 'C:\\Users\\plantedperson\\AppData\\Local\\x.exe';
    s.sample.tcpConnections.value.push({ pid: 1, remoteAddress: '10.20.30.40', remotePort: 443, localPort: 1, state: 5 });
    s.autostart.startupEntries.value.push({ name: 'Planted', command: 'C:\\Users\\plantedperson\\run.exe', location: 'hkcu_run' });
    s.autostart.services.value.push({ name: 'PlantedSvc', displayName: null, startMode: null, state: null, pathName: 'C:\\Users\\plantedperson\\svc.exe' });
    s.gpus.value[0].name = 'GPU at C:\\Users\\plantedperson\\d with S-1-5-21-1111111111-2222222222-3333333333-1001';
    return s;
  };

  it('keeps the hardware, removes the software inventory', () => {
    const { snapshot, json } = sanitizeCollectorSnapshot(planted(), ['DESKTOP-PLANTED9']);
    expect(snapshot.schemaVersion).toBe(SCHEMA_VERSION);
    expect(snapshot.cpu).toEqual(planted().cpu);
    expect(snapshot.battery).toEqual(planted().battery);
    expect(snapshot.memory.modules.value.length).toBeGreaterThan(0);
    for (const list of [
      snapshot.sample.processes,
      snapshot.sample.gpuEngineUsage,
      snapshot.sample.tcpConnections,
      snapshot.autostart.startupEntries,
      snapshot.autostart.scheduledTasks,
      snapshot.autostart.services,
      snapshot.collector.stageTimings,
    ]) {
      expect(list).toEqual({ value: [], status: 'unavailable', source: 'removed_by_sanitizer' });
    }
    for (const gone of ['plantedperson', 'PLANTED-DISK-MODEL', 'Planted Label', 'PlantedSvc', 'DESKTOP-PLANTED9', '10.20.30.40', 'xmrig', 'svchost', '2019-03-14', '21:37', '1111111111']) {
      expect(json, gone).not.toContain(gone);
    }
    expect(snapshot.system.installDate).toEqual({ value: FIXED_INSTALL_DATE, status: 'ok', source: 'sanitizer_placeholder' });
    expect(snapshot.collectedAt).toBe('2026-11-14T00:00:00Z');
    expect(snapshot.disks.value[0]!.friendlyName).toBeNull();
    expect(snapshot.volumes.value[0]!.label).toBeNull();
    expect(snapshot.system.systemModel.value).toBe('Book of DEVICE');
  });

  it('the result passes the exact patterns check:fixtures enforces, and normalizes with no repair', () => {
    const { snapshot, json } = sanitizeCollectorSnapshot(planted());
    expect(findTextLeaks(json)).toEqual([]);
    expect(findKeyLeaks(snapshot)).toEqual([]);
    expect(normalizeSnapshot(JSON.parse(json)).issues).toEqual([]);
  });

  it('does not modify its input', () => {
    const input = planted();
    const before = JSON.stringify(input);
    sanitizeCollectorSnapshot(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('refuses another schema version, a snapshot that needed repair, or one with no date', () => {
    const v2 = { ...planted(), schemaVersion: 2 };
    expect(() => sanitizeCollectorSnapshot(v2)).toThrow(SanitizeError);
    const broken = planted();
    broken.gpus = [];
    expect(() => sanitizeCollectorSnapshot(broken)).toThrow(/repair/);
    const undated = planted();
    undated.collectedAt = null;
    expect(() => sanitizeCollectorSnapshot(undated)).toThrow(/collectedAt/);
    expect(() => sanitizeCollectorSnapshot('not a snapshot')).toThrow(SanitizeError);
  });
});
