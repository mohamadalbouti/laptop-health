import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeSnapshot } from '../src/engine/normalize.ts';
import { SCHEMA_VERSION } from '../schema/src/snapshot.ts';
import { safeText } from '../src/engine/safe-text.ts';
import { buildFixtures, SNAPSHOTS_DIR } from './lib/build-fixtures.ts';
import { findKeyLeaks, findTextLeaks } from './lib/leak-patterns.ts';
import { TRUST_E_NOSIGNATURE } from './lib/synth.ts';
import { CH } from '../tests/helpers/chars.ts';

const HOSTILE = [CH.RLO, CH.LRO, CH.RLI, CH.PDI, CH.ZWSP, CH.BOM, CH.NUL];

const built = buildFixtures();
const load = (name: string) => JSON.parse(readFileSync(join(SNAPSHOTS_DIR, `${name}.json`), 'utf8')) as unknown;

describe('generated fixtures', () => {
  it('committed files match the generator (no hand edits, no drift)', () => {
    for (const [path, text] of built) {
      expect(existsSync(path), `${path} missing: run npm run gen:fixtures`).toBe(true);
      expect(readFileSync(path, 'utf8'), `${path} drifted: run npm run gen:fixtures`).toBe(text);
    }
    const onDisk = readdirSync(SNAPSHOTS_DIR).map((f) => join(SNAPSHOTS_DIR, f));
    expect(onDisk.sort()).toEqual([...built.keys()].sort());
  });

  it('contain no personal data', () => {
    for (const [path, text] of built) {
      expect(findTextLeaks(text), path).toEqual([]);
      expect(findKeyLeaks(JSON.parse(text)), path).toEqual([]);
    }
  });

  it('are plain ASCII-safe: hostile characters are stored as escapes', () => {
    const text = readFileSync(join(SNAPSHOTS_DIR, 'synth-injection.json'), 'utf8');
    const BS = String.fromCharCode(92);
    expect(text).toContain(`${BS}u202E`);
    expect(text).not.toContain(CH.RLO);
    expect([...text].every((c) => c.codePointAt(0)! >= 0x20 || c === '\n')).toBe(true);
    expect([...text].every((c) => c.codePointAt(0)! < 0x2000)).toBe(true);
  });
});

describe('every fixture survives normalization', () => {
  const clean = [...built.keys()]
    .map((p) => p.split(/[\\/]/).pop()!.replace(/\.json$/, ''))
    .filter((n) => n !== 'synth-corrupt-field' && n !== 'synth-no-admin');

  // A fixture built on pre-v3 hardware keeps its version on purpose (the
  // engine's v2 path): the version note is then its only issue.
  it.each(clean)('%s normalizes with zero repairs', (name) => {
    const raw = load(name) as { schemaVersion: number };
    const expected = raw.schemaVersion < SCHEMA_VERSION ? [expect.objectContaining({ code: 'schema_version' })] : [];
    expect(normalizeSnapshot(raw).issues).toEqual(expected);
  });

  it('synth-no-admin: elevated fields become needs_admin, nothing else is touched', () => {
    const r = normalizeSnapshot(load('synth-no-admin'));
    expect(r.issues).toEqual([]);
    expect(r.snapshot.tpm.present?.status).toBe('needs_admin');
    expect(r.snapshot.disks.value[0]?.wearPct?.status).toBe('needs_admin');
    expect(r.snapshot.cpu.name.status).toBe('ok');
  });

  it('synth-corrupt-field: exactly one parse_failed, the rest intact', () => {
    const r = normalizeSnapshot(load('synth-corrupt-field'));
    expect(r.issues.map((i) => [i.path, i.code])).toEqual([['$.cpu.cores', 'parse_failed']]);
    expect(r.snapshot.cpu.cores).toMatchObject({ status: 'parse_failed', raw: 'twelve' });
    expect(r.snapshot.cpu.threads.value).toBe(16);
    expect(r.snapshot.memory.modules.value).toHaveLength(2);
  });
});

describe('fixture content matches its purpose', () => {
  it('real-ryzen-4700u keeps the real CPU, BIOS date and raw memory code', () => {
    const s = normalizeSnapshot(load('real-ryzen-4700u')).snapshot;
    // Raw from the collector: WMI pads this name with trailing spaces, and
    // the fixture keeps it that way (the engine must cope with it).
    expect(s.cpu.name.value).toMatch(/^AMD Ryzen 7 4700U with Radeon Graphics +$/);
    expect(s.schemaVersion).toBe(SCHEMA_VERSION);
    // The capture came from the v3 collector and keeps that version: v4
    // only added openStatus ok_elevated, so it is a valid v4 snapshot, and
    // the version note is its only issue (ADR 0013). The next real capture
    // replaces it.
    expect(load('real-ryzen-4700u')).toMatchObject({ schemaVersion: 3 });
    expect(s.system.biosReleaseDate.value).toBe('2022-02-11');
    expect(s.memory.modules.value.map((m) => m.smbiosMemoryType)).toEqual([30, 30]);
    expect(s.sample.processes.source).toBe('synthetic');
  });

  it('synth-miner has every indicator v3 looked for', () => {
    const s = normalizeSnapshot(load('synth-miner')).snapshot;
    const m = s.sample.processes.value.find((p) => p.pid === 6666)!;
    expect(m.name).toBe('svchost.exe');
    expect(m.path).toMatch(/\\Temp\\/);
    expect(m.signature.trustResult).toBe(TRUST_E_NOSIGNATURE);
    expect(s.sample.tcpConnections.value[0]?.remotePort).toBe(3333);
    const threads = s.cpu.threads.value!;
    const lifeMs = Date.parse(s.collectedAt!) - Date.parse(m.startTime!);
    expect(Math.round((m.cpuTimeTotalMs! / lifeMs / threads) * 100)).toBe(74);
    expect(lifeMs / 3_600_000).toBe(60);
  });

  it('synth-injection strings are neutralized by safeText', () => {
    const s = normalizeSnapshot(load('synth-injection')).snapshot;
    for (const p of s.sample.processes.value) {
      const shown = safeText(p.name);
      expect(shown.length).toBeLessThanOrEqual(300);
      for (const c of HOSTILE) expect(shown).not.toContain(c);
    }
    expect(s.sample.processes.value.some((p) => p.name.length === 10_000)).toBe(true);
  });
});
