import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveTheme } from './theme.ts';

// WCAG 2.x relative luminance and contrast ratio.
function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

const css = readFileSync('src/ui/styles/tokens.css', 'utf8');
function tokens(theme: 'light' | 'dark'): Record<string, string> {
  const head = `:root[data-theme="${theme}"]`;
  const start = css.indexOf('{', css.indexOf(head));
  const block = css.indexOf(head) < 0 ? '' : css.slice(start + 1, css.indexOf('}', start));
  return Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]));
}

// Every pair the stylesheet draws text with. 4.5:1 is WCAG AA for body text.
const PAIRS: Array<[string, string]> = [
  ['txt', 'bg'], ['txt', 'panel'], ['txt', 'panel2'],
  ['mut', 'bg'], ['mut', 'panel'], ['mut', 'panel2'],
  ['acc', 'panel'], ['acc', 'bg'], ['on-acc', 'acc'],
  ['ok', 'panel'], ['warn', 'panel'], ['high', 'panel'], ['bad', 'panel'],
  ['ok', 'ok-bg'], ['warn', 'warn-bg'], ['high', 'high-bg'], ['bad', 'bad-bg'], ['acc', 'acc-bg'],
  ['txt', 'ok-bg'], ['txt', 'warn-bg'], ['txt', 'high-bg'], ['txt', 'bad-bg'], ['txt', 'acc-bg'],
];

describe('colour contrast, both themes (SPEC-WINDOWS-V1 §3)', () => {
  for (const theme of ['light', 'dark'] as const) {
    const t = tokens(theme);
    it.each(PAIRS)(`${theme}: --%s on --%s is at least 4.5:1`, (fg, bg) => {
      expect(t[fg], fg).toBeDefined();
      expect(t[bg], bg).toBeDefined();
      expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('both themes define the same tokens', () => {
    expect(Object.keys(tokens('light')).sort()).toEqual(Object.keys(tokens('dark')).sort());
  });
});

describe('resolveTheme', () => {
  it('Auto follows the system, the others are fixed', () => {
    expect(resolveTheme('auto', true)).toBe('dark');
    expect(resolveTheme('auto', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});
