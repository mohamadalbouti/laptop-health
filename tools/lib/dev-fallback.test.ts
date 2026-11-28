import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countMarker, judgeBinary, readMarker } from './dev-fallback.ts';

const MARKER = 'LH-TEST-MARKER-0123456789';
const bin = (...parts: (string | Buffer)[]) =>
  Buffer.concat([Buffer.from([0x4d, 0x5a, 0, 0]), ...parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)), Buffer.alloc(16)]);

describe('readMarker', () => {
  it('reads the marker the Rust module really declares', () => {
    const src = readFileSync('src-tauri/collector-standard/src/elevation/dev_peer.rs', 'utf8');
    expect(readMarker(src)).toMatch(/^LH-DEV-PEER-FALLBACK-[0-9a-f]{8}$/);
  });

  it('refuses a missing or a doubled declaration', () => {
    expect(() => readMarker('pub const OTHER: &str = "x";')).toThrow(/found 0/);
    const one = `pub const MARKER: &str = "${MARKER}";`;
    expect(() => readMarker(`${one}\n${one}`)).toThrow(/found 2/);
  });
});

describe('countMarker', () => {
  it('finds UTF-8 and UTF-16LE occurrences, and only whole ones', () => {
    const b = bin('xx', MARKER, 'yy', Buffer.from(MARKER, 'utf16le'), MARKER.slice(0, -1), Buffer.from(MARKER, 'utf8'));
    expect(countMarker(b, MARKER)).toEqual({ utf8: 2, utf16: 1 });
    expect(countMarker(bin('nothing here'), MARKER)).toEqual({ utf8: 0, utf16: 0 });
  });

  it('works on a view into a larger buffer', () => {
    const big = Buffer.concat([Buffer.from(MARKER), Buffer.from('----'), Buffer.from(MARKER)]);
    const view = new Uint8Array(big.buffer, big.byteOffset + MARKER.length, big.length - MARKER.length);
    expect(countMarker(view, MARKER).utf8).toBe(1);
  });
});

describe('judgeBinary', () => {
  it('release: any occurrence in either encoding fails', () => {
    expect(judgeBinary('lh-elevated.exe', 'release', bin('ok'), MARKER)).toEqual([]);
    expect(judgeBinary('lh-elevated.exe', 'release', bin(MARKER), MARKER)).toHaveLength(1);
    expect(judgeBinary('lh-elevated.exe', 'release', bin(Buffer.from(MARKER, 'utf16le')), MARKER)[0]).toMatch(/1x UTF-16/);
  });

  it('debug: the marker must be there, or the scan proves nothing', () => {
    expect(judgeBinary('lh-elevated.exe', 'debug', bin(MARKER), MARKER)).toEqual([]);
    expect(judgeBinary('lh-elevated.exe', 'debug', bin('stripped'), MARKER)[0]).toMatch(/proves nothing/);
  });
});
