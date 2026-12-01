// npm run check:words — no user-visible string says "threat", "detected"
// and the like (tools/lib/words.ts).

import { readFileSync } from 'node:fs';
import { bannedWords } from './lib/words.ts';
import { fail } from './lib/walk.ts';

type Tree = { [k: string]: string | Tree };
function* flat(t: Tree, prefix = ''): Generator<[string, string]> {
  for (const [k, v] of Object.entries(t)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') yield [key, v];
    else yield* flat(v, key);
  }
}

const problems: string[] = [];
for (const lang of ['en', 'ar'] as const) {
  problems.push(...bannedWords(lang, flat(JSON.parse(readFileSync(`src/locales/${lang}.json`, 'utf8')) as Tree)));
}
fail(problems, 'no banned wording in the locales');
