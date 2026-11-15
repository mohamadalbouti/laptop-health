// Character classes for invisible / control / bidi characters, built from
// numeric code points so this source file stays plain ASCII. Writing these
// characters literally (or as escapes that a tool may expand) would itself
// be a "Trojan Source" hazard (CVE-2021-42574).

type Range = readonly [number, number];

const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
const esc = (n: number) => String.fromCharCode(92) + 'u' + hex(n); // backslash + u + XXXX

/** Build a RegExp character class body from code point ranges. */
export function charClass(ranges: readonly Range[]): string {
  return ranges.map(([a, b]) => (a === b ? esc(a) : `${esc(a)}-${esc(b)}`)).join('');
}

/**
 * Bidi embeddings, overrides and isolates (LRE..RLO, LRI..PDI). These
 * reorder the strong characters around them, so they can show
 * "invoice<RLO>fdp.exe" as "invoiceexe.pdf". The risk indicator looks for
 * exactly these (ADR 0012 §3).
 */
export const BIDI_OVERRIDE_RANGES: readonly Range[] = [
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

/**
 * Direction marks (LRM, RLM, ALM). They never reorder strong characters,
 * so they cannot hide an extension, and they occur in legitimate Arabic
 * file names. Stripped for display and matching; not an indicator.
 */
export const BIDI_MARK_RANGES: readonly Range[] = [
  [0x200e, 0x200f],
  [0x061c, 0x061c],
];

/** Every bidi control: what display and source code must not contain. */
export const BIDI_RANGES: readonly Range[] = [...BIDI_OVERRIDE_RANGES, ...BIDI_MARK_RANGES];

/** C0 controls except TAB/LF/CR, DEL, and C1 controls. */
export const CONTROL_RANGES: readonly Range[] = [
  [0x0000, 0x0008],
  [0x000b, 0x000c],
  [0x000e, 0x001f],
  [0x007f, 0x009f],
];

/**
 * Invisible format characters: ZWSP, word joiner and invisible operators,
 * BOM, interlinear annotation marks, Mongolian vowel separator.
 * ZWNJ/ZWJ (200C/200D) are intentionally NOT here: scripts use them.
 */
export const INVISIBLE_RANGES: readonly Range[] = [
  [0x200b, 0x200b],
  [0x2060, 0x2064],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0x180e, 0x180e],
];

export const TAB_LF_CR: readonly Range[] = [
  [0x0009, 0x000a],
  [0x000d, 0x000d],
];

const HIGH = charClass([[0xd800, 0xdbff]]);
const LOW = charClass([[0xdc00, 0xdfff]]);
/** A surrogate half that is not part of a valid pair. */
export const LONE_SURROGATE_SOURCE = `[${HIGH}](?![${LOW}])|(?<![${HIGH}])[${LOW}]`;

export const REPLACEMENT_CHAR = String.fromCharCode(0xfffd);
export const ELLIPSIS = String.fromCharCode(0x2026);
