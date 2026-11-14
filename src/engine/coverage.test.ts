// ADR 0012 §5: coverage is shown, not hidden. A process the scan could not
// open needs elevation (it is not "no data"), and each indicator says how
// many processes it judged and where the blocked ones live.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { INDICATORS, riskReport, scoreAll } from './risk-score.ts';
import { fixture } from '../../tests/helpers/fixtures.ts';
import type { Snapshot } from '../../schema/src/snapshot.ts';

type Proc = Snapshot['sample']['processes']['value'][number];

const report = (s: unknown) => {
  const r = riskReport(s);
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};

/** A process the unelevated scan could not open: no handle, so no facts. */
const blocked = (pid: number, sessionId: number | null): Proc => ({
  pid,
  parentPid: null,
  name: 'svc.exe',
  path: null,
  pathStatus: 'needs_admin',
  openStatus: 'needs_admin',
  sessionId,
  access: { check: 'no_path', folder: null, file: null },
  company: null,
  description: null,
  workingSetBytes: null,
  cpuTimeDeltaMs: null,
  ioBytesDelta: null,
  cpuTimeTotalMs: null,
  startTime: null,
  hasVisibleWindow: false,
  signature: { check: 'no_path', trustResult: null, package: null },
});

const withBlocked = (sessions: Array<number | null>, scanSession: number | null = 1) => {
  const s = fixture('synth-i7-1360p');
  s.collector.sessionId = scanSession;
  // The fixture's own blocked service is replaced, so the counts are exact.
  s.sample.processes.value = s.sample.processes.value.filter((p) => p.openStatus !== 'needs_admin');
  sessions.forEach((id, i) => s.sample.processes.value.push(blocked(9000 + i, id)));
  return s;
};

describe('a process that could not be opened needs elevation', () => {
  it('lifetime CPU is needs_admin, not unavailable/no_start_time', () => {
    const s = withBlocked([0]);
    const p = scoreAll(s).find((x) => x.pid === 9000)!;
    expect(p.indicators.lifetimeCpu).toEqual({ status: 'needs_admin', detail: { reason: 'process_not_opened' } });
    expect(p.indicators.writableLocation.status).toBe('needs_admin');
    expect(p.indicators.signature.status).toBe('needs_admin');
    // What needs no handle is still judged.
    expect(p.indicators.minerName.status).toBe('clear');
    expect(p.indicators.poolPort.status).toBe('clear');
  });

  it('an opened process with no start time stays unavailable: elevation would not help', () => {
    const s = withBlocked([]);
    const p = s.sample.processes.value.find((x) => x.name === 'msedge.exe')!;
    p.startTime = null;
    expect(scoreAll(s).find((x) => x.pid === p.pid)!.indicators.lifetimeCpu).toEqual({ status: 'unavailable', detail: { reason: 'no_start_time' } });
  });

  it('a v2 snapshot (no openStatus) keeps the old reading', () => {
    const s = withBlocked([0]);
    delete (s.sample.processes.value.at(-1) as Partial<Proc>).openStatus;
    expect(scoreAll(s).find((x) => x.pid === 9000)!.indicators.lifetimeCpu.status).toBe('unavailable');
  });
});

describe('coverage per indicator', () => {
  it('evaluated + unavailable + needsAdmin = total, for every indicator', () => {
    for (const name of ['synth-i7-1360p', 'synth-miner', 'synth-no-admin', 'synth-injection', 'real-ryzen-4700u']) {
      const r = report(fixture(name));
      for (const k of INDICATORS) {
        const c = r.coverage[k];
        expect(c.evaluated + c.unavailable + c.needsAdmin, `${name}.${k}`).toBe(c.total);
        expect(c.total, `${name}.${k}`).toBe(r.scanned);
        expect(c.services + c.inSession + c.otherSessions, `${name}.${k}`).toBe(c.needsAdmin);
        expect(c.excluded).toBeLessThanOrEqual(c.evaluated);
      }
    }
  });

  it('blocked processes are split into services, this session, and other sessions', () => {
    // 3 services, 2 in the scan's session, 1 in another user's, 1 unknown.
    const r = report(withBlocked([0, 0, 0, 1, 1, 2, null]));
    const c = r.coverage.lifetimeCpu;
    expect(c).toMatchObject({ needsAdmin: 7, services: 3, inSession: 2, otherSessions: 2 });
    expect(c.evaluated).toBe(c.total - 7);
    expect(r.coverageMessages.lifetimeCpu).toEqual({
      key: 'risk.coverage.indicator_other_sessions',
      params: { evaluated: c.evaluated, total: c.total, needsAdmin: 7, services: 3, inSession: 2, otherSessions: 2 },
    });
  });

  it('the usual case: services and system processes only', () => {
    const r = report(withBlocked([0, 0, 1]));
    const c = r.coverage.signature;
    expect(r.coverageMessages.signature).toEqual({
      key: 'risk.coverage.indicator',
      params: { evaluated: c.evaluated, total: c.total, needsAdmin: 3, services: 2, inSession: 1 },
    });
  });

  it('the scan session is unknown: nothing is claimed to be in "your session"', () => {
    const c = report(withBlocked([0, 1, 1], null)).coverage.lifetimeCpu;
    expect(c).toMatchObject({ services: 1, inSession: 0, otherSessions: 2 });
  });

  it('a scan from session 0 counts session 0 as services, never as "your session"', () => {
    const c = report(withBlocked([0, 0], 0)).coverage.lifetimeCpu;
    expect(c).toMatchObject({ services: 2, inSession: 0 });
  });

  it('nothing blocked: the complete message, with no claim about elevation', () => {
    const r = report(withBlocked([]));
    for (const k of INDICATORS) {
      expect(r.coverageMessages[k]).toEqual({
        key: 'risk.coverage.indicator_complete',
        params: { evaluated: r.coverage[k].evaluated, total: r.coverage[k].total },
      });
    }
    expect(r.limitedWithoutAdmin).toBe(false);
  });

  it('an indicator that needs no process handle is complete even when processes are blocked', () => {
    const r = report(withBlocked([0, 0, 1]));
    expect(r.coverageMessages.minerName.key).toBe('risk.coverage.indicator_complete');
    expect(r.coverage.poolPort.needsAdmin).toBe(0);
    expect(r.limitedWithoutAdmin).toBe(true);
  });
});

describe('the coverage sentences', () => {
  const load = (lang: string) => JSON.parse(readFileSync(`src/locales/${lang}.json`, 'utf8')) as { risk: { coverage: Record<string, string> } };
  const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it.each(['ar', 'en'])('%s: every sentence uses exactly the parameters the engine sends', (lang) => {
    const c = load(lang).risk.coverage;
    expect(params(c.indicator_complete!)).toEqual(['evaluated', 'total']);
    expect(params(c.indicator!)).toEqual(['evaluated', 'inSession', 'needsAdmin', 'services', 'total']);
    expect(params(c.indicator_other_sessions!)).toEqual(['evaluated', 'inSession', 'needsAdmin', 'otherSessions', 'services', 'total']);
  });

  it('never claims that everything running as the user is covered', () => {
    // Not measurable (the owner of a blocked process is unreadable without
    // elevation) and not true (a program started elevated runs as the user).
    expect(JSON.stringify(load('en').risk.coverage)).not.toMatch(/fully covered|everything running/i);
  });
});
