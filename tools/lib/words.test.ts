import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bannedWords } from './words.ts';

type Tree = { [k: string]: string | Tree };
function* flat(t: Tree, prefix = ''): Generator<[string, string]> {
  for (const [k, v] of Object.entries(t)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') yield [key, v];
    else yield* flat(v, key);
  }
}

describe('banned wording (ADR 0014 §A.12)', () => {
  it('fires on each banned word', () => {
    expect(bannedWords('ar', [['a', 'تم الكشف عن تهديد'], ['b', 'الجهاز مصاب'], ['c', 'خطر']])).toHaveLength(4);
    expect(bannedWords('en', [['a', 'Threat detected'], ['b', 'infected file'], ['c', 'dangerous']])).toHaveLength(4);
  });

  it('leaves neutral wording alone', () => {
    expect(bannedWords('ar', [['a', 'مؤشرات تستحق المراجعة'], ['b', 'خطأ']])).toEqual([]);
    expect(bannedWords('en', [['a', 'Indicators worth review'], ['b', 'undetectable']])).toEqual([]);
  });

  it('the locales say none of them', () => {
    for (const lang of ['en', 'ar'] as const) {
      const tree = JSON.parse(readFileSync(`src/locales/${lang}.json`, 'utf8')) as Tree;
      expect(bannedWords(lang, flat(tree))).toEqual([]);
    }
  });
});
