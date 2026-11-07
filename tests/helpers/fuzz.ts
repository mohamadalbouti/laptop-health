// Tiny seeded fuzzer for "never throws" tests. Deterministic (fixed seeds)
// so a failure is reproducible; no third-party dependency (ADR 0008).

import { CH } from './chars.ts';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NASTY_STRINGS = [
  '',
  ' ',
  CH.NUL,
  '<script>alert(1)</script>',
  `evil${CH.RLO}txt.exe`,
  CH.LONE_HIGH_SURROGATE,
  '__proto__',
  'constructor',
  'null',
  'NaN',
  '9'.repeat(400),
  'Intel(R) Core(TM) i7-1360P',
  'AMD Ryzen 7 4700U with Radeon Graphics',
  'محتوى عشوائي',
];

/** Random JSON-ish junk, including hostile shapes. */
export function junk(r: () => number, depth = 0): unknown {
  const pick = Math.floor(r() * (depth > 3 ? 7 : 10));
  switch (pick) {
    case 0:
      return null;
    case 1:
      return undefined;
    case 2:
      return r() < 0.5;
    case 3:
      return [0, -1, 1.5, 1e308, -0, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53][Math.floor(r() * 8)];
    case 4:
      return NASTY_STRINGS[Math.floor(r() * NASTY_STRINGS.length)];
    case 5:
      return Math.floor(r() * 1000);
    case 6:
      return 'x'.repeat(Math.floor(r() * 50));
    case 7:
      return Array.from({ length: Math.floor(r() * 4) }, () => junk(r, depth + 1));
    default: {
      const o: Record<string, unknown> = {};
      const keys = ['value', 'status', 'source', 'raw', 'name', 'cpu', 'items', '__proto__', 'schemaVersion', 'ok'];
      for (let i = 0; i < Math.floor(r() * 5); i++) {
        o[keys[Math.floor(r() * keys.length)] as string] = junk(r, depth + 1);
      }
      return o;
    }
  }
}

/** Replace a random path inside a valid object with junk. */
export function mutate(base: unknown, r: () => number): unknown {
  const clone = JSON.parse(JSON.stringify(base)) as unknown;
  let node: unknown = clone;
  for (let depth = 0; depth < 6; depth++) {
    if (node === null || typeof node !== 'object') break;
    const keys = Object.keys(node as object);
    if (keys.length === 0) break;
    const k = keys[Math.floor(r() * keys.length)] as string;
    if (r() < 0.35 || depth === 5) {
      (node as Record<string, unknown>)[k] = junk(r);
      break;
    }
    node = (node as Record<string, unknown>)[k];
  }
  return clone;
}
