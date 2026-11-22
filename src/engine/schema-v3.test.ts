// Schema v3 (ADR 0012): kernel access facts, openStatus, sessionId,
// signature.package, task actions as {execute, arguments}, persistence
// targets. A v2 snapshot still normalizes, and the engine says when it
// judged a location by the old name list instead of the kernel's answer.

import { describe, expect, it } from 'vitest';
import { normalizeSnapshot } from './normalize.ts';
import { riskReport } from './risk-score.ts';
import { prepare } from './analyze.ts';
import { rawFixture } from '../../tests/helpers/fixtures.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const v3 = (): Json => structuredClone(rawFixture('synth-miner')) as Json;

/** The same snapshot as a v2 collector would have sent it. */
const asV2 = (s: Json): Json => {
  s.schemaVersion = 2;
  delete s.collector.sessionId;
  for (const p of s.sample.processes.value) {
    delete p.openStatus;
    delete p.sessionId;
    delete p.access;
    delete p.signature.package;
  }
  for (const t of s.autostart.scheduledTasks.value) {
    t.actions = t.actions.map((a: Json) => (a.arguments ? `${a.execute} ${a.arguments}` : a.execute));
    delete t.targets;
  }
  for (const e of s.autostart.startupEntries.value) delete e.targets;
  return s;
};

const risk = (s: unknown) => {
  const r = riskReport(normalizeSnapshot(s).snapshot);
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};

describe('v3 fields pass through the normalizer', () => {
  it('a v3 fixture normalizes without a single repair', () => {
    const r = normalizeSnapshot(v3());
    expect(r.issues).toEqual([]);
    // The fixtures are now v4 (ADR 0013), which keeps every v3 field.
    expect(r.schema).toEqual({ received: 4, supported: 4, compatibility: 'same' });
  });

  it('keeps openStatus, sessionId, access and the package facts', () => {
    const s = v3();
    const p = s.sample.processes.value.find((x: Json) => x.pid === 6666);
    p.signature.package = { signatureKind: 'store', statusOk: true, imageInPackage: true };
    const out = normalizeSnapshot(s).snapshot.sample.processes.value.find((x) => x.pid === 6666)!;
    expect(out.openStatus).toBe('ok');
    expect(out.sessionId).toBe(1);
    expect(out.access).toEqual({ check: 'checked', folder: ['add_file', 'delete_child'], file: ['write_data', 'delete'] });
    expect(out.signature.package).toEqual({ signatureKind: 'store', statusOk: true, imageInPackage: true });
  });

  it('an unknown right is not passed on as a fact', () => {
    const s = v3();
    s.sample.processes.value.find((x: Json) => x.pid === 6666).access.folder = ['add_file', 'everything'];
    const r = normalizeSnapshot(s);
    expect(r.snapshot.sample.processes.value.find((x) => x.pid === 6666)!.access!.folder).toBeNull();
    expect(r.issues).toEqual([expect.objectContaining({ code: 'parse_failed' })]);
  });

  it('task actions are {execute, arguments} with their targets', () => {
    const t = normalizeSnapshot(v3()).snapshot.autostart.scheduledTasks.value.find((x) => x.name === 'WindowsUpdateCheck')!;
    expect(t.actions).toEqual([{ execute: 'C:\\Users\\USER\\AppData\\Local\\Temp\\svchost.exe', arguments: '--donate-level 1' }]);
    expect(t.targets).toEqual([
      expect.objectContaining({ action: 0, role: 'executable', resolution: 'as_written', path: t.actions[0]!.execute }),
    ]);
    expect(t.legacyActions).toBeUndefined();
  });
});

describe('a v2 snapshot is still accepted', () => {
  it('v2 action strings move to legacyActions, nothing is dropped', () => {
    const r = normalizeSnapshot(asV2(v3()));
    const t = r.snapshot.autostart.scheduledTasks.value.find((x) => x.name === 'WindowsUpdateCheck')!;
    expect(t.actions).toEqual([]);
    expect(t.legacyActions).toEqual(['C:\\Users\\USER\\AppData\\Local\\Temp\\svchost.exe --donate-level 1']);
    expect(r.issues.filter((i) => i.code !== 'schema_version')).toEqual([]);
    expect(r.schema.compatibility).toBe('older');
  });

  it('the input object is not modified by the upgrade', () => {
    const s = asV2(v3());
    const before = JSON.stringify(s);
    normalizeSnapshot(s);
    expect(JSON.stringify(s)).toBe(before);
  });

  it('persistence is still matched on the joined v2 text', () => {
    expect(risk(asV2(v3())).persistence).toContainEqual(
      expect.objectContaining({ kind: 'task', name: '\\Microsoft\\Windows\\Update\\WindowsUpdateCheck', matched: ['suspicious_dir'] }),
    );
  });

  it('the miner is still flagged on the name list, and the basis says so', () => {
    const r = risk(asV2(v3()));
    expect(r.flagged.find((p) => p.pid === 6666)?.level).toBe('strong');
    expect(r.locationBasis.nameList).toBeGreaterThan(0);
    expect(r.locationBasis.kernelProbe).toBe(0);
  });

  it('diagnostics shows the name_list basis', () => {
    const p = prepare(asV2(v3()));
    const d = p.diagnostics as { derived: Array<{ key: string; source: string }> };
    expect(d.derived).toContainEqual(expect.objectContaining({ key: 'writable_location', source: 'name_list' }));
  });
});
