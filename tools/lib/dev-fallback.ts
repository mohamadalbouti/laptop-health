// Layer 3 of keeping the development peer check out of releases (ADR 0013
// §4): a scan of the BUILT binaries, not of the source. Pure: bytes in,
// problems out. The CLI (tools/check-dev-fallback.ts) reads the files.
//
// The marker is a unique string inside the development module's refusal
// messages. Present in a debug binary: the scan can see it (the guard is
// guarded). Absent from a release binary, in UTF-8 and UTF-16LE: the
// module was not compiled in.

/** The Rust declaration the marker is read from, so the two never drift. */
const MARKER_DECL = /pub const MARKER: &str = "([A-Za-z0-9-]{16,})";/;

/** The marker of a development-only module (dev_peer.rs, dev_unlock.rs). Throws if it is missing or ambiguous. */
export function readMarker(devPeerSource: string): string {
  const all = [...devPeerSource.matchAll(new RegExp(MARKER_DECL, 'g'))];
  if (all.length !== 1) throw new Error(`expected one MARKER declaration, found ${all.length}`);
  return all[0]![1]!;
}

function count(hay: Uint8Array, needle: Uint8Array): number {
  const buf = Buffer.from(hay.buffer, hay.byteOffset, hay.byteLength);
  let n = 0;
  for (let at = buf.indexOf(needle); at !== -1; at = buf.indexOf(needle, at + 1)) n++;
  return n;
}

export interface MarkerCount {
  utf8: number;
  utf16: number;
}

/** Occurrences of the marker in both encodings a binary could hold it in. */
export function countMarker(binary: Uint8Array, marker: string): MarkerCount {
  return {
    utf8: count(binary, Buffer.from(marker, 'utf8')),
    utf16: count(binary, Buffer.from(marker, 'utf16le')),
  };
}

export type Profile = 'debug' | 'release';

/** Problems for one binary of one profile; empty when it is as it must be. */
export function judgeBinary(name: string, profile: Profile, binary: Uint8Array, marker: string): string[] {
  const c = countMarker(binary, marker);
  const found = c.utf8 + c.utf16;
  if (profile === 'release' && found > 0) {
    return [`${name} (release) contains a development-only module: marker found ${c.utf8}x UTF-8, ${c.utf16}x UTF-16`];
  }
  if (profile === 'debug' && found === 0) {
    return [`${name} (debug) lacks the marker: the scan cannot see the development module, so its absence from release proves nothing`];
  }
  return [];
}
