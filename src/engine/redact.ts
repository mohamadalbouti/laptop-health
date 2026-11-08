// Redaction for everything that leaves the app: the copied diagnostics
// report and exports (SPEC-SECURITY §8, ADR 0010). Redacted is the default;
// the full version needs mode 'full' and comes with a warning list.
//
// Removed: the user name in any path, the machine part of account SIDs
// (per-user task names carry them), IPv4 and IPv6 addresses, any `user`
// key (schema v1 startup entries carried DEVICE\name; v2 dropped the
// field, ADR 0011), and the value of any key
// that looks like a device name or a serial number. The schema collects
// none of the last two; this is defense in depth.
// Pure, never throws.

import { msg, type Msg } from './fields.ts';
import { replaceIps } from './ip-address.ts';

export const USER_PLACEHOLDER = 'USER';
export const REDACTED = 'REDACTED';
export const REDACTED_IP = 'REDACTED_IP';

/**
 * C:\Users\<name> — the first directory under Users. Names may contain
 * spaces, so the match runs to the next separator, quote or line end;
 * over-redacting trailing text is the safe failure. Shared with
 * tools/lib/sanitize.ts.
 */
export const USER_DIR_SOURCE = String.raw`([A-Za-z]:[\\/]Users[\\/])([^\\/"\r\n]+)`;
const USER_DIR = new RegExp(USER_DIR_SOURCE, 'gi');
const SHARED_PROFILES = /^(Public|Default|Default User|All Users)$/i;

/**
 * The machine or domain part of an account SID: S-1-5-21-<a>-<b>-<c>.
 * Windows names per-user scheduled tasks after it. The RID that follows
 * (-1001, -500) and well-known SIDs (S-1-5-18) are not identifying and
 * are kept. Shared with tools/lib/sanitize.ts and leak-patterns.ts.
 */
export const ACCOUNT_SID_SOURCE = String.raw`\bS-1-5-21-\d+-\d+-\d+`;
export const SID_PLACEHOLDER = 'S-1-5-21-REDACTED';
const ACCOUNT_SID = new RegExp(ACCOUNT_SID_SOURCE, 'gi');

const DEVICE_KEYS = /^(computer|computerName|hostname|hostName|deviceName|machineName|user|userName|owner)$/i;
const SERIAL_KEYS = /serial/i;

/** IPv4 and IPv6 are recognised by parsing, not by a loose pattern: see ip-address.ts. */

export function redactText(s: string): string {
  try {
    const noUser = s.replace(USER_DIR, (_m, prefix: string, name: string) =>
      SHARED_PROFILES.test(name) ? `${prefix}${name}` : `${prefix}${USER_PLACEHOLDER}`,
    );
    return replaceIps(noUser.replace(ACCOUNT_SID, SID_PLACEHOLDER), () => REDACTED_IP);
  } catch {
    return REDACTED;
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Deep copy with every string redacted and identifying keys blanked. */
export function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 64) return null;
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = DEVICE_KEYS.test(k) || SERIAL_KEYS.test(k) ? blank(v) : redactDeep(v, depth + 1);
    }
    return out;
  }
  return typeof value === 'number' || typeof value === 'boolean' || value === null ? value : null;
}

/** Keep the Field wrapper shape (value/status/source) but blank the value. */
function blank(v: unknown): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (typeof v === 'object' && !Array.isArray(v) && 'value' in v && 'status' in v) {
    const f = v as Record<string, unknown>;
    return { ...redactDeep(f) as object, value: f.value === null ? null : REDACTED };
  }
  return REDACTED;
}

export type ExportMode = 'redacted' | 'full';

export interface ExportResult {
  mode: ExportMode;
  data: unknown;
  /** Shown before a full export: what it contains. Empty when redacted. */
  warnings: Msg[];
}

export function exportSnapshot(snapshot: unknown, mode: ExportMode = 'redacted'): ExportResult {
  if (mode === 'full') {
    return {
      mode,
      data: snapshot,
      warnings: [
        msg('diag.export.full_warning.user_paths'),
        msg('diag.export.full_warning.ip_addresses'),
        msg('diag.export.full_warning.software_inventory'),
      ],
    };
  }
  return { mode: 'redacted', data: redactDeep(snapshot), warnings: [] };
}
