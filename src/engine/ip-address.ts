// IP address recognition for redaction (src/engine/redact.ts) and the
// fixture leak guard (tools/lib/leak-patterns.ts). Pure, never throws.
//
// IPv6 is parsed, not pattern-matched. A loose pattern ("anything with
// colons and hex digits") also matches timestamps (12:34:56), MAC
// addresses (aa:bb:cc:dd:ee:ff), registry paths (HKLM:\) and drive paths
// (C:\), which then get redacted or fail the leak check. The parser
// accepts only RFC 4291 text forms:
//   - exactly 8 groups of 1-4 hex digits, no "::"
//   - one "::" with 1 to 7 explicit groups in total (bare "::" carries
//     no information and is not treated as an address)
//   - either form may end in an embedded dotted IPv4 (counts as 2 groups)
// A zone id (%eth0) and surrounding brackets ([...]:443) are allowed.

const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

export function isIpv4(s: string): boolean {
  const parts = s.split('.');
  if (parts.length !== 4) return false;
  // Leading zeros (010.0.0.1) are accepted: for redaction, over-matching is
  // the safe side.
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

export function isIpv6(input: string): boolean {
  if (typeof input !== 'string' || input.length > 64) return false;
  const s = input.split('%')[0] ?? '';
  if (!s.includes(':')) return false;

  const halves = s.split('::');
  if (halves.length > 2) return false;
  const compressed = halves.length === 2;

  const groupsOf = (part: string): string[] | null => (part === '' ? [] : part.split(':'));
  const head = groupsOf(halves[0] ?? '');
  const tail = compressed ? groupsOf(halves[1] ?? '') : [];
  if (head === null || tail === null) return false;
  const all = [...head, ...tail];

  // An embedded IPv4 may only be the very last group.
  let count = 0;
  for (let i = 0; i < all.length; i++) {
    const g = all[i] ?? '';
    if (i === all.length - 1 && g.includes('.')) {
      if (!isIpv4(g)) return false;
      count += 2;
    } else if (HEX_GROUP.test(g)) count += 1;
    else return false;
  }

  if (!compressed) return count === 8;
  return count >= 1 && count <= 7;
}

export interface IpMatch {
  kind: 'ipv4' | 'ipv6';
  value: string;
  index: number;
}

// Candidates are maximal runs of address characters that do not touch a
// letter, digit or underscore on either side: "std::net", "HKLM:" and
// "T12:00:00Z" never become candidates because a word character touches
// them. Each candidate is then validated by the parsers above.
const V6_CANDIDATE = /(?<![\w:.%])\[?([0-9a-f:.]*:[0-9a-f:.]*(?:%[\w.-]+)?)\]?(?![\w:])/gi;
const V4_CANDIDATE = /(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?![\w.]|\.\d)/g;

export function findIps(text: string): IpMatch[] {
  const out: IpMatch[] = [];
  if (typeof text !== 'string') return out;
  try {
    for (const m of text.matchAll(V6_CANDIDATE)) {
      let value = m[1] ?? '';
      let index = (m.index ?? 0) + m[0].indexOf(value);
      // A trailing sentence period is not part of the address.
      while (value.endsWith('.')) value = value.slice(0, -1);
      // Leading colon of "host:port"-like text: "x :fe80::1" is rare; trim a lone one.
      if (value.startsWith(':') && !value.startsWith('::')) {
        value = value.slice(1);
        index += 1;
      }
      if (isIpv6(value)) out.push({ kind: 'ipv6', value, index });
    }
    for (const m of text.matchAll(V4_CANDIDATE)) {
      const value = m[1] ?? '';
      const index = m.index ?? 0;
      // Already part of an IPv6 match (::ffff:192.0.2.1)?
      if (out.some((x) => x.kind === 'ipv6' && index >= x.index && index < x.index + x.value.length)) continue;
      if (isIpv4(value)) out.push({ kind: 'ipv4', value, index });
    }
  } catch {
    return out;
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Replace every recognised address; everything else is left untouched. */
export function replaceIps(text: string, replacement: (m: IpMatch) => string): string {
  const matches = findIps(text);
  if (matches.length === 0) return text;
  let out = '';
  let pos = 0;
  for (const m of matches) {
    if (m.index < pos) continue;
    out += text.slice(pos, m.index) + replacement(m);
    pos = m.index + m.value.length;
  }
  return out + text.slice(pos);
}
