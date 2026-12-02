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
      return typeof v === 'number' ? num(v) : safeText(v);
    });
  }) as T;
  t.lang = lang;
  t.num = num;
  t.has = (key) => table.has(key);
  return t;
}

/** An engine message in the current language. */
export const msgText = (t: T, m: Msg): string => t(m.key, m.params);

/** Engine notes that name Unlock, and what the Store edition says instead
 *  (ADR 0019 §2): it has no Unlock, and must not promise one. */
export const STORE_SWAPS: Readonly<Record<string, string>> = {
  'risk.note.unlock_adds_paths': 'ui.store.sec_paths',
  'diag.note.needs_admin': 'ui.store.overview_needs_admin',
};

/** `t` for the Store edition: the same, with STORE_SWAPS applied. */
export function storeTranslator(t: T): T {
  const swapped = (key: string, params?: Params): string => t(Object.hasOwn(STORE_SWAPS, key) ? STORE_SWAPS[key]! : key, params);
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
