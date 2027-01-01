// Schema v5 (ADR 0030): a process that was not opened can still carry the
// times the system lists for it, and the file its service is registered to
// run. The engine judges both, says where the path came from, and keeps an
// older snapshot exactly as it was.

import { describe, expect, it } from 'vitest';
import { normalizeSnapshot } from './normalize.ts';
import { riskReport, scoreAll } from './risk-score.ts';
import { rawFixture } from '../../tests/helpers/fixtures.ts';
import { NATIVE_PLANTED_PID, NATIVE_STORE_PID } from '../../tools/lib/synth.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const fixture = (): Json => structuredClone(rawFixture('synth-native')) as Json;
const clean = (s: unknown) => normalizeSnapshot(s).snapshot;
const risk = (s: unknown) => {
  const r = riskReport(clean(s));
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};
const find = (s: Json, pid: number): Json => s.sample.processes.value.find((p: Json) => p.pid === pid);
const judged = (s: Json, pid: number) => scoreAll(clean(s)).find((p) => p.pid === pid)!;

describe('v5: readings without the helper', () => {
  it('normalizes without a repair', () => {
    const r = normalizeSnapshot(fixture());
    expect(r.issues).toEqual([]);
    expect(r.schema).toEqual({ received: 5, supported: 5, compatibility: 'same' });
  });

  it('judges a planted service on its registered file and lifetime, and says so', () => {
    const r = risk(fixture());
    const p = r.flagged.find((x) => x.pid === NATIVE_PLANTED_PID)!;
    expect(p).toMatchObject({ level: 'strong', pathFrom: 'service', path: 'C:\\ProgramData\\SvcWorker\\svcworker.exe' });
    expect(p.indicators.lifetimeCpu.status).toBe('hit');
    expect(p.indicators.writableLocation.status).toBe('hit');
    expect(r.notes).toContainEqual({ key: 'risk.note.service_paths', params: { count: 3 } });
  });

  it('catches a service that takes a system name from elsewhere', () => {
    const s = fixture();
    const p = find(s, NATIVE_PLANTED_PID);
    p.name = 'svchost.exe';
    p.serviceImagePath = 'C:\\ProgramData\\x\\svchost.exe';
    expect(judged(s, NATIVE_PLANTED_PID).indicators.masquerade.status).toBe('hit');
  });

  it('does not call a Store service unsigned when its package was not read', () => {
    const store = judged(fixture(), NATIVE_STORE_PID);
    expect(store.indicators.signature).toEqual({ status: 'unavailable', detail: { state: 'package_unread' } });
    expect(store.level).toBe('none');
  });

  it('a WindowsApps folder the user can write to, or an opened process, gets no such pass', () => {
    const writable = fixture();
    find(writable, NATIVE_STORE_PID).access = find(writable, NATIVE_PLANTED_PID).access;
    expect(judged(writable, NATIVE_STORE_PID).indicators.signature.status).toBe('hit');
    for (const path of ['C:\\Program Files\\X\\WindowsApps\\a\\storesvc.exe', 'C:\\WindowsApps\\a\\storesvc.exe']) {
      const other = fixture();
      find(other, NATIVE_STORE_PID).serviceImagePath = path;
      expect(judged(other, NATIVE_STORE_PID).indicators.signature.status, path).toBe('hit');
    }
    const opened = fixture();
    const p = find(opened, NATIVE_STORE_PID);
    Object.assign(p, { path: p.serviceImagePath, pathStatus: 'ok', openStatus: 'ok' });
    delete p.serviceImagePath;
    expect(judged(opened, NATIVE_STORE_PID).indicators.signature.status).toBe('hit');
  });

  it('a path read from the process wins over the registered one', () => {
    const s = fixture();
    Object.assign(find(s, NATIVE_PLANTED_PID), { path: 'C:\\Windows\\a.exe', pathStatus: 'ok' });
    expect(judged(s, NATIVE_PLANTED_PID)).toMatchObject({ path: 'C:\\Windows\\a.exe', pathFrom: 'process' });
  });

  it('times alone are judged; the path indicators still need elevation', () => {
    const w = judged(fixture(), 4345);
    expect(w.indicators.lifetimeCpu.status).toBe('clear');
    expect(w.indicators.signature.status).toBe('needs_admin');
    expect(w.pathFrom).toBeNull();
  });

  it('a start time without a CPU total is missing data, not "needs elevation"', () => {
    const s = fixture();
    find(s, 4345).cpuTimeTotalMs = null;
    expect(judged(s, 4345).indicators.lifetimeCpu).toEqual({ status: 'unavailable', detail: { reason: 'no_cpu_time' } });
  });

  it('a bidi override in the registered path is an indicator', () => {
    const s = fixture();
    find(s, NATIVE_STORE_PID).serviceImagePath = 'C:\\x\\a\u202Egpj.exe';
    expect(judged(s, NATIVE_STORE_PID).indicators.hiddenCharacters.status).toBe('hit');
  });

  it('a v4 snapshot is accepted as it is', () => {
    const s = structuredClone(rawFixture('synth-no-admin')) as Json;
    s.schemaVersion = 4;
    for (const d of s.disks.value) delete d.mediaErrorsTotal;
    const r = normalizeSnapshot(s);
    expect(r.schema.compatibility).toBe('older');
    expect(r.issues.map((i) => i.path)).toEqual(['$.schemaVersion']);
    expect(risk(s).notes.map((n) => n.key)).not.toContain('risk.note.service_paths');
  });
});
