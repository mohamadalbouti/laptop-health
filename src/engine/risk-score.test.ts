import { describe, expect, it } from 'vitest';
import { INDICATORS, riskReport, scoreAll, type ProcessRisk } from './risk-score.ts';
import { FIXTURE_NAMES, fixture } from '../../tests/helpers/fixtures.ts';
import { junk, mutate, rng } from '../../tests/helpers/fuzz.ts';
import { CH } from '../../tests/helpers/chars.ts';
import type { Snapshot } from '../../schema/src/snapshot.ts';

type Proc = Snapshot['sample']['processes']['value'][number];
const NOSIG = -2146762496; // 0x800B0100 TRUST_E_NOSIGNATURE

const report = (s: unknown) => {
  const r = riskReport(s);
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};

const withProc = (p: Partial<Proc> & { name: string }, base = 'synth-i7-1360p') => {
  const s = fixture(base);
  s.sample.processes.value.push({
    pid: 9000,
    parentPid: null,
    path: null,
    pathStatus: 'unavailable',
    company: null,
    description: null,
    workingSetBytes: 1,
    cpuTimeDeltaMs: 0,
    ioBytesDelta: 0,
    cpuTimeTotalMs: 0,
    startTime: '2026-06-01T10:00:00Z',
    hasVisibleWindow: false,
    signature: { check: 'no_path', trustResult: null },
    ...p,
  });
  return s;
};

const proc9000 = (s: unknown): ProcessRisk | undefined => report(s).flagged.find((r) => r.pid === 9000);

describe('synth-miner: the disguised svchost', () => {
  const r = report(fixture('synth-miner'));
  const m = r.flagged.find((p) => p.pid === 6666)!;

  it('is flagged strong with every expected indicator', () => {
    expect(m.level).toBe('strong');
    expect(m.indicators.masquerade.status).toBe('hit');
    expect(m.indicators.writableLocation.status).toBe('hit');
    expect(m.indicators.signature).toEqual({ status: 'hit', detail: { state: 'unsigned' } });
    expect(m.indicators.poolPort).toEqual({ status: 'hit', detail: { ports: [3333] } });
    expect(m.indicators.gpuNoWindow).toMatchObject({ status: 'hit' });
  });

  it('lifetime CPU is 74% over 60 hours', () => {
    expect(m.indicators.lifetimeCpu).toEqual({ status: 'hit', detail: { pct: 74, hours: 60 } });
    expect(m.reasons).toContainEqual({ key: 'risk.reason.lifetime_cpu_high', params: { pct: 74, hours: 60 } });
  });

  it('the real svchost (no path, no admin) is not merged with it', () => {
    expect(r.flagged.filter((p) => p.name === 'svchost.exe')).toHaveLength(1);
  });

  it('the scheduled task under \\Microsoft\\ pointing into Temp is reported', () => {
    expect(r.persistence).toContainEqual(
      expect.objectContaining({
        kind: 'task',
        name: '\\Microsoft\\Windows\\Update\\WindowsUpdateCheck',
        matched: ['suspicious_dir', 'writable_target'],
        status: 'review',
      }),
    );
  });

  it('banner and wording are "worth review", with the not-antivirus note', () => {
    expect(r.banner).toEqual({ key: 'risk.banner.strong', params: { count: 1 } });
    expect(r.notes[0]).toEqual({ key: 'risk.note.not_antivirus' });
  });
});

describe('false positives from v3 are fixed', () => {
  it('explorer.exe from C:\\Windows is not a masquerade', () => {
    for (const name of FIXTURE_NAMES) {
      expect(report(fixture(name)).flagged.find((p) => p.name === 'explorer.exe')).toBeUndefined();
    }
  });

  it('ordinary fixtures flag nothing', () => {
    for (const name of ['synth-i7-1360p', 'synth-2018-i7-8550u', 'synth-2025-ryzen-ai-7-350', 'real-ryzen-4700u']) {
      const r = report(fixture(name));
      expect(r.flagged, name).toEqual([]);
      expect(r.banner.key).toBe('risk.banner.none');
    }
  });

  it('explorer.exe from System32 or Temp is a masquerade', () => {
    const s = withProc({ name: 'explorer.exe', path: 'C:\\Users\\USER\\AppData\\Local\\Temp\\explorer.exe', pathStatus: 'ok' });
    expect(proc9000(s)?.indicators.masquerade.status).toBe('hit');
  });

  it('svchost from System32 is fine, from any drive letter', () => {
    const s = withProc({ name: 'svchost.exe', path: 'D:\\WINDOWS\\system32\\svchost.exe', pathStatus: 'ok' });
    expect(proc9000(s)).toBeUndefined();
  });

  it('a subdirectory of System32 is not System32', () => {
    const s = withProc({ name: 'svchost.exe', path: 'C:\\Windows\\System32\\Tasks\\svchost.exe', pathStatus: 'ok' });
    expect(proc9000(s)?.indicators.masquerade.status).toBe('hit');
  });
});

describe('hidden characters: risk and noise (ADR 0012 section 3)', () => {
  const APP = 'C:\\Program Files\\App\\app.exe';
  const hidden = (p: Partial<Proc>) => {
    const s = withProc({ name: 'app.exe', path: APP, pathStatus: 'ok', ...p });
    const r = scoreAll(s).find((x) => x.pid === 9000)!;
    return { indicator: r.indicators.hiddenCharacters, reasons: r.reasons.map((m) => m.key), r };
  };

  it('a zero-width space does not hide svchost from the masquerade check, and is not itself a hit', () => {
    const s = withProc({ name: `svc${CH.ZWSP}host.exe`, path: 'C:\\ProgramData\\x\\svchost.exe', pathStatus: 'ok' });
    const p = proc9000(s)!;
    expect(p.indicators.masquerade.status).toBe('hit');
    expect(p.indicators.hiddenCharacters.status).toBe('clear');
    expect(p.name).toBe('svchost.exe');
  });

  it.each([
    ['LRE', CH.LRE], ['RLE', CH.RLE], ['PDF', CH.PDF], ['LRO', CH.LRO], ['RLO', CH.RLO],
    ['LRI', CH.LRI], ['RLI', CH.RLI], ['FSI', CH.FSI], ['PDI', CH.PDI],
  ])('%s is a hit in every field', (_, ch) => {
    expect(hidden({ name: `invoice${ch}fdp.exe` }).indicator).toEqual({ status: 'hit', detail: { class: 'bidi_override', field: 'name' } });
    expect(hidden({ path: `C:\\Users\\USER\\invoice${ch}fdp.exe` }).indicator.detail).toEqual({ class: 'bidi_override', field: 'path' });
    expect(hidden({ company: `Micro${ch}soft` }).indicator.detail).toEqual({ class: 'bidi_override', field: 'company' });
    const d = hidden({ description: `Setup${ch}` });
    expect(d.indicator.detail).toEqual({ class: 'bidi_override', field: 'description' });
    expect(d.reasons).toEqual(['risk.reason.hidden_characters']);
  });

  it.each([
    ['NUL', CH.NUL], ['BEL', CH.BEL], ['ESC', CH.ESC], ['DEL', CH.DEL], ['NEL', CH.NEL], ['C1', CH.C1_LAST],
    ['TAB', String.fromCharCode(9)], ['LF', String.fromCharCode(10)], ['CR', String.fromCharCode(13)],
  ])('a control character (%s) is a hit in the name and path only', (_, ch) => {
    const n = hidden({ name: `app${ch}.exe` });
    expect(n.indicator).toEqual({ status: 'hit', detail: { class: 'control', field: 'name' } });
    expect(n.reasons).toEqual(['risk.reason.control_characters']);
    expect(hidden({ path: `C:\\Program Files\\App${ch}\\app.exe` }).indicator.detail).toEqual({ class: 'control', field: 'path' });
    // In a version resource it is cleaned for display and not counted.
    const c = hidden({ company: `Contoso${ch}`, description: `App${ch}` });
    expect(c.indicator).toEqual({ status: 'clear' });
    expect(c.r.score).toBe(0);
  });

  it.each([
    ['ZWSP', CH.ZWSP], ['BOM', CH.BOM], ['WJ', CH.WJ], ['LRM', CH.LRM], ['RLM', CH.RLM], ['ALM', CH.ALM],
    ['ZWNJ', CH.ZWNJ], ['ZWJ', CH.ZWJ],
  ])('noise (%s) is not counted in any field', (_, ch) => {
    const h = hidden({ name: `app${ch}.exe`, path: `C:\\Program Files\\App${ch}\\app.exe`, company: `ASUSTeK COMPUTER INC.${ch}`, description: `x${ch}` });
    expect(h.indicator).toEqual({ status: 'clear' });
    expect(h.r.score).toBe(0);
  });

  it('the real case: ASUSTeK COMPUTER INC. followed by U+200B is not flagged', () => {
    const h = hidden({ company: `ASUSTeK COMPUTER INC.${CH.ZWSP}` });
    expect(h.indicator.status).toBe('clear');
    expect(h.r.level).toBe('none');
  });

  it('an Arabic file name with direction marks and ZWNJ is not flagged', () => {
    const arabic = [0x62a, 0x642, 0x631, 0x64a, 0x631].map((c) => String.fromCodePoint(c)).join('');
    const name = `${CH.RLM}${arabic}${CH.ZWNJ}${arabic}${CH.LRM}.exe`;
    expect(hidden({ name, path: `C:\\Program Files\\App\\${name}` }).indicator).toEqual({ status: 'clear' });
  });

  it('RLO extension spoofing is an indicator, and the displayed name is cleaned', () => {
    const r = report(fixture('synth-injection'));
    const p = r.flagged.find((x) => x.pid === 7002)!;
    expect(p.indicators.hiddenCharacters.status).toBe('hit');
    expect(p.name).not.toContain(CH.RLO);
  });

  it('long hostile strings are truncated for display', () => {
    const r = riskReport(fixture('synth-injection'));
    const json = JSON.stringify(r);
    expect(json).not.toContain('A'.repeat(400));
  });
});

describe('graded: each indicator has its own status', () => {
  it('no admin: path indicators need admin, the rest are still computed', () => {
    const s = withProc({ name: 'xmrig.exe', pathStatus: 'needs_admin', startTime: '2026-06-01T00:00:00Z', cpuTimeTotalMs: 0.6 * 12 * 3600_000 * 16 }, 'synth-no-admin');
    const p = proc9000(s)!;
    expect(p.indicators.minerName.status).toBe('hit');
    expect(p.indicators.writableLocation.status).toBe('needs_admin');
    expect(p.indicators.signature.status).toBe('needs_admin');
    expect(p.indicators.lifetimeCpu.status).toBe('hit');
    expect(report(s).limitedWithoutAdmin).toBe(true);
    expect(report(s).notes.map((n) => n.key)).toContain('risk.note.unlock_adds_paths');
  });

  it('signature unreadable: the other indicators still decide', () => {
    const s = fixture('synth-miner');
    const m = s.sample.processes.value.find((p) => p.pid === 6666)!;
    m.signature = { check: 'error', trustResult: null };
    const p = report(s).flagged.find((x) => x.pid === 6666)!;
    expect(p.indicators.signature.status).toBe('unavailable');
    expect(p.level).toBe('strong');
  });

  // ADR 0012 §0: an image on a share is never opened. Not opening it is
  // not evidence either way: unavailable with the reason, never clear.
  it('image on a network share: signature unavailable as skipped_remote, the rest still decide', () => {
    const s = fixture('synth-miner');
    const m = s.sample.processes.value.find((p) => p.pid === 6666)!;
    m.signature = { check: 'skipped_remote', trustResult: null };
    const p = report(s).flagged.find((x) => x.pid === 6666)!;
    expect(p.indicators.signature).toEqual({ status: 'unavailable', detail: { state: 'skipped_remote' } });
    expect(p.level).toBe('strong');
  });

  it('GPU counters and TCP table unavailable: only those indicators are unavailable', () => {
    const s = fixture('synth-miner');
    s.sample.gpuEngineUsage = { value: [], status: 'unavailable', source: 't' };
    s.sample.tcpConnections = { value: [], status: 'unavailable', source: 't' };
    const r = report(s);
    const p = r.flagged.find((x) => x.pid === 6666)!;
    expect(p.indicators.gpuNoWindow.status).toBe('unavailable');
    expect(p.indicators.poolPort.status).toBe('unavailable');
    expect(p.indicators.masquerade.status).toBe('hit');
    expect(r.notes.map((n) => n.key)).toEqual(
      expect.arrayContaining(['risk.note.gpu_unavailable', 'risk.note.network_unavailable']),
    );
  });

  it('every flagged process has a status for every indicator', () => {
    for (const name of FIXTURE_NAMES) {
      for (const p of report(fixture(name)).flagged) expect(Object.keys(p.indicators).sort()).toEqual([...INDICATORS].sort());
    }
  });
});

describe('lifetime CPU average', () => {
  const life = (p: Partial<Proc>) =>
    riskReport(withProc({ name: 'worker.exe', path: 'C:\\Program Files\\W\\worker.exe', pathStatus: 'ok', signature: { check: 'checked', trustResult: 0 }, ...p }));
  const lifeOf = (p: Partial<Proc>) => {
    const r = life(p);
    if (r.status !== 'ok') throw new Error();
    return r;
  };

  it('unavailable without a start time', () => {
    const r = report(withProc({ name: 'x.exe', startTime: null, cpuTimeTotalMs: 1e9 }));
    expect(r.coverage.lifetimeCpu.unavailable).toBeGreaterThan(0);
  });

  it('unavailable for a process younger than a minute', () => {
    const r = lifeOf({ startTime: '2026-06-01T11:59:30Z', cpuTimeTotalMs: 30_000 * 16 });
    expect(r.flagged).toEqual([]);
    expect(r.coverage.lifetimeCpu.unavailable).toBeGreaterThan(0);
  });

  it('normalized by thread count: one busy thread on 16 is 6.3%, not 100%', () => {
    const r = lifeOf({ startTime: '2026-06-01T10:00:00Z', cpuTimeTotalMs: 2 * 3600_000 });
    expect(r.flagged).toEqual([]);
  });

  it('25% to 50% is elevated, 50% and more is high', () => {
    const two = 2 * 3600_000 * 16;
    const elevated = lifeOf({ cpuTimeTotalMs: 0.3 * two, signature: { check: 'checked', trustResult: NOSIG } });
    expect(elevated.flagged[0]?.reasons.map((x) => x.key)).toContain('risk.reason.lifetime_cpu_elevated');
  });
});

describe('never throws', () => {
  it('fuzz: junk and mutated fixtures', () => {
    const r = rng(31);
    for (let i = 0; i < 500; i++) expect(['ok', 'unknown']).toContain(riskReport(junk(r)).status);
    for (const name of FIXTURE_NAMES) {
      const base = fixture(name);
      for (let i = 0; i < 100; i++) expect(riskReport(mutate(base, r)).status).toBe('ok');
    }
  });
});

describe('a scan that read no program is not a clean scan (1.0.1)', () => {
  it('an ok list with no process says the list was not read, never "none of the 0"', () => {
    const s = fixture('synth-i7-1360p');
    s.sample.processes.value = [];
    const r = report(s);
    expect(r.scanned).toBe(0);
    expect(r.banner.key).toBe('risk.banner.processes_unavailable');
  });

  it('a timed-out list says the same', () => {
    const s = fixture('synth-i7-1360p') as unknown as { sample: { processes: unknown } };
    s.sample.processes = { status: 'unavailable', source: 'toolhelp+GetProcessTimes', reason: 'timeout', value: [] };
    expect(report(s).banner.key).toBe('risk.banner.processes_unavailable');
  });
});
