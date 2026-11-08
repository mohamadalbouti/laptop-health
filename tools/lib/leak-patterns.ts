// Patterns that must never appear in committed fixtures (ADR 0006,
// SPEC-SECURITY §8). Shared by tools/check-fixtures.ts and the sanitizer
// tests, so the sanitizer is held to exactly the rule CI enforces.

import { hostname, userInfo } from 'node:os';
import { findIps } from '../../src/engine/ip-address.ts';
import { ACCOUNT_SID_SOURCE } from '../../src/engine/redact.ts';

export const USER_PLACEHOLDER = 'USER';
export const DEVICE_PLACEHOLDER = 'DEVICE';

/** C:\Users\<anything but USER>\ — in raw text or JSON-escaped (\\). */
const USER_PATH = /[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)(?!USER(?:\\\\|\\|\/|"|$))([^\\/"\s]+)/gi;

// IP addresses are found by parsing (src/engine/ip-address.ts), the same
// code the product's redaction uses. A loose IPv6 pattern matched
// timestamps, MAC addresses and "key:value:1" text.

/**
 * The ONLY addresses a fixture may contain: the ranges reserved for
 * documentation. RFC 5737: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24.
 * RFC 3849: 2001:db8::/32. No other exception — not even 0.0.0.0 or
 * loopback — because a broad allowance would pass the first real address
 * that arrives from a real machine.
 */
const DOCUMENTATION_IPV4 = /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/;
const DOCUMENTATION_IPV6 = /^2001:0{0,4}db8(?::|$)/i;

/** Keys whose values identify a device or a person. */
const DEVICE_KEYS = /^(computer|computerName|hostname|hostName|deviceName|machineName)$/;
const SERIAL_KEYS = /serial/i;
const ALLOWED_SERIAL_VALUES = new Set(['', 'REDACTED']);

export interface Leak {
  kind: 'user-path' | 'ipv4' | 'ipv6' | 'sid' | 'device-name' | 'serial' | 'local-identity';
  detail: string;
}

/** Text-level scan. */
export function findTextLeaks(text: string): Leak[] {
  const leaks: Leak[] = [];
  for (const m of text.matchAll(USER_PATH)) leaks.push({ kind: 'user-path', detail: m[0] });
  // Account SIDs (machine/domain part); the redacted form has no digits there.
  for (const m of text.matchAll(new RegExp(ACCOUNT_SID_SOURCE, 'gi'))) leaks.push({ kind: 'sid', detail: m[0] });
  for (const ip of findIps(text)) {
    const allowed = ip.kind === 'ipv4' ? DOCUMENTATION_IPV4.test(ip.value) : DOCUMENTATION_IPV6.test(ip.value);
    if (!allowed) leaks.push({ kind: ip.kind, detail: ip.value });
  }

  // The identity of whoever runs the check: catches a real fixture taken
  // from this very machine even if it slipped past the patterns above.
  const local = [safe(() => userInfo().username), safe(() => hostname())].filter(
    (s): s is string => typeof s === 'string' && s.length >= 3,
  );
  const lower = text.toLowerCase();
  for (const id of local) {
    if (lower.includes(id.toLowerCase())) leaks.push({ kind: 'local-identity', detail: `contains "${id}"` });
  }
  return leaks;
}

/** Structure-level scan for identifying keys. */
export function findKeyLeaks(value: unknown, path = '$'): Leak[] {
  const leaks: Leak[] = [];
  if (Array.isArray(value)) {
    value.forEach((v, i) => leaks.push(...findKeyLeaks(v, `${path}[${i}]`)));
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const p = `${path}.${k}`;
      const leaf = unwrapField(v);
      if (DEVICE_KEYS.test(k) && typeof leaf === 'string' && leaf !== DEVICE_PLACEHOLDER) {
        leaks.push({ kind: 'device-name', detail: `${p} = "${leaf}"` });
      }
      if (SERIAL_KEYS.test(k) && typeof leaf === 'string' && !ALLOWED_SERIAL_VALUES.has(leaf)) {
        leaks.push({ kind: 'serial', detail: `${p} = "${leaf}"` });
      }
      leaks.push(...findKeyLeaks(v, p));
    }
  }
  return leaks;
}

/** Field<T> objects carry their data in `.value`; plain values pass through. */
function unwrapField(v: unknown): unknown {
  if (v !== null && typeof v === 'object' && 'value' in v && 'status' in v) {
    return (v as { value: unknown }).value;
  }
  return v;
}

function safe<T>(f: () => T): T | undefined {
  try {
    return f();
  } catch {
    return undefined;
  }
}
