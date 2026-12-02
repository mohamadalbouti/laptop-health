// The rules behind `npm run check:no-network` (SPEC-SECURITY §9, ADR 0011 §7).
// Kept apart from the script so the rules themselves are tested.
//
// What is forbidden is what can open a connection, named precisely:
// socket types, HTTP clients, async runtimes' net modules, and the Windows
// network APIs the `windows` crate exposes without any extra crate.
// Address value types (Ipv4Addr, Ipv6Addr, IpAddr, SocketAddr) are allowed
// from any module, core::net or std::net: they are inert and open nothing.
// The collector formats TCP-table addresses with them (RFC 5952).
//
// The stronger guarantee is the dependency tree: scanCargoLock fails if an
// HTTP client, TLS stack or socket library is anywhere in Cargo.lock,
// directly or transitively. Without one of those, HTTP is not possible.

/**
 * Folders the source scan walks. src/engine and src-tauri may never leave
 * this list: the dependency-tree check (check:no-network-tree) is an
 * addition to the source scan, not a replacement (ADR 0014 §E, user's
 * condition). A test holds this.
 */
export const SOURCE_ROOTS: readonly string[] = ['src/engine', 'src/ui', 'src-tauri'];

export const FORBIDDEN_SOURCE: ReadonlyArray<readonly [RegExp, string]> = [
  // Sockets, by name (Rust std/core and common crates).
  [/\b(?:TcpStream|TcpListener|UdpSocket|ToSocketAddrs)\b/, 'socket type'],
  [/\btokio::net\b|\basync_std::net\b|\bsocket2\b|\bmio::net\b/, 'async/socket crate net module'],
  // HTTP and other clients.
  [/\breqwest\b/, 'reqwest'],
  [/\bhyper\b/, 'hyper'],
  [/\bureq\b/, 'ureq'],
  [/\b(?:isahc|surf|curl|attohttpc)\b/, 'HTTP client crate'],
  [/\bhttp::Client\b/, 'http::Client'],
  // Windows network APIs reachable through the windows crate.
  [/\bWSAStartup\b|\bWSASocket[AW]?\b|\bWinHttp\w*|\bInternet(?:Open|Connect|ReadFile)\w*|\bURLDownloadTo\w*/, 'Windows network API'],
  [/\bWin32_Networking_(?:WinHttp|WinInet|HttpServer|WebSocket)\b/, 'windows crate network feature'],
  // Mounting a share is a connection too (ADR 0012 §0: files are opened
  // only on local drives; nothing may create a remote one).
  [/\bWNet(?:AddConnection|UseConnection)\w*|\bNetUseAdd\b|\bWin32_NetworkManagement_WNet\b/, 'network share API'],
  // Terminal Services is asked about the local machine only: opening
  // another server is a connection.
  [/\bWTSOpenServer\w*|\bWTSEnumerateServers\w*/, 'remote Terminal Services API'],
  // Named pipes are local IPC (ADR 0013 §3), but the same APIs open a pipe
  // on another machine when the name is \\server\pipe\x, over SMB; so does
  // \\localhost\, through the SMB redirector. The only pipe path allowed is
  // the local namespace \\.\pipe\. Any other host, literal or formatted
  // ({}), is a connection, and so is a WMI namespace on another machine
  // (\\server\root\...). Matches raw (two backslashes) and escaped (four)
  // Rust strings.
  [/\\\\(?:\\\\)?(?!\.\\|\?\\)[^\\\s"'`]+\\{1,2}(?:pipe|root)\\/i, 'pipe or WMI path on another machine'],
  // Mailslots broadcast to the whole domain (\\*\mailslot\...): never.
  [/\bCreateMailslot\w*|\\{1,2}mailslot\\/i, 'mailslot'],
  // Remote activation and RPC bindings: DCOM on another machine, or an RPC
  // endpoint over TCP. Local COM (CLSCTX_INPROC_SERVER) stays allowed, and
  // so does the Win32_System_Rpc feature: WMI needs its RPC_C_AUTHN_*
  // constants for CoSetProxyBlanket.
  [/\bCoCreateInstanceEx\b|\bCOSERVERINFO\b|\bCLSCTX_REMOTE_SERVER\b|\bCoGetInstanceFromFile\b/, 'remote COM activation'],
  [/\bRpc(?:BindingFromStringBinding|StringBindingCompose|BindingCreate|ServerUseProtseq)\w*/, 'RPC binding'],
  // Web/Node.
  [/\bfetch\s*\(/, 'fetch('],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bEventSource\b/, 'EventSource'],
  [/\bnavigator\.sendBeacon\b/, 'sendBeacon'],
  [/\bnode:(http|https|net|dgram|tls)\b|require\(['"](http|https|net|dgram|tls)['"]\)/, 'Node network module'],
  // Any URL, except to a `<name>.localhost` host: RFC 6761 keeps those on
  // the machine, and Tauri serves http://tauri.localhost (the app's pages)
  // and http://ipc.localhost (its IPC) inside the process, with no socket.
  // Only a bare `<label>.localhost`, nothing after it but a port or a path:
  // `tauri.localhost.evil.example` and `user@tauri.localhost` stay URLs.
  [/\b(?:https?|wss?|ftp):\/\/(?![a-z0-9-]+\.localhost(?:[/:'"\s)`;]|$))[^\s'"`)]+/i, 'URL'],
];

/** Problems in one source file, as "path:line: label — text". */
export function scanSource(path: string, text: string): string[] {
  const problems: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const [re, label] of FORBIDDEN_SOURCE) {
      if (re.test(line)) problems.push(`${path}:${i + 1}: ${label} — ${line.trim().slice(0, 120)}`);
    }
  });
  return problems;
}

/**
 * Packages that must not be in the Rust dependency tree at all. Matched on
 * the exact `name = "..."` of each [[package]] in Cargo.lock.
 */
export const FORBIDDEN_PACKAGES: ReadonlySet<string> = new Set([
  'reqwest',
  'hyper',
  'hyper-util',
  'hyper-tls',
  'hyper-rustls',
  'h2',
  'h3',
  'ureq',
  'curl',
  'curl-sys',
  'isahc',
  'attohttpc',
  'surf',
  'socket2',
  'tokio-tungstenite',
  'tungstenite',
  'native-tls',
  'rustls',
  'openssl',
  'openssl-sys',
  'quinn',
]);

/** The `name = "..."` of every [[package]] in a Cargo.lock, with its line. */
function lockPackages(text: string): Array<{ name: string; line: number }> {
  const out: Array<{ name: string; line: number }> = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const m = /^name\s*=\s*"([^"]+)"\s*$/.exec(line.trim());
    if (m?.[1] !== undefined) out.push({ name: m[1], line: i + 1 });
  });
  return out;
}

/**
 * Problems in a Cargo.lock: every forbidden package, by name, except those
 * in `unreachable`. Cargo.lock lists the packages of EVERY target; `tauri`
 * needs `reqwest` on Android and iOS only, so it is in the lock without
 * ever being built for Windows (ADR 0014 §E). A package may be on that list
 * only while `scanTree` proves it is absent from the tree built for the
 * shipped targets (tools/check-no-network-tree.ts, CI).
 */
export function scanCargoLock(path: string, text: string, unreachable: ReadonlySet<string> = new Set()): string[] {
  return lockPackages(text)
    .filter((p) => FORBIDDEN_PACKAGES.has(p.name) && !unreachable.has(p.name))
    .map((p) => `${path}:${p.line}: network package in the dependency tree — ${p.name}`);
}

/** Entries of the unreachable list that are not forbidden or no longer in the lock: the list stays tight. */
export function staleUnreachable(lockText: string, unreachable: ReadonlySet<string>): string[] {
  const inLock = new Set(lockPackages(lockText).map((p) => p.name));
  return [...unreachable].filter((n) => !FORBIDDEN_PACKAGES.has(n) || !inLock.has(n));
}

/**
 * Problems in the package names of a built tree (`cargo tree --target
 * <shipped target>`, features resolved): any forbidden package at all.
 */
export function scanTree(target: string, names: readonly string[]): string[] {
  return names
    .filter((n) => FORBIDDEN_PACKAGES.has(n))
    .map((n) => `cargo tree --target ${target}: network package in the built tree — ${n}`);
}
