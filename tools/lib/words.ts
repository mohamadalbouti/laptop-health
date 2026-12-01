// Words the product never says (CLAUDE.md "no claim of protection", ADR
// 0014 §A.12). This is a triage tool: "indicators worth review", never a
// detection or a threat. Checked on every user-visible string.

export const BANNED: ReadonlyArray<{ lang: 'en' | 'ar'; re: RegExp; word: string }> = [
  { lang: 'ar', re: /خطر/u, word: 'خطر' },
  { lang: 'ar', re: /تهديد/u, word: 'تهديد' },
  { lang: 'ar', re: /مصاب/u, word: 'مصاب' },
  { lang: 'ar', re: /تم\s+الكشف/u, word: 'تم الكشف' },
  { lang: 'en', re: /\bthreats?\b/i, word: 'threat' },
  { lang: 'en', re: /\binfect(?:ed|ion)\b/i, word: 'infected' },
  { lang: 'en', re: /\bdanger(?:ous)?\b/i, word: 'danger' },
  { lang: 'en', re: /\bdetected\b/i, word: 'detected' },
];

/** Problems in one flattened locale: "key: word". */
export function bannedWords(lang: 'en' | 'ar', entries: Iterable<[string, string]>): string[] {
  const out: string[] = [];
  for (const [key, text] of entries) {
    for (const b of BANNED) if (b.lang === lang && b.re.test(text)) out.push(`${lang}.json ${key}: "${b.word}"`);
  }
  return out;
}
