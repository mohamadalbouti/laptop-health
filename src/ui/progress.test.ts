import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STAGES, applyProgress, finishedCount, parseProgress } from './progress.ts';

describe('progress channel (ADR 0015)', () => {
  it('lists exactly the collector stages, in order', () => {
    const rs = readFileSync('src-tauri/collector-standard/src/collect.rs', 'utf8');
    const block = rs.slice(rs.indexOf('pub const STAGES'), rs.indexOf('];', rs.indexOf('pub const STAGES')));
    const names = [...block.matchAll(/"([a-z_.]+)"/g)].map((m) => m[1]);
    expect(names).toEqual([...STAGES]);
  });

  it('accepts a listed stage and state only', () => {
    expect(parseProgress({ stage: 'wmi.os', state: 'partial' })).toEqual({ stage: 'wmi.os', state: 'partial' });
    for (const bad of [
      null, 'wmi.os', [], {},
      { stage: 'wmi.os' },
      { stage: 'wmi.os', state: 'done' },
      { stage: '<script>', state: 'ok' },
      { stage: 'wmi.os', state: 'ok', detail: String.raw`C:\Users\x` },
      { stage: '__proto__', state: 'ok' },
    ]) {
      expect(parseProgress(bad)).toBeNull();
    }
  });

  it('counts finished stages', () => {
    let m = applyProgress({}, { stage: 'wmi.os', state: 'started' });
    expect(finishedCount(m)).toBe(0);
    m = applyProgress(m, { stage: 'wmi.os', state: 'timeout' });
    m = applyProgress(m, { stage: 'sample', state: 'started' });
    expect(finishedCount(m)).toBe(1);
  });
});
