// Turns a v3 laptop-report.html into a sanitized snapshot (ADR 0006).
// Pure: takes the HTML text, returns data. The CLI wrapper is
// tools/sanitize-fixture.ts.
//
// Defense in depth: v3ToSnapshot already drops every software-inventory
// section; afterwards every string is scrubbed for user paths and IPs, and
// the result is re-scanned with the exact patterns check:fixtures uses.
// Any remaining leak throws: a fixture is never written with one.

import type { Snapshot } from '../../schema/src/snapshot.ts';
import { IPV4_SOURCE, USER_DIR_SOURCE } from '../../src/engine/redact.ts';
import { DEVICE_PLACEHOLDER, USER_PLACEHOLDER, findKeyLeaks, findTextLeaks } from './leak-patterns.ts';
import { toFixtureJson } from './fixture-json.ts';
import { v3ToSnapshot, type V3Overrides } from './v3-to-snapshot.ts';

const PAYLOAD = /<script\b[^>]*\bid\s*=\s*["']payload["'][^>]*>([\s\S]*?)<\/script\s*>/i;

export class SanitizeError extends Error {}

/** Extract and parse the JSON in <script id="payload">. */
export function extractV3Payload(html: string): Record<string, unknown> {
  const m = PAYLOAD.exec(html);
  if (!m) throw new SanitizeError('no <script id="payload"> found: not a v3 laptop-report.html');
  let parsed: unknown;
  try {
    parsed = JSON.parse((m[1] ?? '').trim());
  } catch (e) {
    throw new SanitizeError(`payload is not valid JSON: ${(e as Error).message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SanitizeError('payload is not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

// Same patterns as the product's export redaction (ADR 0010).
const USER_DIR = new RegExp(USER_DIR_SOURCE, 'gi');
const IPV4 = new RegExp(IPV4_SOURCE, 'g');

/** Scrub one string: personal user directory and IPv4 addresses. */
export function scrubString(s: string, identities: readonly string[] = []): string {
  let out = s.replace(USER_DIR, (_m, prefix: string, name: string) =>
    /^(Public|Default|All Users)$/i.test(name) ? `${prefix}${name}` : `${prefix}${USER_PLACEHOLDER}`,
  );
  // Not an address at all, so the leak guard has nothing to allow.
  out = out.replace(IPV4, 'REDACTED_IP');
  for (const id of identities) {
    if (id.length >= 3) out = out.split(id).join(DEVICE_PLACEHOLDER);
  }
  return out;
}

/** Deep-scrub every string in a JSON value. */
export function scrubDeep<T>(value: T, identities: readonly string[] = []): T {
  if (typeof value === 'string') return scrubString(value, identities) as T;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, identities)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, identities);
    return out as T;
  }
  return value;
}

export interface SanitizeResult {
  snapshot: Snapshot;
  json: string;
}

export function sanitizeV3Report(html: string, overrides: V3Overrides = {}, collectedAt?: string): SanitizeResult {
  const payload = extractV3Payload(html);
  const meta = (payload.meta ?? {}) as Record<string, unknown>;
  // The computer name is never copied, but strip it anywhere it might hide.
  const identities = [meta.computer].filter((x): x is string => typeof x === 'string');

  const snapshot = scrubDeep(v3ToSnapshot(payload, overrides, collectedAt), identities);
  const json = toFixtureJson(snapshot);

  const leaks = [...findTextLeaks(json), ...findKeyLeaks(snapshot)];
  if (leaks.length > 0) {
    throw new SanitizeError(`refusing to write: ${leaks.map((l) => `${l.kind} ${l.detail}`).join('; ')}`);
  }
  return { snapshot, json };
}
