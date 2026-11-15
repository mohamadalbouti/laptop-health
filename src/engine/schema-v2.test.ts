// Schema v2 (ADR 0011): Field.reason, stageTimings[].status, startup
// locations as fixed labels, startupEntries.user removed.

import { describe, expect, it } from 'vitest';
import { STARTUP_LOCATIONS } from '../../schema/src/snapshot.ts';
import { rawFixture } from '../../tests/helpers/fixtures.ts';
import { normalizeSnapshot } from './normalize.ts';
import { exportSnapshot, redactText } from './redact.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const base = (): Json => structuredClone(rawFixture('synth-i7-1360p')) as Json;

describe('Field.reason', () => {
  it('passes a known reason through, on Field and ListField', () => {
    const s = base();
    s.cpu.loadPct = { value: null, status: 'unavailable', source: 'pdh', reason: 'timeout' };
    s.autostart.services = { value: [], status: 'unavailable', source: 'wmi:Win32_Service', reason: 'timeout' };
    const r = normalizeSnapshot(s);
    expect(r.snapshot.cpu.loadPct).toEqual({ value: null, status: 'unavailable', source: 'pdh', reason: 'timeout' });
    expect(r.snapshot.autostart.services.reason).toBe('timeout');
    expect(r.issues).toEqual([]);
  });

  it('drops an unknown reason with an issue, and keeps the value', () => {
    const s = base();
    s.cpu.cores = { value: 12, status: 'ok', source: 'wmi', reason: '<b>free text</b>' };
    const r = normalizeSnapshot(s);
    expect(r.snapshot.cpu.cores).toEqual({ value: 12, status: 'ok', source: 'wmi' });
    expect(r.issues).toEqual([expect.objectContaining({ path: '$.cpu.cores.reason', code: 'parse_failed' })]);
  });
});

describe('stageTimings[].status', () => {
  it('keeps the outcome of each stage', () => {
    const s = base();
    s.collector.stageTimings.value = [
      { stage: 'wmi.system', ms: 8000, status: 'timeout' },
      { stage: 'sample', ms: 10000, status: 'partial' },
    ];
    const r = normalizeSnapshot(s);
    expect(r.snapshot.collector.stageTimings.value).toEqual(s.collector.stageTimings.value);
  });

  it('drops a stage without a valid status rather than inventing "ok"', () => {
    const s = base();
    s.collector.stageTimings.value = [{ stage: 'x', ms: 1 }, { stage: 'y', ms: 2, status: 'fine' }];
    const r = normalizeSnapshot(s);
    expect(r.snapshot.collector.stageTimings.value).toEqual([]);
    expect(r.issues.filter((i) => i.code === 'dropped_item')).toHaveLength(2);
  });
});

describe('startupEntries.location: a fixed label, never a path', () => {
  it('accepts every documented label', () => {
    const s = base();
    s.autostart.startupEntries.value = STARTUP_LOCATIONS.map((location, i) => ({ name: `e${i}`, command: 'x.exe', location }));
    const r = normalizeSnapshot(s);
    expect(r.snapshot.autostart.startupEntries.value).toHaveLength(STARTUP_LOCATIONS.length);
    expect(r.issues).toEqual([]);
  });

  it('drops an entry whose location is a raw path (it would carry the user name)', () => {
    const s = base();
    s.autostart.startupEntries.value = [
      { name: 'a', command: 'a.exe', location: String.raw`C:\Users\alice\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup` },
      { name: 'b', command: 'b.exe', location: 'HKLM Run' }, // the v1 free-text form
    ];
    const r = normalizeSnapshot(s);
    expect(r.snapshot.autostart.startupEntries.value).toEqual([]);
    expect(r.issues.filter((i) => i.code === 'dropped_item')).toHaveLength(2);
  });

  it('has no user field any more; an extra one is not carried into the snapshot', () => {
    const s = base();
    s.autostart.startupEntries.value = [{ name: 'a', command: 'a.exe', location: 'hkcu_run', user: String.raw`PC\alice` }];
    const r = normalizeSnapshot(s);
    expect(JSON.stringify(r.snapshot)).not.toContain('alice');
  });
});

describe('startupEntries.command is redacted on export', () => {
  const cmd = String.raw`"C:\Users\alice\AppData\Local\Updater\up.exe" --silent`;

  it('redactText removes the user name from the command', () => {
    expect(redactText(cmd)).toBe(String.raw`"C:\Users\USER\AppData\Local\Updater\up.exe" --silent`);
  });

  it('the default export of a snapshot does not contain it', () => {
    const s = base();
    s.autostart.startupEntries.value = [{ name: 'up', command: cmd, location: 'startup_folder_user' }];
    const snap = normalizeSnapshot(s).snapshot;
    const out = JSON.stringify(exportSnapshot(snap).data);
    expect(out).not.toContain('alice');
    expect(out).toContain(JSON.stringify(String.raw`C:\Users\USER\AppData`).slice(1, -1));
  });
});
