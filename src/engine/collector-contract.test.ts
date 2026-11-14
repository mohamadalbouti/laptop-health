// The collector contract (schema/src/snapshot.ts "CONTRACT:" descriptions,
// ADR 0004 addendum). Two layers per rule:
//  1. the schema rejects what it can express, so the normalizer turns the
//     value into a visible repair instead of passing it on;
//  2. the engine guards the same rule, because riskReport and hardwareFacts
//     must stay correct even on input that never went through the normalizer.

import { describe, expect, it } from 'vitest';
import { normalizeSnapshot } from './normalize.ts';
import { riskReport } from './risk-score.ts';
import { hardwareFacts } from './hardware-facts.ts';
import { aiReadiness } from './ai-readiness.ts';
import { verdict } from './verdict.ts';
import { analyze } from './analyze.ts';
import { toEpochMs } from './fields.ts';
import { fixture, rawFixture } from '../../tests/helpers/fixtures.ts';
import type { Snapshot } from '../../schema/src/snapshot.ts';

type Proc = Snapshot['sample']['processes']['value'][number];

/** A fixture with one extra process, pid 9000, merged from `p`. */
const withProc = (p: Partial<Proc>): Snapshot => {
  const s = fixture('synth-i7-1360p');
  s.sample.processes.value.push({
    pid: 9000,
    parentPid: null,
    name: 'worker.exe',
    path: 'C:\\Program Files\\W\\worker.exe',
    pathStatus: 'ok',
    company: null,
    description: null,
    workingSetBytes: 1,
    cpuTimeDeltaMs: 0,
    ioBytesDelta: 0,
    cpuTimeTotalMs: 0,
    startTime: '2026-06-01T10:00:00Z',
    hasVisibleWindow: false,
    signature: { check: 'checked', trustResult: 0 },
    ...p,
  });
  return s;
};

const scored = (s: unknown) => {
  const r = riskReport(s);
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};

/**
 * Pid 9000's entry when flagged. Tests that need to read an indicator give
 * the process a miner description, so it is flagged whatever the indicator
 * under test says.
 */
const indicatorsOf = (s: Snapshot) => {
  const r = scored(s);
  const flagged = r.flagged.find((p) => p.pid === 9000);
  return { flagged, coverage: r.coverage };
};

describe('dates carry a zone', () => {
  it('toEpochMs refuses a zone-less date-time instead of reading it as local time', () => {
    expect(toEpochMs('2026-06-01T10:00:00')).toBeNull();
    expect(toEpochMs('2026-06-01 10:00:00Z')).toBeNull();
    expect(toEpochMs('2026-06-01')).toBeNull();
    expect(toEpochMs('2026-06-01T10:00:00Z')).toBe(Date.UTC(2026, 5, 1, 10));
    expect(toEpochMs('2026-06-01T13:00:00+03:00')).toBe(Date.UTC(2026, 5, 1, 10));
    expect(toEpochMs('2026-06-01T10:00:00.1234567Z')).not.toBeNull();
  });

  it('the schema rejects a zone-less startTime: normalized to null with an issue', () => {
    const raw = rawFixture('synth-miner') as Snapshot;
    const p = raw.sample.processes.value.find((x) => x.pid === 6666)!;
    p.startTime = '2026-05-30T00:00:00';
    const { snapshot, issues } = normalizeSnapshot(raw);
    expect(snapshot.sample.processes.value.find((x) => x.pid === 6666)?.startTime).toBeNull();
    expect(issues.some((i) => i.path.includes('startTime'))).toBe(true);
  });

  it('a malformed collectedAt is null after normalizing, never an invented date', () => {
    const raw = rawFixture('synth-i7-1360p') as Record<string, unknown>;
    raw.collectedAt = '1/6/2026';
    const r = analyze(raw);
    expect(r.normalized.snapshot.collectedAt).toBeNull();
    expect(r.now).toBeNull();
  });
});

describe('process paths are absolute Win32 paths', () => {
  const device = '\\Device\\HarddiskVolume3\\Windows\\System32\\svchost.exe';

  it('schema: an NT device path is rejected by the normalizer', () => {
    const raw = rawFixture('synth-miner') as Snapshot;
    raw.sample.processes.value.find((x) => x.pid === 6666)!.path = device;
    const { snapshot, issues } = normalizeSnapshot(raw);
    expect(snapshot.sample.processes.value.find((x) => x.pid === 6666)?.path).toBeNull();
    expect(issues.some((i) => i.path.includes('path'))).toBe(true);
  });

  it.each([
    ['NT device path', device],
    ['\\\\?\\ prefix', '\\\\?\\C:\\Windows\\System32\\svchost.exe'],
    ['\\\\.\\ prefix', '\\\\.\\C:\\Windows\\System32\\svchost.exe'],
    ['relative path', 'Windows\\System32\\svchost.exe'],
    ['bare name', 'svchost.exe'],
  ])('engine guard: a real svchost with a %s is unreadable, not a masquerade', (_label, path) => {
    const { flagged, coverage } = indicatorsOf(withProc({ name: 'svchost.exe', path }));
    expect(flagged).toBeUndefined();
    expect(coverage.masquerade.unavailable).toBeGreaterThan(0);
  });

  it('the guard reports why', () => {
    const s = withProc({ name: 'svchost.exe', path: device, description: 'xmrig' });
    const p = scored(s).flagged.find((x) => x.pid === 9000)!;
    expect(p.indicators.masquerade).toEqual({ status: 'unavailable', detail: { reason: 'not_win32_path' } });
    expect(p.indicators.writableLocation).toEqual({ status: 'unavailable', detail: { reason: 'not_win32_path' } });
  });

  it('drive and UNC paths are judged normally', () => {
    expect(indicatorsOf(withProc({ name: 'svchost.exe', path: 'C:\\Windows\\System32\\svchost.exe' })).flagged).toBeUndefined();
    const unc = indicatorsOf(withProc({ name: 'svchost.exe', path: '\\\\server\\share\\svchost.exe' })).flagged;
    expect(unc?.indicators.masquerade.status).toBe('hit');
    const temp = indicatorsOf(withProc({ name: 'svchost.exe', path: 'C:\\Users\\USER\\AppData\\Local\\Temp\\svchost.exe' })).flagged;
    expect(temp?.indicators.masquerade.status).toBe('hit');
  });
});

describe('process start time is plausible', () => {
  // synth-i7-1360p: collectedAt 2026-06-01T12:00:00Z, 16 threads.
  const busy = 2 * 3600_000 * 16 * 0.9; // 90% of every thread for 2 hours

  it('baseline: a real start time flags a busy background process', () => {
    const { flagged } = indicatorsOf(withProc({ cpuTimeTotalMs: busy }));
    expect(flagged?.indicators.lifetimeCpu.status).toBe('hit');
  });

  it.each([
    ['zero FILETIME (1601)', '1601-01-01T00:00:00Z'],
    ['Unix epoch', '1970-01-01T00:00:00Z'],
    ['after the sample', '2026-06-02T00:00:00Z'],
  ])('%s makes lifetime CPU unavailable, never "clear"', (_label, startTime) => {
    const s = withProc({ cpuTimeTotalMs: busy, startTime, description: 'xmrig' });
    const p = scored(s).flagged.find((x) => x.pid === 9000)!;
    expect(p.indicators.lifetimeCpu).toEqual({ status: 'unavailable', detail: { reason: 'implausible_start_time' } });
  });

  it('a zone-less start time is unavailable even without the normalizer', () => {
    const s = withProc({ cpuTimeTotalMs: busy, startTime: '2026-06-01T10:00:00', description: 'xmrig' });
    const p = scored(s).flagged.find((x) => x.pid === 9000)!;
    expect(p.indicators.lifetimeCpu).toEqual({ status: 'unavailable', detail: { reason: 'no_start_time' } });
  });
});

describe('thread count is the logical processor count', () => {
  it('an average above 110% means the inputs disagree: unavailable', () => {
    const s = withProc({ cpuTimeTotalMs: 2 * 3600_000 * 16, description: 'xmrig' });
    s.cpu.threads = { value: 4, status: 'ok', source: 't' }; // per-socket or core count by mistake
    const p = scored(s).flagged.find((x) => x.pid === 9000)!;
    expect(p.indicators.lifetimeCpu).toEqual({ status: 'unavailable', detail: { reason: 'implausible_average' } });
  });

  it('schema: threads below 1 is parse_failed', () => {
    const raw = rawFixture('synth-i7-1360p') as Snapshot;
    raw.cpu.threads = { value: 0, status: 'ok', source: 't' };
    expect(normalizeSnapshot(raw).snapshot.cpu.threads.status).toBe('parse_failed');
  });
});

describe('TCP table', () => {
  it('schema: a port outside 0..65535 or an unknown state is dropped with an issue', () => {
    const raw = rawFixture('synth-miner') as Snapshot;
    const conn = raw.sample.tcpConnections.value[0]!;
    raw.sample.tcpConnections.value.push({ ...conn, remotePort: 3333 << 16 }, { ...conn, state: 0 });
    const { snapshot, issues } = normalizeSnapshot(raw);
    expect(snapshot.sample.tcpConnections.value).toHaveLength(raw.sample.tcpConnections.value.length - 2);
    expect(issues.filter((i) => i.path.includes('tcpConnections')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('eMMC is told apart from SSD by bus type', () => {
  const emmcOnly = (): Snapshot => {
    const s = fixture('synth-i7-1360p');
    s.disks = {
      status: 'ok',
      source: 't',
      value: [
        {
          friendlyName: null,
          mediaType: 4, // Windows often calls eMMC an SSD
          busType: 13,
          sizeBytes: 128 * 1024 ** 3,
          healthStatus: 0,
        },
      ],
    };
    return s;
  };

  it('is its own kind, not an SSD', () => {
    expect(hardwareFacts(emmcOnly()).storage).toEqual({
      status: 'ok',
      value: { best: 'emmc', hasHdd: false, hasSsd: false, hasEmmc: true, hasNvme: false, largestGB: 128 },
    });
  });

  it('SD (bus 12) counts as eMMC too', () => {
    const s = emmcOnly();
    s.disks.value[0]!.busType = 12;
    expect(hardwareFacts(s).storage).toMatchObject({ value: { best: 'emmc', hasSsd: false } });
  });

  it('is not "fast storage" in the verdict, with its own issue', () => {
    const f = hardwareFacts(emmcOnly());
    const v = verdict(f, 'office', 'cloud');
    if (v.status !== 'ok') throw new Error('expected ok');
    expect(v.rows.find((r) => r.key === 'storage_type')).toMatchObject({ status: 'ok', level: 0 });
    expect(v.issues.map((m) => m.key)).toContain('verdict.issue.storage_emmc');
  });

  it('does not satisfy the SSD requirement of the AI agents tier', () => {
    const ai = aiReadiness(hardwareFacts(emmcOnly()));
    if (ai.status !== 'ok') throw new Error('expected ok');
    expect(ai.tiers.find((t) => t.key === 'agents')?.level).toBe(0);
  });

  it('recommendations explain eMMC instead of suggesting SATA to NVMe', () => {
    const s = emmcOnly();
    const r = analyze(s).recommendations;
    if (!('inside' in r)) throw new Error('expected ok');
    const keys = r.inside.map((m) => m.key);
    expect(keys).toContain('reco.inside.storage_emmc');
    expect(keys).not.toContain('reco.inside.storage_sata_to_nvme');
  });
});

describe('NPUs are selected by device class', () => {
  it('the engine counts every listed accelerator, whatever its name', () => {
    const s = fixture('synth-i7-1360p');
    s.computeAccelerators = { status: 'ok', source: 't', value: [{ name: 'Some Vendor Device', manufacturer: null }] };
    expect(hardwareFacts(s).npuDevices).toMatchObject({ status: 'ok', value: ['Some Vendor Device'] });
  });
});
