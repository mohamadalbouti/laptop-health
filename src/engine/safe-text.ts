// Display-safe text for strings that come from the system (SPEC-SECURITY §5).
//
// Every process name, path, command line, task name and WMI string is
// attacker-controlled. The UI renders them as text nodes (JSX escapes),
// so markup is harmless there and is deliberately left visible. What text
// nodes do NOT protect against, and this function does:
//   - bidi controls (RLO etc.) that visually reverse a file extension
//   - control and invisible characters that hide or garble content
//   - lone surrogates
//   - pathological lengths used to break the layout
//
// Pure and total: never throws.

import {
  BIDI_RANGES,
  CONTROL_RANGES,
  ELLIPSIS,
  INVISIBLE_RANGES,
  LONE_SURROGATE_SOURCE,
  REPLACEMENT_CHAR,
  TAB_LF_CR,
  charClass,
} from './unicode-classes.ts';

export const DEFAULT_MAX_LENGTH = 300;

const LONE_SURROGATE = new RegExp(LONE_SURROGATE_SOURCE, 'g');
const WHITESPACE_RUN = new RegExp(`[${charClass(TAB_LF_CR)}]+`, 'g');
const STRIP = new RegExp(`[${charClass([...BIDI_RANGES, ...CONTROL_RANGES, ...INVISIBLE_RANGES])}]`, 'g');

export function safeText(input: unknown, maxLength: number = DEFAULT_MAX_LENGTH): string {
  let s: string;
  if (typeof input === 'string') s = input;
  else if (typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint') s = String(input);
  else return ''; // objects/symbols/null: never call a user-controlled toString()

  try {
    s = s.replace(LONE_SURROGATE, REPLACEMENT_CHAR).replace(WHITESPACE_RUN, ' ').replace(STRIP, '');

    const limit = Number.isFinite(maxLength) && maxLength >= 1 ? Math.floor(maxLength) : DEFAULT_MAX_LENGTH;
    const points = Array.from(s);
    if (points.length > limit) s = points.slice(0, Math.max(0, limit - 1)).join('') + ELLIPSIS;
    return s;
  } catch {
    return '';
  }
}
