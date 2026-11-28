// Schema v4 (ADR 0013): openStatus ok_elevated, a process the standard
// collector was denied and the elevated helper opened. The engine treats it
// as opened: its facts are judged like any other. What the helper cannot
// give (a sample delta, the package) stays missing, and is never read as
// "needs elevation" any more. A v3 snapshot is accepted as it is.

import { describe, expect, it } from 'vitest';
import { normalizeSnapshot } from './normalize.ts';
import { riskReport } from './risk-score.ts';
import { rawFixture } from '../../tests/helpers/fixtures.ts';
import { UNLOCKED_WORKER_PID } from '../../tools/lib/synth.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const unlocked = (): Json => structuredClone(rawFixture('synth-unlocked')) as Json;

const risk = (s: unknown) => {
  const r = riskReport(normalizeSnapshot(s).snapshot);
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};

const worker = (s: unknown) => risk(s).flagged.find((p) => p.pid === UNLOCKED_WORKER_PID);

describe('v4: processes opened by the elevated helper', () => {
  it('an unlocked fixture normalizes without a single repair', () => {
    const r = normalizeSnapshot(unlocked());
    expect(r.issues).toEqual([]);
    expect(r.schema).toEqual({ received: 4, supported: 4, compatibility: 'same' });
    const w = r.snapshot.sample.processes.value.find((p) => p.pid === UNLOCKED_WORKER_PID)!;
    expect(w.openStatus).toBe('ok_elevated');
    expect(w.cpuTimeDeltaMs).toBeNull();
    expect(w.signature.package).toBeUndefined();
  });

  it('an ok_elevated process is judged on its facts, like an opened one', () => {
    const w = worker(unlocked());
    expect(w).toBeDefined();
    expect(w!.indicators.lifetimeCpu).toMatchObject({ status: 'hit' });
    expect(w!.indicators.writableLocation.status).toBe('hit');
    expect(w!.indicators.signature).toMatchObject({ status: 'hit', detail: { state: 'unsigned' } });
    expect(w!.level).not.toBe('none');
  });

  it('the same process as the standard collector saw it is only "needs elevation"', () => {
    const s = unlocked();
    const p = s.sample.processes.value.find((x: Json) => x.pid === UNLOCKED_WORKER_PID);
    Object.assign(p, {
      openStatus: 'needs_admin',
      pathStatus: 'needs_admin',
      path: null,
      startTime: null,
      cpuTimeTotalMs: null,
      workingSetBytes: null,
      access: { check: 'no_path', folder: null, file: null },
      signature: { check: 'no_path', trustResult: null, package: null },
    });
    const all = risk(s);
    expect(all.flagged.find((x) => x.pid === UNLOCKED_WORKER_PID)).toBeUndefined();
    expect(all.coverage.lifetimeCpu.needsAdmin).toBeGreaterThan(risk(unlocked()).coverage.lifetimeCpu.needsAdmin);
  });

  it('a helper CPU total withheld by the collector (too late for the lifetime) is unavailable, not needs_admin', () => {
    const s = unlocked();
    s.sample.processes.value.find((x: Json) => x.pid === UNLOCKED_WORKER_PID).cpuTimeTotalMs = null;
    const w = worker(s);
    expect(w!.indicators.lifetimeCpu.status).toBe('unavailable');
  });

  it('a v3 snapshot is accepted as it is: only the version is noted', () => {
    const s = structuredClone(rawFixture('synth-miner')) as Json;
    s.schemaVersion = 3;
    const r = normalizeSnapshot(s);
    expect(r.schema).toEqual({ received: 3, supported: 4, compatibility: 'older' });
    expect(r.issues.map((i) => i.path)).toEqual(['$.schemaVersion']);
    expect(risk(s).flagged.find((p) => p.pid === 6666)?.level).toBe('strong');
  });
});
