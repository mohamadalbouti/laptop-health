import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { describe, expect, it } from 'vitest';
import { Field, List, ListField, Maybe } from '../../schema/src/field.ts';
import { SCHEMA_VERSION, Snapshot } from '../../schema/src/snapshot.ts';
import { junk, mutate, rng } from '../../tests/helpers/fuzz.ts';
import { normalize, normalizeSnapshot } from './normalize.ts';

// ---------------------------------------------------------------------------
// A small schema so each rule is visible in isolation.
const Item = Type.Object({ id: Type.Integer(), label: Maybe(Type.String()) });
const Mini = Type.Object({
  list: ListField(Item),
  tags: Type.Object({ names: List(Type.String()) }),
  count: Field(Type.Integer()),
});

const okList = (value: unknown) => ({ value, status: 'ok', source: 'test' });

describe('ListField: arrays are always arrays (SPEC 5.3-C)', () => {
  it('empty array stays empty', () => {
    const { value } = normalize(Mini, { list: okList([]) });
    expect(value.list.value).toEqual([]);
  });

  it('null becomes []', () => {
    const { value } = normalize(Mini, { list: okList(null) });
    expect(value.list.value).toEqual([]);
  });

  it('undefined becomes []', () => {
    const { value } = normalize(Mini, { list: { status: 'ok', source: 'test' } });
    expect(value.list.value).toEqual([]);
  });

  it('v3 PowerShell single-element unwrapping: a lone object becomes [object]', () => {
    // v3: `$x = if ($r) { @($r.reasons) }` turned a one-element array into
    // its element, so JS called .map() on a string and the report died.
    const { value, issues } = normalize(Mini, { list: okList({ id: 7, label: 'only' }) });
    expect(value.list.value).toEqual([{ id: 7, label: 'only' }]);
    expect(issues.some((i) => i.code === 'single_element_wrapped')).toBe(true);
  });

  it('multiple elements are kept in order', () => {
    const { value } = normalize(Mini, { list: okList([{ id: 1 }, { id: 2 }, { id: 3 }]) });
    expect(value.list.value.map((x) => x.id)).toEqual([1, 2, 3]);
  });

  it('a missing list becomes [] with status unavailable', () => {
    const { value } = normalize(Mini, {});
    expect(value.list).toMatchObject({ value: [], status: 'unavailable' });
  });

  it('a bare array (no wrapper) is accepted and reported', () => {
    const { value, issues } = normalize(Mini, { list: [{ id: 1 }] });
    expect(value.list.value).toEqual([{ id: 1, label: null }]);
    expect(issues.some((i) => i.code === 'unexpected_shape')).toBe(true);
  });

  it('an invalid item is dropped and reported, the others survive', () => {
    const { value, issues } = normalize(Mini, { list: okList([{ id: 1 }, { id: 'two' }, { id: 3 }]) });
    expect(value.list.value.map((x) => x.id)).toEqual([1, 3]);
    expect(issues.filter((i) => i.code === 'dropped_item')).toHaveLength(1);
  });
});

describe('plain List inside items: same four cases', () => {
  it.each([
    ['empty', [], []],
    ['null', null, []],
    ['undefined', undefined, []],
    ['single string (v3 unwrapping)', 'a', ['a']],
    ['multiple', ['a', 'b'], ['a', 'b']],
  ])('%s', (_label, input, expected) => {
    const { value } = normalize(Mini, { tags: { names: input } });
    expect(value.tags.names).toEqual(expected);
  });
});

describe('Field: per-field status, never a blanket rejection', () => {
  it('valid field passes through', () => {
    const { value } = normalize(Mini, { count: { value: 3, status: 'ok', source: 'wmi' } });
    expect(value.count).toEqual({ value: 3, status: 'ok', source: 'wmi' });
  });

  it('wrong value type becomes parse_failed and keeps the raw value', () => {
    const { value } = normalize(Mini, { count: { value: 'three', status: 'ok', source: 'wmi' } });
    expect(value.count).toEqual({ value: null, status: 'parse_failed', source: 'wmi', raw: 'three' });
  });

  it('a bare primitive where a Field is expected becomes parse_failed', () => {
    const { value } = normalize(Mini, { count: 3 });
    expect(value.count).toMatchObject({ value: null, status: 'parse_failed', raw: 3 });
  });

  it('unknown status becomes parse_failed', () => {
    const { value } = normalize(Mini, { count: { value: 3, status: 'great', source: 'x' } });
    expect(value.count.status).toBe('parse_failed');
  });

  it('status ok with a null value is not silently accepted', () => {
    const { value } = normalize(Mini, { count: { value: null, status: 'ok', source: 'x' } });
    expect(value.count.status).toBe('parse_failed');
  });

  it('non-ok statuses are kept as reported', () => {
    for (const status of ['needs_admin', 'unavailable', 'unknown'] as const) {
      const { value } = normalize(Mini, { count: { value: null, status, source: 'tpm_wmi' } });
      expect(value.count).toEqual({ value: null, status, source: 'tpm_wmi' });
    }
  });

  it('a missing field becomes unavailable, not zero', () => {
    const { value } = normalize(Mini, {});
    expect(value.count).toMatchObject({ value: null, status: 'unavailable' });
  });
});

// ---------------------------------------------------------------------------
// The real contract.

/**
 * Copy of a schema without `pattern`, keeping TypeBox's symbol keys.
 * Value.Create cannot invent a string that matches a pattern, and the
 * contract deliberately gives dates no default (a default date would be a
 * sentinel). The test fills the fields it needs with real values.
 */
function withoutPatterns<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(withoutPatterns) as T;
  if (schema === null || typeof schema !== 'object') return schema;
  const out: Record<PropertyKey, unknown> = {};
  for (const k of Reflect.ownKeys(schema)) {
    if (k === 'pattern') continue;
    out[k] = withoutPatterns((schema as Record<PropertyKey, unknown>)[k]);
  }
  return out as T;
}

function validSnapshot() {
  const s = Value.Create(withoutPatterns(Snapshot));
  s.schemaVersion = SCHEMA_VERSION;
  s.collectedAt = '2026-11-07T19:35:00Z';
  s.system.installDate = { value: '2024-03-01', status: 'ok', source: 'wmi:Win32_OperatingSystem.InstallDate' };
  s.system.biosReleaseDate = { value: '2023-11-20', status: 'ok', source: 'wmi:Win32_BIOS.ReleaseDate' };
  s.cpu.name = { value: 'AMD Ryzen 7 4700U with Radeon Graphics', status: 'ok', source: 'wmi:Win32_Processor.Name' };
  s.cpu.threads = { value: 8, status: 'ok', source: 'wmi:Win32_Processor.NumberOfLogicalProcessors' };
  s.memory.modules = {
    status: 'ok',
    source: 'wmi:Win32_PhysicalMemory',
    value: [
      {
        slot: 'DIMM 0', bank: 'P0 CHANNEL A', capacityBytes: 8589934592, speedMTs: 4266, configuredSpeedMTs: 4266,
        smbiosMemoryType: 30, formFactor: 1, manufacturer: null, partNumber: null,
      },
    ],
  };
  return s;
}

const countByStatus = (snap: unknown) => {
  const counts: Record<string, number> = {};
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.status === 'string' && 'source' in o && 'value' in o) counts[o.status] = (counts[o.status] ?? 0) + 1;
      Object.values(o).forEach(walk);
    }
  };
  walk(snap);
  return counts;
};

describe('normalizeSnapshot', () => {
  it('a valid snapshot round-trips and conforms to the schema', () => {
    const input = validSnapshot();
    const { snapshot, schema } = normalizeSnapshot(input);
    expect(Value.Check(Snapshot, snapshot)).toBe(true);
    expect(snapshot.cpu.name.value).toBe('AMD Ryzen 7 4700U with Radeon Graphics');
    expect(schema.compatibility).toBe('same');
  });

  it('ACCEPTANCE: one corrupted field yields a full report with exactly one parse_failed', () => {
    const input = validSnapshot() as unknown as { cpu: { threads: unknown } };
    input.cpu.threads = { value: 'eight', status: 'ok', source: 'wmi' };
    const { snapshot } = normalizeSnapshot(input);

    expect(Value.Check(Snapshot, snapshot)).toBe(true);
    expect(snapshot.cpu.threads).toMatchObject({ status: 'parse_failed', raw: 'eight' });
    expect(snapshot.cpu.name.value).toBe('AMD Ryzen 7 4700U with Radeon Graphics');
    expect(snapshot.memory.modules.value).toHaveLength(1);
    expect(countByStatus(snapshot).parse_failed).toBe(1);
  });

  it('absent elevated fields become needs_admin, not unavailable', () => {
    const { snapshot } = normalizeSnapshot(validSnapshot());
    expect(snapshot.tpm.specVersion).toMatchObject({ value: null, status: 'needs_admin' });
    expect(snapshot.tpm.present).toMatchObject({ status: 'needs_admin' });
  });

  it('an elevated field reported by the helper is kept', () => {
    const input = validSnapshot();
    input.tpm.specVersion = { value: '2.0', status: 'ok', source: 'wmi:Win32_Tpm' };
    expect(normalizeSnapshot(input).snapshot.tpm.specVersion?.value).toBe('2.0');
  });

  it('a newer schemaVersion degrades gracefully: unknown properties ignored', () => {
    const input = { ...validSnapshot(), schemaVersion: SCHEMA_VERSION + 5, futureThing: { a: 1 } };
    const { snapshot, schema, issues } = normalizeSnapshot(input);
    expect(schema).toMatchObject({ received: SCHEMA_VERSION + 5, compatibility: 'newer' });
    expect(snapshot.cpu.name.value).toContain('4700U');
    expect('futureThing' in snapshot).toBe(false);
    expect(issues.some((i) => i.code === 'schema_version')).toBe(true);
  });

  it('an older schemaVersion degrades gracefully: missing sections become unavailable', () => {
    const { sample: _dropped, ...older } = validSnapshot();
    const { snapshot, schema } = normalizeSnapshot({ ...older, schemaVersion: 0 });
    expect(schema.compatibility).toBe('older');
    expect(snapshot.sample.processes).toMatchObject({ value: [], status: 'unavailable' });
  });

  it('output schemaVersion states what the normalized object conforms to; the received one is reported separately', () => {
    const { snapshot, schema } = normalizeSnapshot({ cpu: {} });
    expect(snapshot.schemaVersion).toBe(SCHEMA_VERSION);
    expect(schema).toMatchObject({ received: null, compatibility: 'unknown' });
  });

  it.each([null, undefined, 42, 'text', [], [1, 2], true])('non-object input %j still yields a complete snapshot', (input) => {
    const { snapshot } = normalizeSnapshot(input);
    expect(Value.Check(Snapshot, snapshot)).toBe(true);
    expect(snapshot.cpu.name.status).toBe('unavailable');
  });

  it('never copies prototype-polluting keys', () => {
    const input = JSON.parse('{"__proto__": {"polluted": true}, "cpu": {"__proto__": {"x": 1}}}');
    const { snapshot } = normalizeSnapshot(input);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(snapshot.cpu, '__proto__')).toBe(false);
  });
});

describe('normalizeSnapshot never throws (SPEC 5.3-D)', () => {
  it('random junk inputs', () => {
    const r = rng(1);
    for (let i = 0; i < 500; i++) {
      const input = junk(r);
      const { snapshot } = normalizeSnapshot(input);
      expect(Value.Check(Snapshot, snapshot)).toBe(true);
    }
  });

  it('valid snapshots with one random subtree replaced by junk', () => {
    const r = rng(2);
    const base = validSnapshot();
    for (let i = 0; i < 1000; i++) {
      const { snapshot } = normalizeSnapshot(mutate(base, r));
      expect(Value.Check(Snapshot, snapshot)).toBe(true);
    }
  });
});
