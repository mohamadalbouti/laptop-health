import { describe, expect, it } from 'vitest';
import { consistencyProblems } from './fixture-consistency.ts';
import { buildFixtures, unexpectedProblems } from './build-fixtures.ts';
import { BAD_START_PID, DELIBERATELY_INCONSISTENT, i7_1360p, proc } from './synth.ts';
import { riskReport, scoreAll } from '../../src/engine/risk-score.ts';
import { FIXTURE_NAMES, fixture, rawFixture } from '../../tests/helpers/fixtures.ts';

// synth-i7-1360p: collectedAt 2026-06-01T12:00:00Z, uptime 30 h.
const base = i7_1360p;

describe('each consistency rule fires', () => {
  it('a clean synthetic snapshot has no problems', () => {
    expect(consistencyProblems(base())).toEqual([]);
  });

  it('process start after collectedAt', () => {
    const s = base();
    s.sample.processes.value.push(proc({ pid: 9001, name: 'x.exe', startTime: '2026-06-01T12:00:01Z' }));
    expect(consistencyProblems(s)).toEqual([
      'sample.processes[pid=9001].startTime: 2026-06-01T12:00:01Z is after collectedAt 2026-06-01T12:00:00Z',
    ]);
  });

  it('process start before the last boot (beyond the rounding tolerance)', () => {
    const s = base();
    s.sample.processes.value.push(proc({ pid: 9002, name: 'x.exe', startTime: '2026-05-30T00:00:00Z' }));
    expect(consistencyProblems(s)).toEqual([
      'sample.processes[pid=9002].startTime: 2026-05-30T00:00:00Z is before the last boot (collectedAt - uptimeHours 30)',
    ]);
  });

  it('within the uptime rounding tolerance is fine', () => {
    const s = base();
    s.sample.processes.value.push(proc({ pid: 9003, name: 'x.exe', startTime: '2026-05-31T05:30:00Z' })); // boot - 30 min
    expect(consistencyProblems(s)).toEqual([]);
  });

  it('BIOS date after collectedAt', () => {
    const s = base();
    s.system.biosReleaseDate.value = '2026-06-02';
    expect(consistencyProblems(s)).toEqual(['system.biosReleaseDate: 2026-06-02 is after collectedAt 2026-06-01T12:00:00Z']);
  });

  it('Windows install date after collectedAt', () => {
    const s = base();
    s.system.installDate.value = '2027-01-01';
    expect(consistencyProblems(s)).toEqual(['system.installDate: 2027-01-01 is after collectedAt 2026-06-01T12:00:00Z']);
  });

  it('the same day as collectedAt is not the future', () => {
    const s = base();
    s.system.installDate.value = '2026-06-01';
    expect(consistencyProblems(s)).toEqual([]);
  });

  it('any other date in the future: driver date, task run time', () => {
    const s = base();
    s.gpus.value[0]!.driverDate = '2030-01-01';
    s.autostart.scheduledTasks.value.push({ path: '\\', name: 't', state: null, actions: [], lastRunTime: '2026-07-01T00:00:00Z' });
    expect(consistencyProblems(s)).toEqual([
      'gpus[0].driverDate: 2030-01-01 is after collectedAt 2026-06-01T12:00:00Z',
      'autostart.scheduledTasks[2].lastRunTime: 2026-07-01T00:00:00Z is after collectedAt 2026-06-01T12:00:00Z',
    ]);
  });

  it('a date-time without a zone', () => {
    const s = base();
    s.sample.processes.value.push(proc({ pid: 9004, name: 'x.exe', startTime: '2026-06-01T10:00:00' }));
    expect(consistencyProblems(s)).toEqual(['sample.processes[pid=9004].startTime: 2026-06-01T10:00:00 has no timezone']);
  });

  it('collectedAt missing or unzoned stops the check with one clear problem', () => {
    const s = base() as unknown as Record<string, unknown>;
    s.collectedAt = '2026-06-01T12:00:00';
    expect(consistencyProblems(s)).toEqual(['collectedAt: "2026-06-01T12:00:00" is not a zoned ISO date-time']);
  });
});

describe('every committed fixture is consistent', () => {
  it.each(FIXTURE_NAMES)('%s has no problems beyond the declared ones', (name) => {
    expect(unexpectedProblems(name, rawFixture(name))).toEqual([]);
  });

  it('the generator refuses an undeclared contradiction', () => {
    expect(() => buildFixtures()).not.toThrow();
    const s = base();
    s.system.biosReleaseDate.value = '2027-01-01';
    expect(unexpectedProblems('synth-i7-1360p', s)).toHaveLength(1);
  });

  it('a deliberate fixture that loses its contradiction fails too', () => {
    expect(unexpectedProblems('synth-bad-start-time', base())).toEqual([
      `declared but not present: ${DELIBERATELY_INCONSISTENT['synth-bad-start-time']![0]!}`,
    ]);
  });
});

describe('real-ryzen-4700u: lifetime CPU is actually computed', () => {
  const s = fixture('real-ryzen-4700u');
  const all = scoreAll(s);
  // The service svchost cannot be opened at user privilege: no times.
  const opened = all.filter((p) => p.path !== null);

  it('every process the collector could open gets a value, none is unavailable', () => {
    expect(opened.length).toBe(all.length - 1);
    for (const p of opened) expect(['hit', 'clear'], p.name).toContain(p.indicators.lifetimeCpu.status);
    const r = riskReport(s);
    if (r.status !== 'ok') throw new Error('expected ok');
    const c = r.coverage.lifetimeCpu;
    expect(c.evaluated).toBe(opened.length);
    expect(c.unavailable + c.needsAdmin).toBe(1);
  });

  it('values are the designed averages, divided by this machine\'s real thread count', () => {
    const pct = Object.fromEntries(opened.map((p) => [p.name, p.indicators.lifetimeCpu.detail?.pct]));
    expect(pct).toEqual({ 'explorer.exe': 0.8, 'msedge.exe': 4, 'Code.exe': 2.5 });
  });
});

describe('the start-time guard stays covered', () => {
  it('synth-bad-start-time: the process starting after collectedAt is unavailable, never computed', () => {
    const p = scoreAll(fixture('synth-bad-start-time')).find((x) => x.pid === BAD_START_PID)!;
    expect(p.indicators.lifetimeCpu).toEqual({ status: 'unavailable', detail: { reason: 'implausible_start_time' } });
  });

  it('the other processes in it are still computed', () => {
    const rest = scoreAll(fixture('synth-bad-start-time')).filter((x) => x.pid !== BAD_START_PID && x.path !== null);
    for (const p of rest) expect(p.indicators.lifetimeCpu.status).toBe('clear');
  });
});
