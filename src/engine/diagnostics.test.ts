import { describe, expect, it } from 'vitest';
import { diagnostics, diagnosticsReport, type Translate } from './diagnostics.ts';
import { normalizeSnapshot } from './normalize.ts';
import { FIXTURE_NAMES, rawFixture } from '../../tests/helpers/fixtures.ts';
import { junk, rng } from '../../tests/helpers/fuzz.ts';

const t: Translate = (key, params) => (params ? `${key}(${JSON.stringify(params)})` : key);
const diag = (name: string) => diagnostics(normalizeSnapshot(rawFixture(name)));

describe('field table and counters', () => {
  it('one row per field with source and status', () => {
    const d = diag('synth-i7-1360p');
    expect(d.rows.find((r) => r.path === 'cpu.name')).toEqual({
      path: 'cpu.name',
      source: 'synthetic',
      status: 'ok',
      value: { kind: 'value', text: 'Intel(R) Core(TM) i7-1360P' },
      elevated: false,
    });
    expect(d.rows.find((r) => r.path === 'sample.processes')?.value).toEqual({ kind: 'list', count: 5 });
  });

  it('no-admin: elevated fields counted as needs_admin and marked elevated', () => {
    const d = diag('synth-no-admin');
    const tpm = d.rows.find((r) => r.path === 'tpm.present')!;
    expect(tpm).toMatchObject({ status: 'needs_admin', elevated: true });
    expect(d.rows.find((r) => r.path === 'disks[0].wearPct')).toMatchObject({ status: 'needs_admin', elevated: true });
    expect(d.counts.needs_admin).toBeGreaterThan(0);
    expect(d.notes.map((n) => n.key)).toContain('diag.note.needs_admin');
  });

  it('a corrupt field shows as parse_failed and is listed as a normalizer issue', () => {
    const d = diag('synth-corrupt-field');
    expect(d.rows.find((r) => r.path === 'cpu.cores')?.status).toBe('parse_failed');
    expect(d.counts.parse_failed).toBe(1);
    expect(d.issues.some((i) => i.path === '$.cpu.cores' && i.code === 'parse_failed')).toBe(true);
  });

  it('stage timings', () => {
    expect(diag('synth-i7-1360p')).toMatchObject({ stages: [{ stage: 'hardware', ms: 900 }, { stage: 'sample', ms: 3000 }], totalMs: 3900 });
  });

  it('counts add up to the rows', () => {
    for (const name of FIXTURE_NAMES) {
      const d = diag(name);
      expect(Object.values(d.counts).reduce((a, b) => a + b, 0)).toBe(d.rows.length);
    }
  });
});

describe('copied report is redacted', () => {
  it('no process names, paths, user names or IPs', () => {
    const report = diagnosticsReport(diag('synth-miner'), t, '1.0.0');
    expect(report).toContain('diag.report.title');
    expect(report).not.toMatch(/svchost/i);
    expect(report).not.toContain('203.0.113.50');
    expect(report).not.toContain('AppData');
  });

  it('a user name in a field value is redacted', () => {
    const raw = rawFixture('synth-i7-1360p') as { system: { systemModel: { value: string } } };
    raw.system.systemModel.value = 'C:\\Users\\samer\\model';
    const report = diagnosticsReport(diagnostics(normalizeSnapshot(raw)), t, '1.0.0');
    expect(report).not.toContain('samer');
    expect(report).toContain('C:\\Users\\USER\\model');
  });

  it('hostile strings arrive truncated and cleaned', () => {
    const d = diag('synth-injection');
    const name = d.rows.find((r) => r.path === 'cpu.name')!;
    expect(name.value.kind === 'value' && name.value.text.length).toBeLessThanOrEqual(80);
  });
});

describe('report values are short and clean', () => {
  it('names SpecFit and its version, trims strings, one decimal at most', () => {
    const raw = rawFixture('synth-i7-1360p') as { cpu: { name: { value: string }; loadPct: { value: number } }; system: { uptimeHours: { value: number; status: string } } };
    raw.cpu.name.value = 'AMD Ryzen 7 4700U with Radeon Graphics         ';
    raw.cpu.loadPct.value = 12.3456;
    raw.system.uptimeHours = { ...raw.system.uptimeHours, value: 0.04, status: 'ok' };
    const lines = diagnosticsReport(diagnostics(normalizeSnapshot(raw)), t, '1.2.3').split('\n');
    expect(lines[1]).toBe('diag.report.app: 1.2.3');
    const value = (path: string) => lines.find((l) => l.startsWith(`  ${path} |`))!.split(' | ')[3];
    expect(value('cpu.name')).toBe('AMD Ryzen 7 4700U with Radeon Graphics');
    expect(value('cpu.loadPct')).toBe('12.3');
    // Not zero, so never shown as zero.
    expect(value('system.uptimeHours')).toBe('<0.1');
  });
});

describe('never throws', () => {
  it('fuzz', () => {
    const r = rng(71);
    for (let i = 0; i < 300; i++) {
      const d = diagnostics(normalizeSnapshot(junk(r)));
      expect(d.status).toBe('ok');
      expect(typeof diagnosticsReport(d, t, '1.0.0')).toBe('string');
      expect(diagnostics(junk(r) as never).status).toBe('ok');
    }
  });
});
