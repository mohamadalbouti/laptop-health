// Mining and stealth indicators (SPEC-WINDOWS-V1 5.6, ADR 0010).
//
// "Indicators worth review", never "threat detected". Each process (by
// PID, not by name: v3 merged a fake svchost with the real ones) gets one
// independent status per indicator: hit / clear / excluded / unavailable /
// needs_admin. "excluded" = evaluated, and a fact refutes it (ADR 0012): the
// indicator stays visible with its reason instead of silently reading clear.
// A missing signature, GPU counter or TCP table makes only that indicator
// unavailable; the others are still computed.
//
// The key indicator is CPU use averaged over the process's whole lifetime:
// it exposes a miner that throttles itself while Task Manager is open.
//
// All matching runs on safeText-cleaned, lower-cased strings, so invisible
// characters cannot slip "svc<ZWSP>host.exe" past the masquerade check.
// Which of them are themselves an indicator depends on the character and on
// the field (ADR 0012 §3). Reference data: mining-indicators.json.
// Pure, never throws.

import data from '../data/mining-indicators.json' with { type: 'json' };
import {
  EARLIEST_PLAUSIBLE_MS,
  at,
  finite,
  hresult,
  listField,
  msg,
  numField,
  own,
  round1,
  toEpochMs,
  type FactStatus,
  type Msg,
} from './fields.ts';
import { safeText } from './safe-text.ts';
import { BIDI_OVERRIDE_RANGES, CONTROL_RANGES, TAB_LF_CR, charClass } from './unicode-classes.ts';

export type IndicatorStatus = 'hit' | 'clear' | 'excluded' | 'unavailable' | 'needs_admin';
export interface Indicator {
  status: IndicatorStatus;
  detail?: Record<string, string | number | number[]>;
}

export const INDICATORS = [
  'minerName',
  'masquerade',
  'hiddenCharacters',
  'writableLocation',
  'signature',
  'lifetimeCpu',
  'gpuNoWindow',
  'poolPort',
] as const;
export type IndicatorKey = (typeof INDICATORS)[number];

export type RiskLevel = 'none' | 'review' | 'strong';

export interface ProcessRisk {
  pid: number;
  /** Terminal Services session (v3); null when the collector did not say. */
  sessionId: number | null;
  /** Display-safe (safeText). */
  name: string;
  path: string | null;
  /**
   * Where `path` comes from: read from the process, or the file its
   * Windows service is registered to run (v5, ADR 0030 §4).
   */
  pathFrom: 'process' | 'service' | null;
  score: number;
  level: RiskLevel;
  indicators: Record<IndicatorKey, Indicator>;
  reasons: Msg[];
}

export type PersistenceMatch = 'suspicious_dir' | 'miner_name' | 'script_command' | 'writable_target';

export interface PersistenceItem {
  kind: 'startup' | 'task';
  name: string;
  detail: string;
  /** What still stands. Empty when status is "excluded". */
  matched: PersistenceMatch[];
  /**
   * review = worth a look. excluded = evaluated and set aside: every file
   * the entry starts is signed and in a location the signed-in user cannot
   * write to (ADR 0012 §2). Shown with its reason, never hidden.
   */
  status: 'review' | 'excluded';
  /** Matches the exclusion set aside. */
  dropped: PersistenceMatch[];
  reason?: 'signed_in_protected';
  /** targets = judged on the collector's resolved files; name_list = on the text alone. */
  basis: 'targets' | 'name_list';
}

/**
 * Per indicator, over every scanned process (ADR 0012 §5):
 * evaluated (hit, clear or excluded) + unavailable + needsAdmin = total.
 * needsAdmin is split by where the blocked process lives: services (session
 * 0), inSession (the session the scan ran in: system processes, or programs
 * started elevated there), otherSessions (another user, or session unknown).
 */
export interface IndicatorCoverage {
  total: number;
  evaluated: number;
  excluded: number;
  unavailable: number;
  needsAdmin: number;
  services: number;
  inSession: number;
  otherSessions: number;
}
export type Coverage = Record<IndicatorKey, IndicatorCoverage>;

export type RiskReport =
  | {
      status: 'ok';
      processesStatus: FactStatus;
      scanned: number;
      flagged: ProcessRisk[];
      counts: { review: number; strong: number; poolPort: number };
      persistence: PersistenceItem[];
      persistenceStatus: { startup: FactStatus; tasks: FactStatus };
      coverage: Coverage;
      /** One translatable sentence per indicator saying what was and was not checked. */
      coverageMessages: Record<IndicatorKey, Msg>;
      /**
       * How "unusual location" was decided, counted per process: by the
       * kernel's access answer (v3) or by the old folder-name list (v2
       * snapshots, or a probe that did not complete). Shown in Diagnostics.
       */
      locationBasis: { kernelProbe: number; nameList: number };
      /** True when some indicators need the elevated helper (Unlock). */
      limitedWithoutAdmin: boolean;
      banner: Msg;
      notes: Msg[];
    }
  | { status: 'unknown'; reason: 'internal_error' };

// ---------------------------------------------------------------------------

const MATCH_LIMIT = 32_768;
/** Reorders the text around it: can show a file's extension as another. */
const BIDI_OVERRIDE = new RegExp(`[${charClass(BIDI_OVERRIDE_RANGES)}]`);
/** C0 (TAB, LF and CR included) and C1 controls. */
const CONTROL = new RegExp(`[${charClass([...CONTROL_RANGES, ...TAB_LF_CR])}]`);

const compile = (patterns: string[]): RegExp[] =>
  patterns.flatMap((p) => {
    try {
      return [new RegExp(p, 'i')];
    } catch {
      return [];
    }
  });

const MINER_NAMES = data.minerNames.map((s) => s.toLowerCase());
const POOL_PORTS = new Set(data.poolPorts);
const DEFAULT_ALLOWED = compile(data.systemProcesses.defaultAllowedPaths);
const SYSTEM = new Map<string, RegExp[]>(
  Object.entries(data.systemProcesses.names).map(([k, extra]) => [k.toLowerCase(), [...DEFAULT_ALLOWED, ...compile(extra)]]),
);
const SUSPICIOUS_DIRS = data.suspiciousDirs.map((s) => s.toLowerCase());
const SCRIPT_COMMANDS = compile(data.suspiciousCommandPatterns);
const SCRIPT_HOSTS = new Set(data.scriptHosts.names.map((s) => s.toLowerCase()));
const INLINE_CODE = compile(data.scriptHosts.inlineCodePatterns);
const WRITABLE_FOLDER = new Set<string>(data.writableRights.folder);
const WRITABLE_FILE = new Set<string>(data.writableRights.file);
const SIG_TRUSTED = new Set(data.signature.trusted.map(hresult));
const SIG_UNSIGNED = new Set(data.signature.unsigned.map(hresult));
const SIG_INVALID = new Set(data.signature.invalid.map(hresult));
const PACKAGE_TRUSTED_KINDS = new Set<string>(data.signature.packageTrustedKinds);
const W = data.weights;

/** Lower-case, invisible-free, backslash-separated, no \\?\ prefix. */
export function matchText(v: unknown): string {
  return safeText(v, MATCH_LIMIT)
    .toLowerCase()
    .replace(/\//g, '\\')
    .replace(/^\\\\\?\\/, '');
}

/** Process image name without directory and without ".exe". */
const baseName = (name: string): string => (name.split('\\').pop() ?? '').replace(/\.exe$/, '').trim();

const hasMinerName = (text: string): string | null => MINER_NAMES.find((m) => text.includes(m)) ?? null;

const inSuspiciousDir = (path: string): string | null => {
  const withSep = path.endsWith('\\') ? path : `${path}\\`;
  return SUSPICIOUS_DIRS.find((d) => withSep.includes(d)) ?? null;
};

export type Location = 'protected' | 'writable' | 'unknown';

/**
 * What the kernel probe says about a file (schema Access, ADR 0012 §1).
 * writable: any configured right was granted on the file or its folder.
 * protected: both probes completed and granted none of them.
 * unknown: no probe, a skipped or failed one, or half an answer.
 */
export function locationOf(access: unknown): Location {
  if (own(access, 'check') !== 'checked') return 'unknown';
  const folder = own(access, 'folder');
  const file = own(access, 'file');
  const grants = (list: unknown, set: Set<string>) => Array.isArray(list) && list.some((r) => typeof r === 'string' && set.has(r));
  if (grants(folder, WRITABLE_FOLDER) || grants(file, WRITABLE_FILE)) return 'writable';
  return Array.isArray(folder) && Array.isArray(file) ? 'protected' : 'unknown';
}

/**
 * Hidden characters that are a risk, by field (ADR 0012 §3).
 *
 * - Bidi overrides, embeddings and isolates: in any field. They hide the
 *   real extension wherever the string is shown.
 * - Control characters: in the name and path only. Windows refuses
 *   0x00-0x1F in file names, so one there means the file was created by an
 *   unusual route, a known hiding technique. In a version resource they
 *   are a vendor's sloppiness.
 * - ZWSP, BOM, word joiners and direction marks (LRM, RLM, ALM) are noise:
 *   safeText strips them, nothing is counted. A real vendor ships U+200B
 *   in its company name, and direction marks occur in Arabic file names.
 * - ZWNJ and ZWJ are part of Arabic and Persian text: never touched.
 */
function hiddenIn(proc: unknown): { class: 'bidi_override' | 'control'; field: string } | null {
  const text = (k: string): string => {
    const v = own(proc, k);
    return typeof v === 'string' ? v : '';
  };
  for (const field of ['name', 'path', 'serviceImagePath', 'company', 'description']) {
    if (BIDI_OVERRIDE.test(text(field))) return { class: 'bidi_override', field };
  }
  for (const field of ['name', 'path', 'serviceImagePath']) {
    if (CONTROL.test(text(field))) return { class: 'control', field };
  }
  return null;
}

const pathUnreadable = (proc: unknown): IndicatorStatus =>
  own(proc, 'pathStatus') === 'needs_admin' ? 'needs_admin' : 'unavailable';

/**
 * Guard for the schema contract on Process.path: an absolute Win32 path,
 * drive or UNC. The allowed-path rules are drive-letter rules, so an NT
 * device path (\Device\HarddiskVolume3\...), a \\?\ or \\.\ prefix or a
 * relative path cannot be judged and is treated as unreadable, never as
 * "outside System32".
 */
const WIN32_PATH = /^(?:[a-z]:\\|\\\\[^\\?.])/i;

/** Indicator for a path check that could not run. */
const noPath = (proc: unknown, rawPath: unknown): Indicator =>
  typeof rawPath === 'string' && rawPath !== ''
    ? { status: 'unavailable', detail: { reason: 'not_win32_path' } }
    : { status: pathUnreadable(proc) };

const listStatusAsIndicator = (s: FactStatus): IndicatorStatus => (s === 'needs_admin' ? 'needs_admin' : 'unavailable');

type SigState =
  | 'valid'
  | 'package_signed'
  | 'unsigned'
  | 'invalid'
  | 'skipped_system_dir'
  | 'skipped_budget'
  | 'skipped_remote'
  | 'unknown_code'
  | 'package_unread'
  | 'no_path'
  | 'error';

/**
 * An image WinVerifyTrust calls unsigned, judged by its package facts.
 * - A tampered or damaged package (statusOk false) is an invalid signature.
 * - Store, system and enterprise packages vouch for the images inside
 *   them. A developer package does not: anyone can make that certificate.
 * - An image outside the package's folder gets nothing from the package.
 */
function packagedState(pkg: unknown): 'package_signed' | 'unsigned' | 'invalid' {
  const kind = own(pkg, 'signatureKind');
  if (typeof kind !== 'string' || !PACKAGE_TRUSTED_KINDS.has(kind)) return 'unsigned';
  if (own(pkg, 'statusOk') !== true) return 'invalid';
  return own(pkg, 'imageInPackage') === true ? 'package_signed' : 'unsigned';
}

/**
 * The file this process is judged by: its own path, or for one that could
 * not be opened the file its service is registered to run (ADR 0030 §4).
 */
function judgedPath(proc: unknown): { raw: unknown; from: ProcessRisk['pathFrom'] } {
  const filled = (v: unknown) => typeof v === 'string' && v !== '';
  const path = own(proc, 'path');
  if (filled(path)) return { raw: path, from: 'process' };
  const service = own(proc, 'serviceImagePath');
  return filled(service) ? { raw: service, from: 'service' } : { raw: path, from: null };
}

/** Where Windows installs Store packages: on the system drive, or the root
 *  folder it makes on another one. Anchored: any program can name a folder
 *  of its own "WindowsApps". */
const STORE_FOLDER = /^(?:[a-z]:\\program files|[abd-z]:)\\windowsapps\\[^\\]+\\/;

/**
 * A service file inside a protected Store package folder, and the package
 * was not read: its files carry no signature of their own, so "unsigned"
 * would accuse it of something nobody checked. This only withholds a
 * verdict; the path vouches for nothing (ADR 0012 §4).
 */
const packageUnread = (proc: unknown): boolean => {
  const { raw, from } = judgedPath(proc);
  return (
    from === 'service' &&
    at(proc, 'signature', 'package') === undefined &&
    STORE_FOLDER.test(matchText(raw)) &&
    locationOf(own(proc, 'access')) === 'protected'
  );
};

/** The state of a bare {check, trustResult} (a persistence target has no process). */
const fileSigState = (signature: unknown): SigState => signatureOf({ signature }).state;

function signatureOf(proc: unknown): { indicator: Indicator; state: SigState } {
  const check = at(proc, 'signature', 'check');
  const code = finite(at(proc, 'signature', 'trustResult'));
  if (check === 'checked') {
    if (code !== null && SIG_TRUSTED.has(code | 0)) return { indicator: { status: 'clear', detail: { state: 'valid' } }, state: 'valid' };
    if (code !== null && SIG_UNSIGNED.has(code | 0)) {
      if (packageUnread(proc)) return { indicator: { status: 'unavailable', detail: { state: 'package_unread' } }, state: 'package_unread' };
      // WinVerifyTrust does not see a package signature: the files of a
      // Store app carry none of their own (ADR 0012 §4). The package the
      // process runs in answers instead, by identity, not by its path.
      const state = packagedState(at(proc, 'signature', 'package'));
      return { indicator: { status: state === 'package_signed' ? 'clear' : 'hit', detail: { state } }, state };
    }
    if (code !== null && SIG_INVALID.has(code | 0)) return { indicator: { status: 'hit', detail: { state: 'invalid' } }, state: 'invalid' };
    return { indicator: { status: 'unavailable', detail: { state: 'unknown_code' } }, state: 'unknown_code' };
  }
  if (check === 'skipped_system_dir') {
    return { indicator: { status: 'clear', detail: { state: 'skipped_system_dir' } }, state: 'skipped_system_dir' };
  }
  if (check === 'skipped_budget') {
    return { indicator: { status: 'unavailable', detail: { state: 'skipped_budget' } }, state: 'skipped_budget' };
  }
  // Never opened, because opening a file on a share is a connection that
  // carries the user's credentials (ADR 0012 §0). No evidence either way.
  if (check === 'skipped_remote') {
    return { indicator: { status: 'unavailable', detail: { state: 'skipped_remote' } }, state: 'skipped_remote' };
  }
  if (check === 'no_path') return { indicator: { status: pathUnreadable(proc), detail: { state: 'no_path' } }, state: 'no_path' };
  return { indicator: { status: 'unavailable', detail: { state: 'error' } }, state: 'error' };
}

interface Ctx {
  collectedAt: number | null;
  threads: number | null;
  gpu: { status: FactStatus; byPid: Map<number, number> };
  tcp: { status: FactStatus; byPid: Map<number, Set<number>> };
}

function lifetimeCpu(proc: unknown, ctx: Ctx): Indicator {
  const cfg = data.lifetimeCpu;
  const start = toEpochMs(own(proc, 'startTime'));
  // Not opened and no times: "needs elevation", not "no data" (ADR 0012
  // §5). Times the system listed for it (v5, ADR 0030 §3) are judged.
  // ok_elevated (v4, ADR 0013) is an opened process: the elevated helper
  // read its times, and they are judged like the collector's own
  // (schema-v4.test.ts).
  if (own(proc, 'openStatus') === 'needs_admin' && start === null) return { status: 'needs_admin', detail: { reason: 'process_not_opened' } };
  const total = finite(own(proc, 'cpuTimeTotalMs'));
  if (start === null) return { status: 'unavailable', detail: { reason: 'no_start_time' } };
  if (total === null || total < 0) return { status: 'unavailable', detail: { reason: 'no_cpu_time' } };
  if (ctx.collectedAt === null) return { status: 'unavailable', detail: { reason: 'no_collection_time' } };
  if (ctx.threads === null || ctx.threads < 1) return { status: 'unavailable', detail: { reason: 'no_thread_count' } };
  // Guard for the schema contract on startTime: a zero FILETIME (1601) or a
  // start after the sample would spread CPU time over centuries, or over a
  // negative span, and read as a confident "clear".
  if (start < EARLIEST_PLAUSIBLE_MS || start > ctx.collectedAt) {
    return { status: 'unavailable', detail: { reason: 'implausible_start_time' } };
  }
  const lifeSec = (ctx.collectedAt - start) / 1000;
  if (!(lifeSec >= cfg.minLifetimeSeconds)) return { status: 'unavailable', detail: { reason: 'too_young' } };
  const pct = round1((total / 1000 / lifeSec / ctx.threads) * 100);
  // Guard for the contract on cpu.threads: one process cannot average more
  // than every logical processor. Above that (with 10% slack for timer
  // granularity) the thread count or the CPU time is wrong.
  if (pct > cfg.maxPlausiblePct) return { status: 'unavailable', detail: { reason: 'implausible_average' } };
  const hours = round1(lifeSec / 3600);
  return { status: pct >= cfg.elevatedPct ? 'hit' : 'clear', detail: { pct, hours } };
}

export function scoreProcess(proc: unknown, ctx: Ctx): ProcessRisk {
  const pid = finite(own(proc, 'pid')) ?? -1;
  const rawName = own(proc, 'name');
  const { raw: rawPath, from: pathFrom } = judgedPath(proc);
  const name = matchText(rawName);
  const path = typeof rawPath === 'string' && WIN32_PATH.test(rawPath) ? matchText(rawPath) : null;
  const base = baseName(name);
  const description = matchText(own(proc, 'description'));
  const windowed = own(proc, 'hasVisibleWindow') === true;

  const reasons: Msg[] = [];
  let score = 0;
  const add = (weight: number, reason: Msg) => {
    score += weight;
    reasons.push(reason);
  };

  // 1. Known miner name (process name or description).
  const miner = hasMinerName(`${base} ${description}`);
  const minerName: Indicator = miner ? { status: 'hit', detail: { match: miner } } : { status: 'clear' };
  if (miner) add(W.minerName, msg('risk.reason.miner_name', { match: miner }));

  // 2. System process name running from the wrong place.
  const allowed = SYSTEM.get(base);
  let masquerade: Indicator;
  if (!allowed) masquerade = { status: 'clear' };
  else if (path === null) masquerade = noPath(proc, rawPath);
  else if (allowed.some((re) => re.test(path))) masquerade = { status: 'clear' };
  else {
    masquerade = { status: 'hit' };
    add(W.masquerade, msg('risk.reason.masquerade', { name: base }));
  }

  // 3. Characters that hide what the file really is.
  const hidden = hiddenIn(proc);
  const hiddenCharacters: Indicator = hidden ? { status: 'hit', detail: { ...hidden } } : { status: 'clear' };
  if (hidden) {
    add(W.hiddenCharacters, msg(hidden.class === 'control' ? 'risk.reason.control_characters' : 'risk.reason.hidden_characters'));
  }

  // 5 (computed first: 4 depends on it). Digital signature.
  const sig = signatureOf(proc);
  if (sig.state === 'unsigned') add(W.unsigned, msg('risk.reason.unsigned'));
  if (sig.state === 'invalid') add(W.invalidSignature, msg('risk.reason.invalid_signature'));

  // 4. Running from a place the signed-in user can write to (ADR 0012 §1).
  // The kernel's answer decides; the old folder-name list is only the
  // fallback when there is no answer, and the basis says which one judged.
  let writableLocation: Indicator;
  const byNameList = (why: string): Indicator => {
    const dir = inSuspiciousDir(path ?? '');
    if (dir) add(W.writableLocation, msg('risk.reason.suspicious_path'));
    return dir
      ? { status: 'hit', detail: { basis: 'name_list', reason: why, dir } }
      : { status: 'clear', detail: { basis: 'name_list', reason: why } };
  };
  if (path === null) writableLocation = noPath(proc, rawPath);
  else {
    const loc = locationOf(own(proc, 'access'));
    if (loc === 'protected') writableLocation = { status: 'clear', detail: { basis: 'kernel_probe', reason: 'protected' } };
    else if (loc === 'unknown') writableLocation = byNameList('no_access_facts');
    else if (sig.state === 'unsigned' || sig.state === 'invalid') {
      writableLocation = { status: 'hit', detail: { basis: 'kernel_probe', reason: sig.state === 'unsigned' ? 'unsigned_in_writable' : 'invalid_in_writable' } };
      add(W.writableLocation, msg('risk.reason.writable_location'));
    } else if (sig.state === 'valid' || sig.state === 'package_signed') {
      // A valid signature refutes exactly what this indicator looks for:
      // someone dropping an executable where no installer puts one.
      writableLocation = { status: 'excluded', detail: { basis: 'kernel_probe', reason: 'signed_in_writable' } };
      if (W.writableSigned > 0) add(W.writableSigned, msg('risk.reason.writable_location_signed'));
    } else {
      // Writable, and nothing known about the signature (budget, error):
      // the rule needs both facts, so the old list judges, as it did in v2.
      writableLocation = byNameList('signature_unknown');
    }
  }

  // 6. CPU averaged over the process lifetime.
  const life = lifetimeCpu(proc, ctx);
  if (life.status === 'hit') {
    const pct = life.detail?.pct as number;
    const hours = life.detail?.hours as number;
    if (pct >= data.lifetimeCpu.highPct) add(W.lifetimeCpuHigh, msg('risk.reason.lifetime_cpu_high', { pct, hours }));
    else add(W.lifetimeCpuElevated, msg('risk.reason.lifetime_cpu_elevated', { pct, hours }));
  }

  // 7. Heavy GPU use with no window.
  let gpuNoWindow: Indicator;
  if (ctx.gpu.status !== 'ok') gpuNoWindow = { status: listStatusAsIndicator(ctx.gpu.status) };
  else {
    const pct = round1(ctx.gpu.byPid.get(pid) ?? 0);
    const hit = pct >= data.gpuNoWindowPct && !windowed;
    gpuNoWindow = { status: hit ? 'hit' : 'clear', detail: { pct } };
    if (hit) add(W.gpuNoWindow, msg('risk.reason.gpu_no_window', { pct }));
  }

  // 8. Connected to a common mining-pool port.
  let poolPort: Indicator;
  const ports = ctx.tcp.byPid.get(pid) ?? new Set<number>();
  if (ctx.tcp.status !== 'ok') poolPort = { status: listStatusAsIndicator(ctx.tcp.status) };
  else {
    const hits = [...ports].filter((p) => POOL_PORTS.has(p)).sort((a, b) => a - b);
    poolPort = hits.length ? { status: 'hit', detail: { ports: hits } } : { status: 'clear' };
    if (hits.length) add(W.poolPort, msg('risk.reason.pool_port', { ports: hits.join(', ') }));
  }

  // Combination: background, unsigned, with live connections.
  if (!windowed && sig.state === 'unsigned' && ctx.tcp.status === 'ok' && ports.size > 0) {
    add(W.backgroundUnsignedNetwork, msg('risk.reason.background_unsigned_network'));
  }

  const level: RiskLevel = score >= data.levels.strong ? 'strong' : score >= data.levels.review ? 'review' : 'none';
  return {
    pid,
    sessionId: finite(own(proc, 'sessionId')),
    name: safeText(rawName, 120),
    path: typeof rawPath === 'string' && rawPath !== '' ? safeText(rawPath, 300) : null,
    pathFrom,
    score,
    level,
    indicators: {
      minerName,
      masquerade,
      hiddenCharacters,
      writableLocation,
      signature: sig.indicator,
      lifetimeCpu: life,
      gpuNoWindow,
      poolPort,
    },
    reasons,
  };
}

function persistenceMatch(text: string): PersistenceMatch[] {
  const out: PersistenceMatch[] = [];
  if (inSuspiciousDir(text)) out.push('suspicious_dir');
  if (hasMinerName(text)) out.push('miner_name');
  if (SCRIPT_COMMANDS.some((re) => re.test(text))) out.push('script_command');
  return out;
}

/** One exec action as the engine judges it: its text and its resolved files. */
interface ActionFacts {
  text: string;
  /** null = the collector resolved nothing for this action. */
  executable: unknown;
  argumentFiles: unknown[];
}

const targetSigned = (t: unknown, allowSystemSkip: boolean): boolean => {
  const state = fileSigState(own(t, 'signature'));
  return state === 'valid' || (allowSystemSkip && state === 'skipped_system_dir');
};

/** Signed, in a location the signed-in user cannot write to. */
const vouchedFile = (t: unknown, allowSystemSkip: boolean): boolean =>
  typeof own(t, 'path') === 'string' && locationOf(own(t, 'access')) === 'protected' && targetSigned(t, allowSystemSkip);

/** A file the signed-in user can replace, with no valid signature. */
const plantableFile = (t: unknown): boolean => {
  if (typeof own(t, 'path') !== 'string' || locationOf(own(t, 'access')) !== 'writable') return false;
  const state = fileSigState(own(t, 'signature'));
  return state === 'unsigned' || state === 'invalid';
};

const isScriptHost = (t: unknown): boolean => {
  const p = own(t, 'path');
  return typeof p === 'string' && SCRIPT_HOSTS.has(baseName(matchText(p)));
};

/**
 * Does everything this action starts vouch for it (ADR 0012 §2)?
 * - An ordinary program: the program itself, signed and protected. A file
 *   the collector skipped as a protected system file counts as signed.
 * - A script host (powershell, cmd, mshta...): its own signature says
 *   nothing, it runs what it is given. Only the files its arguments name
 *   can vouch, each one verified (never the system-folder assumption), and
 *   there must be at least one.
 * - Inline code (-EncodedCommand, javascript:, chained statements): never.
 */
function actionVouched(a: ActionFacts): boolean {
  if (a.executable === null) return false;
  if (!isScriptHost(a.executable)) return vouchedFile(a.executable, true);
  const text = matchText(a.text);
  if (INLINE_CODE.some((re) => re.test(text))) return false;
  return a.argumentFiles.length > 0 && a.argumentFiles.every((f) => vouchedFile(f, false));
}

function judgePersistence(kind: PersistenceItem['kind'], name: string, actions: ActionFacts[], hasTargets: boolean): PersistenceItem | null {
  const joined = actions.map((a) => a.text).join(' ');
  const matched = persistenceMatch(matchText(joined));
  const detail = safeText(joined, 300);
  if (!hasTargets) {
    return matched.length ? { kind, name, detail, matched, status: 'review', dropped: [], basis: 'name_list' } : null;
  }
  const files = actions.flatMap((a) => (a.executable === null ? a.argumentFiles : [a.executable, ...a.argumentFiles]));
  if (files.some(plantableFile)) matched.push('writable_target');
  if (matched.length === 0) return null;
  if (actions.length > 0 && actions.every(actionVouched)) {
    const dropped: PersistenceMatch[] = matched.filter((m) => m === 'suspicious_dir' || m === 'script_command');
    const kept = matched.filter((m) => !dropped.includes(m));
    if (dropped.length > 0) {
      return kept.length > 0
        ? { kind, name, detail, matched: kept, status: 'review', dropped, reason: 'signed_in_protected', basis: 'targets' }
        : { kind, name, detail, matched: [], status: 'excluded', dropped, reason: 'signed_in_protected', basis: 'targets' };
    }
  }
  return { kind, name, detail, matched, status: 'review', dropped: [], basis: 'targets' };
}

const targetsOf = (entry: unknown): unknown[] | null => {
  const t = own(entry, 'targets');
  return Array.isArray(t) && t.length > 0 ? t : null;
};

const factsFor = (targets: unknown[] | null, action: number, text: string): ActionFacts => {
  const mine = (targets ?? []).filter((t) => (finite(own(t, 'action')) ?? 0) === action);
  return {
    text,
    executable: mine.find((t) => own(t, 'role') === 'executable') ?? null,
    argumentFiles: mine.filter((t) => own(t, 'role') === 'argument_file'),
  };
};

function persistence(snapshot: unknown): {
  items: PersistenceItem[];
  status: { startup: FactStatus; tasks: FactStatus };
} {
  const items: PersistenceItem[] = [];
  const push = (i: PersistenceItem | null) => {
    if (i) items.push(i);
  };
  const startup = listField(at(snapshot, 'autostart', 'startupEntries'));
  if (startup.status === 'ok') {
    for (const e of startup.value) {
      const command = own(e, 'command');
      const targets = targetsOf(e);
      push(judgePersistence('startup', safeText(own(e, 'name'), 120), [factsFor(targets, 0, typeof command === 'string' ? command : '')], targets !== null));
    }
  }
  // Tasks under \Microsoft\ are NOT skipped: the task path is chosen by
  // whoever created the task (the v3 exclusion hid exactly this case).
  const tasks = listField(at(snapshot, 'autostart', 'scheduledTasks'));
  if (tasks.status === 'ok') {
    for (const t of tasks.value) {
      const name = `${typeof own(t, 'path') === 'string' ? (own(t, 'path') as string) : ''}${typeof own(t, 'name') === 'string' ? (own(t, 'name') as string) : ''}`;
      const targets = targetsOf(t);
      const actions: ActionFacts[] = [];
      const raw = own(t, 'actions');
      if (Array.isArray(raw)) {
        raw.forEach((a, i) => {
          const exe = own(a, 'execute');
          const args = own(a, 'arguments');
          if (typeof exe !== 'string') return;
          actions.push(factsFor(targets, i, typeof args === 'string' && args !== '' ? `${exe} ${args}` : exe));
        });
      }
      // v2: the joined strings the normalizer kept (legacyActions). Where
      // the program name ends is unknown, so there is nothing to resolve.
      const legacy = own(t, 'legacyActions');
      const legacyTexts = Array.isArray(legacy) ? legacy.filter((a): a is string => typeof a === 'string') : [];
      for (const text of legacyTexts) actions.push({ text, executable: null, argumentFiles: [] });
      push(judgePersistence('task', safeText(name, 200), actions, targets !== null && legacyTexts.length === 0));
    }
  }
  return { items, status: { startup: startup.status, tasks: tasks.status } };
}

function buildContext(snapshot: unknown): Ctx {
  const gpuList = listField(at(snapshot, 'sample', 'gpuEngineUsage'));
  const gpuByPid = new Map<number, number>();
  if (gpuList.status === 'ok') {
    for (const g of gpuList.value) {
      const pid = finite(own(g, 'pid'));
      const pct = finite(own(g, 'utilizationPct'));
      if (pid !== null && pct !== null && pct > 0) gpuByPid.set(pid, (gpuByPid.get(pid) ?? 0) + pct);
    }
  }
  const tcpList = listField(at(snapshot, 'sample', 'tcpConnections'));
  const tcpByPid = new Map<number, Set<number>>();
  if (tcpList.status === 'ok') {
    for (const c of tcpList.value) {
      const pid = finite(own(c, 'pid'));
      const port = finite(own(c, 'remotePort'));
      if (pid === null || pid <= 0 || port === null || own(c, 'state') !== data.tcpEstablishedState) continue;
      const set = tcpByPid.get(pid) ?? new Set<number>();
      set.add(port);
      tcpByPid.set(pid, set);
    }
  }
  const threads = numField(at(snapshot, 'cpu', 'threads'));
  return {
    collectedAt: toEpochMs(own(snapshot, 'collectedAt')),
    threads: threads.status === 'ok' ? threads.value : null,
    gpu: { status: gpuList.status, byPid: gpuByPid },
    tcp: { status: tcpList.status, byPid: tcpByPid },
  };
}

const emptyCoverage = (): Coverage =>
  Object.fromEntries(
    INDICATORS.map((k) => [k, { total: 0, evaluated: 0, excluded: 0, unavailable: 0, needsAdmin: 0, services: 0, inSession: 0, otherSessions: 0 }]),
  ) as Coverage;

/**
 * The sentence for one indicator. It states counts and one structural
 * fact: Windows lets a program opened from an unelevated session be read
 * by that session. It does not claim "everything running as you is
 * covered": who owns a blocked process is not readable without elevation,
 * and a program you start elevated runs as you and is blocked.
 */
function coverageMessage(c: IndicatorCoverage): Msg {
  const base = { evaluated: c.evaluated, total: c.total };
  if (c.needsAdmin === 0) return msg('risk.coverage.indicator_complete', base);
  const split = { ...base, needsAdmin: c.needsAdmin, services: c.services, inSession: c.inSession };
  return c.otherSessions === 0
    ? msg('risk.coverage.indicator', split)
    : msg('risk.coverage.indicator_other_sessions', { ...split, otherSessions: c.otherSessions });
}

/**
 * Every scanned process with all its indicators, flagged or not (Idle and
 * System skipped). riskReport keeps only the flagged ones; this full list
 * is for tests and goldens, which need to see an indicator that was
 * computed and came out "clear". Never throws.
 */
export function scoreAll(snapshot: unknown, ctx: Ctx = buildContext(snapshot)): ProcessRisk[] {
  const all: ProcessRisk[] = [];
  try {
    const procs = listField(at(snapshot, 'sample', 'processes'));
    if (procs.status !== 'ok') return all;
    for (const p of procs.value) {
      const pid = finite(own(p, 'pid'));
      if (pid === null || pid <= 4) continue; // Idle and System
      try {
        all.push(scoreProcess(p, ctx));
      } catch {
        continue;
      }
    }
  } catch {
    return all;
  }
  return all;
}

export function riskReport(snapshot: unknown): RiskReport {
  try {
    const ctx = buildContext(snapshot);
    const procs = listField(at(snapshot, 'sample', 'processes'));
    const coverage = emptyCoverage();
    const all = scoreAll(snapshot, ctx);
    const locationBasis = { kernelProbe: 0, nameList: 0 };
    const scanSession = finite(at(snapshot, 'collector', 'sessionId'));

    for (const r of all) {
      for (const k of INDICATORS) {
        const s = r.indicators[k].status;
        const c = coverage[k];
        c.total++;
        // An excluded indicator was evaluated; it is counted apart from
        // "clear" so the report can say how many were set aside.
        if (s === 'hit' || s === 'clear' || s === 'excluded') c.evaluated++;
        if (s === 'excluded') c.excluded++;
        else if (s === 'unavailable') c.unavailable++;
        else if (s === 'needs_admin') {
          c.needsAdmin++;
          if (r.sessionId === 0) c.services++;
          else if (r.sessionId !== null && r.sessionId === scanSession) c.inSession++;
          else c.otherSessions++;
        }
      }
      const basis = r.indicators.writableLocation.detail?.basis;
      if (basis === 'kernel_probe') locationBasis.kernelProbe++;
      else if (basis === 'name_list') locationBasis.nameList++;
    }

    const flagged = all.filter((r) => r.level !== 'none').sort((a, b) => b.score - a.score || a.pid - b.pid);
    const counts = {
      review: flagged.filter((r) => r.level === 'review').length,
      strong: flagged.filter((r) => r.level === 'strong').length,
      poolPort: all.filter((r) => r.indicators.poolPort.status === 'hit').length,
    };
    const pers = persistence(snapshot);
    const persReview = pers.items.filter((i) => i.status === 'review').length;
    const limitedWithoutAdmin =
      procs.status === 'needs_admin' || INDICATORS.some((k) => coverage[k].needsAdmin > 0);

    // Windows always runs processes: an ok list with none in it was not
    // read, and a clean banner over it would be a false all-clear (1.0.1).
    const banner =
      procs.status !== 'ok' || all.length === 0
        ? msg('risk.banner.processes_unavailable')
        : counts.strong > 0
          ? msg('risk.banner.strong', { count: counts.strong })
          : counts.poolPort > 0
            ? msg('risk.banner.pool_port', { count: counts.poolPort })
            : counts.review > 0 || persReview > 0
              ? msg('risk.banner.review', { count: counts.review + persReview })
              : msg('risk.banner.none');

    const notes: Msg[] = [msg('risk.note.not_antivirus')];
    if (limitedWithoutAdmin) notes.push(msg('risk.note.unlock_adds_paths'));
    const byService = all.filter((r) => r.pathFrom === 'service').length;
    if (byService > 0) notes.push(msg('risk.note.service_paths', { count: byService }));
    if (coverage.signature.unavailable > 0) notes.push(msg('risk.note.signature_partial', { count: coverage.signature.unavailable }));
    if (ctx.gpu.status !== 'ok') notes.push(msg('risk.note.gpu_unavailable'));
    if (ctx.tcp.status !== 'ok') notes.push(msg('risk.note.network_unavailable'));

    return {
      status: 'ok',
      processesStatus: procs.status,
      scanned: all.length,
      flagged,
      counts,
      persistence: pers.items,
      persistenceStatus: pers.status,
      coverage,
      coverageMessages: Object.fromEntries(INDICATORS.map((k) => [k, coverageMessage(coverage[k])])) as Record<IndicatorKey, Msg>,
      locationBasis,
      limitedWithoutAdmin,
      banner,
      notes,
    };
  } catch {
    return { status: 'unknown', reason: 'internal_error' };
  }
}
