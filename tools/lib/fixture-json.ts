// Fixture serialization that keeps files plain-ASCII-safe: any invisible or
// bidi control character is written as a \uXXXX escape, so fixtures can hold
// hostile strings (SPEC-SECURITY §5) without tripping check:source-chars
// or hiding content from reviewers.

import {
  BIDI_RANGES,
  CONTROL_RANGES,
  INVISIBLE_RANGES,
  LONE_SURROGATE_SOURCE,
  charClass,
} from '../../src/engine/unicode-classes.ts';

const UNSAFE = new RegExp(
  `[${charClass([...BIDI_RANGES, ...CONTROL_RANGES, ...INVISIBLE_RANGES])}]|${LONE_SURROGATE_SOURCE}`,
  'g',
);
const BACKSLASH = String.fromCharCode(92);

export function toFixtureJson(value: unknown): string {
  const json = JSON.stringify(value, null, 2);
  return (
    json.replace(UNSAFE, (c) => `${BACKSLASH}u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`) + '\n'
  );
}
