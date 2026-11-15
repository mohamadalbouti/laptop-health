// Turns a real capture into a sanitized hardware fixture (ADR 0006): a
// snapshot written by the collector (lh-collect), or a laptop-report.html
// from the PowerShell reference (v3). Pure: takes the input, returns data.
// The CLI wrapper is tools/sanitize-fixture.ts.
//
// Defense in depth: v3ToSnapshot already drops every software-inventory
// section; afterwards every string is scrubbed for user paths and IPs, and
// the result is re-scanned with the exact patterns check:fixtures uses.
// Any remaining leak throws: a fixture is never written with one.

import { SCHEMA_VERSION, type Snapshot } from '../../schema/src/snapshot.ts';
import { normalizeSnapshot } from '../../src/engine/normalize.ts';
import { ACCOUNT_SID_SOURCE, REDACTED_IP, SID_PLACEHOLDER, USER_DIR_SOURCE } from '../../src/engine/redact.ts';
import { replaceIps } from '../../src/engine/ip-address.ts';
import { DEVICE_PLACEHOLDER, USER_PLACEHOLDER, findKeyLeaks, findTextLeaks } from './leak-patterns.ts';
import { toFixtureJson } from './fixture-json.ts';
import { FIXED_INSTALL_DATE, v3ToSnapshot, type V3Overrides } from './v3-to-snapshot.ts';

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
const ACCOUNT_SID = new RegExp(ACCOUNT_SID_SOURCE, 'gi');

/** Scrub one string: personal user directory, account SID and IP addresses. */
export function scrubString(s: string, identities: readonly string[] = []): string {
  let out = s.replace(USER_DIR, (_m, prefix: string, name: string) =>
    /^(Public|Default|All Users)$/i.test(name) ? `${prefix}${name}` : `${prefix}${USER_PLACEHOLDER}`,
  );
  // Not an address at all, so the leak guard has nothing to allow.
  out = replaceIps(out.replace(ACCOUNT_SID, SID_PLACEHOLDER), () => REDACTED_IP);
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

  refuseLeaks(snapshot, json);
  return { snapshot, json };
}

const REMOVED = 'removed_by_sanitizer';

/**
 * A collector snapshot (current schema) reduced to its hardware section.
 * The same rules as the v3 path, applied to the same fields (ADR 0006):
 *
 * - removed: every process, GPU-per-process row and TCP connection;
 *   every startup entry, scheduled task and service (with their targets,
 *   paths and signatures); stage timings;
 * - replaced: the Windows install date (fixed placeholder), disk model
 *   names and volume labels (null), the time of day of the capture;
 * - then every remaining string is scrubbed (user directory, account SID,
 *   IP address, and the `identities` given: computer and user name), and
 *   the result must pass the exact patterns check:fixtures enforces.
 *
 * Only a snapshot of the current schema version is accepted, and only one
 * the normalizer does not have to repair: a fixture built from a payload
 * that needed fixing would hide the collector bug that caused it.
 */
export function sanitizeCollectorSnapshot(raw: unknown, identities: readonly string[] = []): SanitizeResult {
  const { snapshot: s, issues, schema } = normalizeSnapshot(raw);
  if (schema.received !== SCHEMA_VERSION) {
    throw new SanitizeError(`not a schema v${SCHEMA_VERSION} snapshot (schemaVersion ${schema.received ?? 'missing'})`);
  }
  if (issues.length > 0) {
    throw new SanitizeError(`the snapshot needed ${issues.length} repair(s), first: ${issues[0]!.code} ${issues[0]!.path}`);
  }
  const day = /^\d{4}-\d{2}-\d{2}(?=T)/.exec(s.collectedAt ?? '')?.[0];
  if (day === undefined) throw new SanitizeError('the snapshot has no collectedAt');

  const removed = <T>() => ({ value: [] as T[], status: 'unavailable' as const, source: REMOVED });
  const reduced: Snapshot = {
    ...s,
    collectedAt: `${day}T00:00:00Z`,
    collector: { ...s.collector, stageTimings: removed() },
    system: { ...s.system, installDate: { value: FIXED_INSTALL_DATE, status: 'ok', source: 'sanitizer_placeholder' } },
    disks: { ...s.disks, value: s.disks.value.map((d) => ({ ...d, friendlyName: null })) },
    volumes: { ...s.volumes, value: s.volumes.value.map((v) => ({ ...v, label: null })) },
    sample: { ...s.sample, processes: removed(), gpuEngineUsage: removed(), tcpConnections: removed() },
    autostart: { startupEntries: removed(), scheduledTasks: removed(), services: removed() },
  };
  const snapshot = scrubDeep(reduced, identities);
  const json = toFixtureJson(snapshot);
  refuseLeaks(snapshot, json);
  return { snapshot, json };
}

/** The last gate before a fixture is written: any leak the scrub missed throws. */
export function refuseLeaks(snapshot: unknown, json: string): void {
  const leaks = [...findTextLeaks(json), ...findKeyLeaks(snapshot)];
  if (leaks.length > 0) {
    throw new SanitizeError(`refusing to write: ${leaks.map((l) => `${l.kind} ${l.detail}`).join('; ')}`);
  }
}
