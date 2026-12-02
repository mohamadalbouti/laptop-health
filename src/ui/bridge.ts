// The UI's only door to Rust (ADR 0014 §B): seven fixed commands and one
// event. Every reply is checked here before the UI uses it; Rust checks
// every argument again (src-tauri/src/data.rs).

import type { HistoryRecord } from '../engine/history.ts';
import { AI_KEYS, PROFILE_KEYS } from '../engine/verdict.ts';
import { DEFAULT_AI_USAGE, DEFAULT_PROFILE } from '../engine/analyze.ts';
import { LANGS, type Lang } from './i18n.ts';
import { parseProgress, PROGRESS_EVENT, type ProgressEvent } from './progress.ts';
import { THEMES, type Theme } from './theme.ts';

export interface AppInfo {
  elevated: boolean;
  /** Runs from the Store package (ADR 0020). */
  packaged: boolean;
  unlockAvailable: boolean;
  /** A debug build: Unlock returns a synthetic snapshot. */
  devUnlock: boolean;
  startedMs: number;
}

export interface Prefs {
  lang: Lang;
  theme: Theme;
  profile: string;
  aiUsage: string;
}

/** First run, and the state after "Delete all data" (ADR 0014 §C.4). */
export const DEFAULT_PREFS: Prefs = { lang: 'en', theme: 'auto', profile: DEFAULT_PROFILE, aiUsage: DEFAULT_AI_USAGE };

export const UNLOCK_OUTCOMES = [
  'ok', 'declined', 'location', 'different_user', 'rejected', 'helper_failed', 'timeout', 'unavailable', 'dev_fixture',
] as const;
export type UnlockOutcome = (typeof UNLOCK_OUTCOMES)[number];

export interface Unlocked {
  snapshot: unknown;
  unlock: UnlockOutcome;
}

export const CMD_ERRORS = ['busy', 'data_dir', 'io', 'invalid', 'failed', 'elevated'] as const;
export type CmdError = (typeof CMD_ERRORS)[number];

export interface Bridge {
  appInfo(): Promise<AppInfo>;
  collectStandard(): Promise<unknown>;
  unlock(): Promise<Unlocked>;
  readPrefs(): Promise<Prefs | null>;
  writePrefs(p: Prefs): Promise<void>;
  appendHistory(r: HistoryRecord): Promise<boolean>;
  deleteAllData(): Promise<void>;
  onProgress(cb: (e: ProgressEvent) => void): Promise<() => void>;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v);

export function parseAppInfo(v: unknown): AppInfo {
  const o = isObj(v) ? v : {};
  return {
    elevated: o.elevated === true,
    packaged: o.packaged === true,
    unlockAvailable: o.unlockAvailable === true,
    devUnlock: o.devUnlock === true,
    startedMs: typeof o.startedMs === 'number' && Number.isFinite(o.startedMs) ? o.startedMs : 0,
  };
}

/** Saved prefs, or null when anything in them is not an allowed value. */
export function parsePrefs(v: unknown): Prefs | null {
  if (!isObj(v)) return null;
  if (!oneOf(LANGS, v.lang) || !oneOf(THEMES, v.theme)) return null;
  if (!oneOf(PROFILE_KEYS, v.profile) || !oneOf(AI_KEYS, v.aiUsage)) return null;
  return { lang: v.lang, theme: v.theme, profile: v.profile, aiUsage: v.aiUsage };
}

export function parseUnlocked(v: unknown): Unlocked | null {
  if (!isObj(v) || !oneOf(UNLOCK_OUTCOMES, v.unlock) || !('snapshot' in v)) return null;
  return { snapshot: v.snapshot, unlock: v.unlock };
}

/** A command's rejection as one of the fixed codes. */
export const cmdError = (e: unknown): CmdError => (oneOf(CMD_ERRORS, e) ? e : 'failed');

/** The real bridge, over Tauri's IPC. Loaded lazily so tests never touch it. */
export async function tauriBridge(): Promise<Bridge> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  return {
    appInfo: async () => parseAppInfo(await invoke('app_info')),
    collectStandard: () => invoke('collect_standard'),
    unlock: async () => {
      const r = parseUnlocked(await invoke('unlock_elevated_fields'));
      if (!r) throw 'failed';
      return r;
    },
    readPrefs: async () => parsePrefs(await invoke('read_prefs')),
    writePrefs: async (prefs) => {
      await invoke('write_prefs', { prefs });
    },
    appendHistory: async (record) => (await invoke('append_history', { record })) === true,
    deleteAllData: async () => {
      await invoke('delete_all_data');
    },
    onProgress: async (cb) =>
      listen(PROGRESS_EVENT, (e) => {
        const p = parseProgress(e.payload);
        if (p) cb(p);
      }),
  };
}
