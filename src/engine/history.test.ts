import { describe, expect, it } from 'vitest';
import { prepare } from './analyze.ts';
import { historyRecord, HISTORY_SCHEMA_VERSION } from './history.ts';
import { FIXTURE_NAMES, rawFixture } from '../../tests/helpers/fixtures.ts';

const KEYS = [
  'schemaVersion',
  'collectedAtMs',
  'elevated',
  'ramUsedPct',
  'cpuLoadPct',
  'diskBusyPct',
  'batteryHealthPct',
  'uptimeHours',
  'processes',
  'review',
  'strong',
  'poolPort',
  'needsAdminFields',
];

describe('historyRecord (ADR 0007 §6, ADR 0014 §B)', () => {
  it('is numbers only, with exactly the keys append_history accepts, for every fixture', () => {
    for (const name of FIXTURE_NAMES) {
      const r = historyRecord(prepare(rawFixture(name)), false);
      expect(Object.keys(r).sort(), name).toEqual([...KEYS].sort());
      for (const [k, v] of Object.entries(r)) {
        expect(v === null || (typeof v === 'number' && Number.isFinite(v)), `${name}.${k}`).toBe(true);
      }
      expect(r.schemaVersion).toBe(HISTORY_SCHEMA_VERSION);
    }
  });

  it('counts the miner fixture\'s indicators and its time', () => {
    const p = prepare(rawFixture('synth-miner'));
    const r = historyRecord(p, true);
    expect(r.elevated).toBe(1);
    expect(r.strong + r.review).toBeGreaterThan(0);
    expect(r.collectedAtMs).toBe(Date.parse('2026-06-01T12:00:00Z'));
    expect(r.cpuLoadPct).toBe(12);
    expect(r.ramUsedPct).not.toBeNull();
  });

  it('never throws and stays in range on garbage', () => {
    for (const raw of [null, 42, 'x', [], { schemaVersion: 4, memory: { totalVisibleBytes: { value: -1, status: 'ok' } } }]) {
      const r = historyRecord(prepare(raw), false);
      expect(r.elevated).toBe(0);
      for (const k of ['ramUsedPct', 'cpuLoadPct', 'diskBusyPct'] as const) {
        const v = r[k];
        expect(v === null || (v >= 0 && v <= 100)).toBe(true);
      }
    }
  });

  it('counts needs_admin fields from the diagnostics counter', () => {
    const r = historyRecord(prepare(rawFixture('synth-no-admin')), false);
    expect(r.needsAdminFields).toBeGreaterThan(0);
  });
});
