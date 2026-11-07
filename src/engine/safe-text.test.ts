import { describe, expect, it } from 'vitest';
import { CH } from '../../tests/helpers/chars.ts';
import { junk, rng } from '../../tests/helpers/fuzz.ts';
import { DEFAULT_MAX_LENGTH, safeText } from './safe-text.ts';

describe('safeText (SPEC-SECURITY §5)', () => {
  it('leaves ordinary text alone, including Arabic', () => {
    expect(safeText('Intel(R) Core(TM) i7-1360P')).toBe('Intel(R) Core(TM) i7-1360P');
    expect(safeText('صحة البطارية')).toBe('صحة البطارية');
  });

  it("does not touch HTML: escaping is the renderer's job, the text must survive verbatim", () => {
    // Rendered as a text node, so markup must arrive intact and visible —
    // not stripped (hides evidence), not entity-encoded (double-encodes).
    expect(safeText('<script>alert(1)</script>')).toBe('<script>alert(1)</script>');
  });

  it('removes the right-to-left override used to disguise file extensions', () => {
    // "evil<RLO>txt.exe" displays as "evilexe.txt".
    expect(safeText(`evil${CH.RLO}txt.exe`)).toBe('eviltxt.exe');
  });

  it.each([
    ['LRE', CH.LRE], ['RLE', CH.RLE], ['PDF', CH.PDF], ['LRO', CH.LRO], ['RLO', CH.RLO],
    ['LRI', CH.LRI], ['RLI', CH.RLI], ['FSI', CH.FSI], ['PDI', CH.PDI],
    ['LRM', CH.LRM], ['RLM', CH.RLM], ['ALM', CH.ALM],
  ])('removes bidi control %s', (_name, ch) => {
    expect(safeText(`a${ch}b`)).toBe('ab');
  });

  it('removes C0/C1 control characters and invisible format characters', () => {
    expect(safeText(`a${CH.NUL}b${CH.BEL}c${CH.ESC}d${CH.DEL}e${CH.NEL}f${CH.C1_LAST}g`)).toBe('abcdefg');
    expect(safeText(`a${CH.ZWSP}b${CH.BOM}c${CH.WJ}d`)).toBe('abcd');
  });

  it('keeps ZWJ/ZWNJ, which legitimate scripts use for shaping', () => {
    expect(safeText(`a${CH.ZWNJ}b${CH.ZWJ}c`)).toBe(`a${CH.ZWNJ}b${CH.ZWJ}c`);
  });

  it('turns line breaks and tabs into single spaces', () => {
    expect(safeText('line1\r\nline2\tend')).toBe('line1 line2 end');
  });

  it('replaces lone surrogates instead of passing broken UTF-16 on', () => {
    expect(safeText(`a${CH.LONE_HIGH_SURROGATE}b`)).toBe(`a${CH.REPLACEMENT}b`);
    expect(safeText(CH.EMOJI)).toBe(CH.EMOJI);
  });

  it('truncates by code points with an ellipsis', () => {
    const out = safeText('x'.repeat(10_000));
    expect([...out]).toHaveLength(DEFAULT_MAX_LENGTH);
    expect(out.endsWith(CH.ELLIPSIS)).toBe(true);
    expect(safeText(CH.EMOJI.repeat(10), 4)).toBe(CH.EMOJI.repeat(3) + CH.ELLIPSIS);
  });

  it('converts non-strings without throwing', () => {
    expect(safeText(null)).toBe('');
    expect(safeText(undefined)).toBe('');
    expect(safeText(42)).toBe('42');
    expect(safeText(true)).toBe('true');
    expect(safeText({ toString: () => '<b>' })).toBe('');
    expect(safeText(Symbol('s'))).toBe('');
  });

  it('never throws on junk', () => {
    const r = rng(3);
    for (let i = 0; i < 2000; i++) {
      const out = safeText(junk(r), 1 + Math.floor(r() * 50));
      expect(typeof out).toBe('string');
    }
  });
});
