// RTL-first (ADR 0001, ADR 0014 §A.2): the layout uses logical properties
// only, so Arabic mirrors everything, not just the text.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const PHYSICAL = /\b(?:left|right)\b|\b(?:margin|padding|border)-(?:top|bottom)\b|(?<![\w-])(?:min-|max-)?(?:width|height)\s*:|(?<![\w-])(?:top|bottom)\s*:/;

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name), ext) : ext.test(e.name) ? [join(dir, e.name)] : [],
  );
}

describe('logical CSS only', () => {
  it.each(files('src/ui', /\.(css|tsx)$/))('%s uses no physical direction', (path) => {
    const bad = readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
      .split(/\r?\n/)
      .map((line, i) => [i + 1, line.replace(/\/\*.*?\*\//g, '').replace(/^\s*\/\/.*$/, '')] as const)
      .filter(([, line]) => PHYSICAL.test(line))
      .map(([n, line]) => `${n}: ${line.trim()}`);
    expect(bad).toEqual([]);
  });
});
