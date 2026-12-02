import type { Evaluated, Prepared, Section } from '../../engine/analyze.ts';
import type { UnlockOutcome } from '../bridge.ts';
import type { T } from '../i18n.ts';

export interface RoundInfo {
  kind: 'standard' | 'unlock';
  /** Set after an Unlock round: why it did or did not add the elevated fields. */
  unlock: UnlockOutcome | null;
  /** From opening the app to the first result on screen, ms (ADR 0014 §D.17). */
  timeToResultMs: number | null;
}

export interface TabProps {
  t: T;
  p: Prepared;
  e: Evaluated;
  round: RoundInfo;
  /** Present when Unlock can run now. */
  onUnlock: (() => void) | null;
  /** The Store edition without the helper (ADR 0019 §2): say what it does
   *  not read, never "press Unlock" nor "not installed". */
  storeEdition: boolean;
  goTo: (tab: TabKey) => void;
}

export const TAB_KEYS = [
  'overview', 'sec', 'age', 'ai', 'apps', 'bg', 'hw', 'storage', 'battery', 'upgrade', 'diagnostics',
] as const;
export type TabKey = (typeof TAB_KEYS)[number];

export const isErr = <V>(v: Section<V>): v is { status: 'error'; section: string } =>
  (v as { status?: unknown }).status === 'error';
