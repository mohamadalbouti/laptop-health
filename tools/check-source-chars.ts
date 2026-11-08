// npm run check:source-chars — no invisible or bidi control characters in
// source files ("Trojan Source", CVE-2021-42574). Such characters make code
// read differently from how it runs. Build them from code points instead
// (see src/engine/unicode-classes.ts and tests/helpers/chars.ts).

import { readFileSync } from 'node:fs';
import {
  BIDI_RANGES,
  CONTROL_RANGES,
  INVISIBLE_RANGES,
  LONE_SURROGATE_SOURCE,
  charClass,
} from '../src/engine/unicode-classes.ts';
import { fail, rel, walk } from './lib/walk.ts';

// out/ is gitignored local output: real scans, whose strings come from the
// machine (a vendor version resource there carries a U+200B). Never committed.
const SKIP = new Set(['node_modules', '.git', 'target', 'dist', 'reference', 'out']);
const EXT = /\.(ts|tsx|js|mjs|cjs|json|rs|toml|ya?ml|css|html|md)$/;
const BAD = new RegExp(
  `[${charClass([...BIDI_RANGES, ...CONTROL_RANGES, ...INVISIBLE_RANGES])}]|${LONE_SURROGATE_SOURCE}`,
);
const CR = String.fromCharCode(13);

const problems: string[] = [];
for (const file of walk('.', SKIP)) {
  if (!EXT.test(file)) continue;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((rawLine, i) => {
      const line = rawLine.endsWith(CR) ? rawLine.slice(0, -1) : rawLine;
      const m = BAD.exec(line);
      if (m) {
        const cp = (m[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
        problems.push(`${rel(file)}:${i + 1}: U+${cp} — build it from a code point instead of a literal`);
      }
    });
}

fail(problems, 'no invisible/bidi control characters in source');
