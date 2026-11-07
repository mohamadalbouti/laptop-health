// npm run check:no-network — SPEC-SECURITY §9: "no network" is enforced,
// not promised. Fails if the engine or the Rust side contains a network
// client, a network API, or a URL.
//
// The only future exception is the auto-updater. It must live in exactly
// the file listed in EXEMPT_FILES and carry the EXEMPT_MARKER comment
// explaining why. Adding a file to EXEMPT_FILES needs an ADR.

import { readFileSync } from 'node:fs';
import { fail, rel, walk } from './lib/walk.ts';

const ROOTS = ['src/engine', 'src-tauri'];
const SKIP_DIRS = new Set(['target', 'node_modules', 'gen']);
const SCANNED_EXT = /\.(ts|tsx|js|mjs|cjs|rs|toml|json)$/;

const EXEMPT_FILES = new Set<string>([
  // e.g. 'src-tauri/src/updater.rs' — none yet.
]);
const EXEMPT_MARKER = 'network-exception:';

const FORBIDDEN: Array<[RegExp, string]> = [
  [/\breqwest\b/, 'reqwest'],
  [/\bhyper\b/, 'hyper'],
  [/\bureq\b/, 'ureq'],
  [/\bisahc\b|\bsurf\b|\bcurl\b/, 'HTTP client crate'],
  [/\bhttp::Client\b/, 'http::Client'],
  [/\bfetch\s*\(/, 'fetch('],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bEventSource\b/, 'EventSource'],
  [/\bnavigator\.sendBeacon\b/, 'sendBeacon'],
  [/\bnode:(http|https|net|dgram|tls)\b|require\(['"](http|https|net|dgram|tls)['"]\)/, 'Node network module'],
  [/\bstd::net::|TcpStream|UdpSocket/, 'std::net socket'],
  [/\b(?:https?|wss?|ftp):\/\/[^\s'"`)]+/i, 'URL'],
];

// Tests may name forbidden APIs to prove the check works.
const isTest = (p: string) => /\.test\.(ts|tsx)$/.test(p) || p.includes('/tests/');

const problems: string[] = [];

for (const root of ROOTS) {
  for (const file of walk(root, SKIP_DIRS)) {
    const path = rel(file);
    if (!SCANNED_EXT.test(path) || isTest(path)) continue;
    const text = readFileSync(file, 'utf8');
    if (EXEMPT_FILES.has(path) && text.includes(EXEMPT_MARKER)) continue;
    text.split(/\r?\n/).forEach((line, i) => {
      for (const [re, label] of FORBIDDEN) {
        if (re.test(line)) problems.push(`${path}:${i + 1}: ${label} — ${line.trim().slice(0, 120)}`);
      }
    });
  }
}

fail(problems, 'no network access in src/engine or src-tauri');
