// The translation layer (ADR 0014 §A.5): src/locales/*.json and Intl, no
// library. Engine results are message keys (ADR 0010); every string the
// user sees goes through t().
//
// Numbers are Latin digits in both languages (SPEC-WINDOWS-V1 §2):
// Arabic uses the "latn" numbering system explicitly.

import ar from '../locales/ar.json';
import en from '../locales/en.json';
import { safeText } from '../engine/safe-text.ts';
import type { Msg } from '../engine/fields.ts';

export type Lang = 'en' | 'ar';
export const LANGS: readonly Lang[] = ['en', 'ar'];

type Tree = { [k: string]: string | Tree };

function flatten(tree: Tree, prefix = '', out = new Map<string, string>()): Map<string, string> {
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out.set(key, v);
    else flatten(v, key, out);
  }
  return out;
}

const TABLES: Record<Lang, Map<string, string>> = {
  en: flatten(en as Tree),
  ar: flatten(ar as Tree),
};

export const LOCALE: Record<Lang, string> = { en: 'en-US', ar: 'ar-u-nu-latn' };

/** Parameters that name a thing instead of counting it: written without a
 *  thousands separator (2020, never 2,020). */
export const PLAIN_NUMBERS: ReadonlySet<string> = new Set(['year', 'pid', 'port', 'build', 'w', 'h']);

export type Params = Record<string, string | number>;
export type T = ((key: string, params?: Params) => string) & {
  lang: Lang;
  num: (n: number, digits?: number) => string;
  has: (key: string) => boolean;
};

/** Keys looked up but missing, for the tests (never shown to the user). */
export const missingKeys = new Set<string>();

export function translator(lang: Lang): T {
  const table = TABLES[lang];
  const formats = new Map<number, Intl.NumberFormat>();
  const num = (n: number, digits = 1): string => {
    let f = formats.get(digits);
    if (!f) {
      f = new Intl.NumberFormat(LOCALE[lang], { maximumFractionDigits: digits, useGrouping: true });
      formats.set(digits, f);
    }
    return Number.isFinite(n) ? f.format(n) : '-';
  };
  const t = ((key: string, params?: Params): string => {
    const text = table.get(key);
    if (text === undefined) {
      missingKeys.add(key);
      return key;
    }
    if (!params) return text;
    // Placeholders are {name}. A value is text from the engine, which can
    // carry a system string (a process name): it is made display-safe.
    return text.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name: string) => {
      const v = params[name];
      if (v === undefined) return whole;
      if (typeof v !== 'number') return safeText(v);
      return PLAIN_NUMBERS.has(name) && Number.isFinite(v) ? String(v) : num(v);
    });
  }) as T;
  t.lang = lang;
  t.num = num;
  t.has = (key) => table.has(key);
  return t;
}

/** An engine message in the current language. */
export const msgText = (t: T, m: Msg): string => t(m.key, m.params);

/** Engine notes that name Unlock, and what is said when no Unlock button is
 *  on screen: the Store edition (ADR 0019 §2), a copy without the helper,
 *  and after an Unlock round (ADR 0024 §2). */
export const NO_UNLOCK_SWAPS: Readonly<Record<string, string>> = {
  'risk.note.unlock_adds_paths': 'ui.no_unlock.sec_paths',
  'diag.note.needs_admin': 'ui.no_unlock.needs_admin',
};

/** `t` for when Unlock cannot be pressed: the same, with the swaps applied. */
export function withoutUnlock(t: T): T {
  const swapped = (key: string, params?: Params): string => t(Object.hasOwn(NO_UNLOCK_SWAPS, key) ? NO_UNLOCK_SWAPS[key]! : key, params);
  return Object.assign(swapped, { lang: t.lang, num: t.num, has: t.has });
}

/** Every key of a language, for tests. */
export const keysOf = (lang: Lang): string[] => [...TABLES[lang].keys()];

export const dirOf = (lang: Lang): 'ltr' | 'rtl' => (lang === 'ar' ? 'rtl' : 'ltr');

/** Sets lang and dir on <html>, so the whole layout mirrors. */
export function applyLang(lang: Lang, doc: Document = document): void {
  doc.documentElement.lang = lang;
  doc.documentElement.dir = dirOf(lang);
}
