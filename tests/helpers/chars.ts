// Named special characters for tests, built from code points so test
// sources stay plain ASCII (see src/engine/unicode-classes.ts).

const c = (n: number) => String.fromCodePoint(n);

export const CH = {
  NUL: c(0x00),
  BEL: c(0x07),
  ESC: c(0x1b),
  DEL: c(0x7f),
  NEL: c(0x85),
  C1_LAST: c(0x9f),
  LRE: c(0x202a),
  RLE: c(0x202b),
  PDF: c(0x202c),
  LRO: c(0x202d),
  RLO: c(0x202e),
  LRI: c(0x2066),
  RLI: c(0x2067),
  FSI: c(0x2068),
  PDI: c(0x2069),
  LRM: c(0x200e),
  RLM: c(0x200f),
  ALM: c(0x061c),
  ZWSP: c(0x200b),
  ZWNJ: c(0x200c),
  ZWJ: c(0x200d),
  WJ: c(0x2060),
  BOM: c(0xfeff),
  ELLIPSIS: c(0x2026),
  REPLACEMENT: c(0xfffd),
  LONE_HIGH_SURROGATE: String.fromCharCode(0xd800),
  EMOJI: c(0x1f600),
} as const;
