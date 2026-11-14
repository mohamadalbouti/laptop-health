// ADR 0012 §1 and §2: location is what the kernel says, not what the
// folder is called; a persistence entry is judged by the files it starts;
// a script host's own signature vouches for nothing.

import { describe, expect, it } from 'vitest';
import { locationOf, riskReport, scoreAll, type PersistenceItem } from './risk-score.ts';
import { fixture } from '../../tests/helpers/fixtures.ts';
import type { Snapshot } from '../../schema/src/snapshot.ts';

type Proc = Snapshot['sample']['processes']['value'][number];
type Task = Snapshot['autostart']['scheduledTasks']['value'][number];
type Target = NonNullable<Task['targets']>[number];
type Access = Target['access'];

const NOSIG = -2146762496; // 0x800B0100 TRUST_E_NOSIGNATURE
const BAD_DIGEST = -2146869232; // 0x80096010 TRUST_E_BAD_DIGEST
const PROTECTED: Access = { check: 'checked', folder: [], file: [] };
const WRITABLE: Access = { check: 'checked', folder: ['add_file'], file: [] };
const VALID = { check: 'checked', trustResult: 0 } as const;
const UNSIGNED = { check: 'checked', trustResult: NOSIG } as const;
const SYSTEM_SKIP = { check: 'skipped_system_dir', trustResult: null } as const;
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

const report = (s: unknown) => {
  const r = riskReport(s);
  if (r.status !== 'ok') throw new Error('expected ok');
  return r;
};

const base = () => {
  const s = fixture('synth-i7-1360p');
  s.autostart.scheduledTasks.value = [];
  s.autostart.startupEntries.value = [];
  return s;
};

const withProc = (p: Partial<Proc>) => {
  const s = base();
  s.sample.processes.value.push({
    pid: 9000,
    parentPid: null,
    name: 'tool.exe',
    path: 'C:\\Users\\USER\\AppData\\Roaming\\Tool\\tool.exe',
    pathStatus: 'ok',
    openStatus: 'ok',
    sessionId: 1,
    company: null,
    description: null,
    workingSetBytes: 1,
    cpuTimeDeltaMs: 0,
    ioBytesDelta: 0,
    cpuTimeTotalMs: 0,
    startTime: '2026-06-01T10:00:00Z',
    hasVisibleWindow: true,
    signature: { ...VALID, package: null },
    ...p,
  });
  return s;
};


const indicator = (s: unknown) => scoreAll(s).find((p) => p.pid === 9000)!.indicators.writableLocation;
const score = (s: unknown) => scoreAll(s).find((p) => p.pid === 9000)!.score;

const tgt = (t: Partial<Target> & { path: string | null }): Target => ({
  action: 0,
  role: 'executable',
  resolution: 'as_written',
  access: PROTECTED,
  signature: VALID,
  ...t,
});

const withTask = (execute: string, args: string, targets: Target[] | undefined): PersistenceItem[] => {
  const s = base();
  const t: Task = { path: '\\X\\', name: 'T', state: 'Ready', actions: [{ execute, arguments: args }], lastRunTime: null };
  if (targets) t.targets = targets;
  s.autostart.scheduledTasks.value.push(t);
  return report(s).persistence;
};

describe('locationOf: the kernel answer', () => {
  it('no granted right on file and folder is protected', () => {
    expect(locationOf(PROTECTED)).toBe('protected');
  });
  it.each([
    [{ check: 'checked', folder: ['add_file'], file: [] }],
    [{ check: 'checked', folder: ['delete_child'], file: [] }],
    [{ check: 'checked', folder: [], file: ['write_data'] }],
    [{ check: 'checked', folder: [], file: ['write_owner'] }],
    [{ check: 'checked', folder: null, file: ['delete'] }],
  ])('any one right is writable: %j', (a) => {
    expect(locationOf(a)).toBe('writable');
  });
  it.each([
    [undefined],
    [null],
    [{ check: 'skipped_remote', folder: null, file: null }],
    [{ check: 'not_supported', folder: null, file: null }],
    [{ check: 'error', folder: null, file: null }],
    [{ check: 'checked', folder: [], file: null }],
    [{ check: 'checked', folder: 'add_file', file: [] }],
    [{ check: 'checked' }],
  ])('no answer or half an answer is unknown, never protected: %j', (a) => {
    expect(locationOf(a)).toBe('unknown');
  });
});

describe('writableLocation for a process', () => {
  it('protected: clear, whatever the folder is called', () => {
    const s = withProc({ path: 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18\\MsMpEng.exe', access: PROTECTED });
    expect(indicator(s)).toEqual({ status: 'clear', detail: { basis: 'kernel_probe', reason: 'protected' } });
  });

  it('writable and unsigned: a hit at the full weight', () => {
    const s = withProc({ access: WRITABLE, signature: { ...UNSIGNED, package: null } });
    expect(indicator(s)).toEqual({ status: 'hit', detail: { basis: 'kernel_probe', reason: 'unsigned_in_writable' } });
    expect(score(s)).toBe(22 + 15);
  });

  it('writable with a damaged signature: a hit', () => {
    const s = withProc({ access: WRITABLE, signature: { check: 'checked', trustResult: BAD_DIGEST, package: null } });
    expect(indicator(s).detail?.reason).toBe('invalid_in_writable');
  });

  it('writable and validly signed: evaluated and excluded at weight 0', () => {
    const s = withProc({ access: WRITABLE });
    expect(indicator(s)).toEqual({ status: 'excluded', detail: { basis: 'kernel_probe', reason: 'signed_in_writable' } });
    expect(score(s)).toBe(0);
    const c = report(s).coverage.writableLocation;
    expect(c.excluded).toBeGreaterThan(0);
    expect(c.evaluated).toBeGreaterThanOrEqual(c.excluded);
  });

  it('a signed program in AppData with steady CPU use stays below review', () => {
    // The case the 0 weight exists for: VS Code at 8 + 16 would be 24.
    const s = withProc({ access: WRITABLE, startTime: '2026-06-01T00:00:00Z', cpuTimeTotalMs: 0.3 * 12 * 3600_000 * 16 });
    const p = scoreAll(s).find((x) => x.pid === 9000)!;
    expect(p.indicators.lifetimeCpu.status).toBe('hit');
    expect(p.score).toBe(16);
    expect(p.level).toBe('none');
  });

  it('a folder under the Windows directory that is writable is not trusted by its name', () => {
    const s = withProc({ path: 'C:\\Windows\\Tasks\\x.exe', access: WRITABLE, signature: { ...UNSIGNED, package: null } });
    expect(indicator(s).status).toBe('hit');
  });

  it('no access facts (v2, elevated scan, failed probe): the name list judges, and says so', () => {
    const temp = withProc({ path: 'C:\\Users\\USER\\AppData\\Local\\Temp\\x.exe', access: { check: 'not_supported', folder: null, file: null } });
    expect(indicator(temp)).toEqual({ status: 'hit', detail: { basis: 'name_list', reason: 'no_access_facts', dir: '\\temp\\' } });
    const s = withProc({});
    delete (s.sample.processes.value.at(-1) as Partial<Proc>).access;
    expect(indicator(s)).toEqual({ status: 'clear', detail: { basis: 'name_list', reason: 'no_access_facts' } });
    expect(report(s).locationBasis.nameList).toBeGreaterThan(0);
  });

  it('writable but the signature was never checked: the name list judges, not a guess', () => {
    const sig = { check: 'skipped_budget', trustResult: null, package: null } as const;
    expect(indicator(withProc({ access: WRITABLE, signature: sig }))).toEqual({
      status: 'clear',
      detail: { basis: 'name_list', reason: 'signature_unknown' },
    });
    expect(indicator(withProc({ path: 'C:\\Users\\USER\\AppData\\Local\\Temp\\x.exe', access: WRITABLE, signature: sig })).status).toBe('hit');
  });
});

describe('persistence: judged by the files the entry starts', () => {
  const DEFENDER = 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18\\MpCmdRun.exe';
  const SMB = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules\\SmbShare\\DisableUnusedSmb1.ps1';
  const SMB_ARGS = `-ExecutionPolicy Unrestricted -NonInteractive -NoProfile -WindowStyle Hidden -Command "& ${SMB} -Scenario Client"`;

  it('a signed program in a protected folder under \\ProgramData\\ is evaluated and excluded', () => {
    expect(withTask(DEFENDER, '-IdleTask', [tgt({ path: DEFENDER })])).toEqual([
      expect.objectContaining({ status: 'excluded', matched: [], dropped: ['suspicious_dir'], reason: 'signed_in_protected', basis: 'targets' }),
    ]);
  });

  it('the SMB1 task: hidden PowerShell running one signed, protected script is excluded', () => {
    const items = withTask(PS, SMB_ARGS, [tgt({ path: PS, signature: SYSTEM_SKIP }), tgt({ path: SMB, role: 'argument_file' })]);
    expect(items).toEqual([expect.objectContaining({ status: 'excluded', dropped: ['script_command'] })]);
  });

  it('an excluded entry does not count in the banner', () => {
    const s = base();
    s.autostart.scheduledTasks.value.push({
      path: '\\X\\',
      name: 'T',
      state: 'Ready',
      actions: [{ execute: DEFENDER, arguments: '' }],
      targets: [tgt({ path: DEFENDER })],
      lastRunTime: null,
    });
    expect(report(s).banner.key).toBe('risk.banner.none');
  });

  it('a script host is never vouched for by its own signature', () => {
    // powershell.exe is signed by Microsoft in System32. -enc is inline code.
    for (const args of ['-w hidden -enc SQBFAFgA', '-w hidden -EncodedCommand SQBFAFgA', '-w hidden -e SQBFAFgA', '-w hidden -ec SQBFAFgA']) {
      const items = withTask(PS, args, [tgt({ path: PS, signature: SYSTEM_SKIP })]);
      expect(items, args).toEqual([expect.objectContaining({ status: 'review', dropped: [] })]);
      expect(items[0]!.matched).toContain('script_command');
    }
  });

  it('-Command with no file is inline code: not excluded', () => {
    const items = withTask(PS, '-WindowStyle Hidden -Command "Start-Sleep 5"', [tgt({ path: PS, signature: SYSTEM_SKIP })]);
    expect(items[0]).toMatchObject({ status: 'review', matched: ['script_command'] });
  });

  it('a signed script followed by more code is not excluded', () => {
    for (const tail of ['; iex $x', ' | iex', '; Invoke-Expression $x', ' && calc', '; (New-Object Net.WebClient).DownloadString($u)']) {
      const args = `-WindowStyle Hidden -Command "& ${SMB} -Scenario Client${tail}"`;
      const items = withTask(PS, args, [tgt({ path: PS, signature: SYSTEM_SKIP }), tgt({ path: SMB, role: 'argument_file' })]);
      expect(items[0], tail).toMatchObject({ status: 'review' });
    }
  });

  it('mshta with javascript: is inline code', () => {
    const exe = 'C:\\Windows\\System32\\mshta.exe';
    const items = withTask(exe, `${'javascript'}:close()`, [tgt({ path: exe, signature: SYSTEM_SKIP })]);
    expect(items[0]).toMatchObject({ status: 'review', matched: ['script_command'] });
  });

  it('a script host whose script is unsigned, writable or only assumed signed is not excluded', () => {
    const run = (script: Partial<Target>) =>
      withTask(PS, SMB_ARGS, [tgt({ path: PS, signature: SYSTEM_SKIP }), tgt({ path: SMB, role: 'argument_file', ...script })])[0]!;
    expect(run({ signature: UNSIGNED }).status).toBe('review');
    expect(run({ access: WRITABLE }).status).toBe('review');
    // For the host's files the signature must be verified, not skipped.
    expect(run({ signature: SYSTEM_SKIP }).status).toBe('review');
    expect(run({ access: { check: 'error', folder: null, file: null } }).status).toBe('review');
  });

  it('one unvouched action keeps the whole task under review', () => {
    const s = base();
    s.autostart.scheduledTasks.value.push({
      path: '\\X\\',
      name: 'T',
      state: 'Ready',
      actions: [
        { execute: DEFENDER, arguments: '' },
        { execute: PS, arguments: '-w hidden -enc AAAA' },
      ],
      targets: [tgt({ path: DEFENDER }), tgt({ action: 1, path: PS, signature: SYSTEM_SKIP })],
      lastRunTime: null,
    });
    expect(report(s).persistence[0]).toMatchObject({ status: 'review', dropped: [] });
  });

  it('a miner name is never set aside by the exclusion', () => {
    const exe = 'C:\\ProgramData\\xmrig\\xmrig.exe';
    expect(withTask(exe, '', [tgt({ path: exe })])[0]).toMatchObject({
      status: 'review',
      matched: ['miner_name'],
      dropped: ['suspicious_dir'],
      reason: 'signed_in_protected',
    });
  });

  it('an unsigned file the user can replace is worth review even outside the name list', () => {
    const exe = 'C:\\Users\\USER\\AppData\\Roaming\\Upd\\upd.exe';
    expect(withTask(exe, '', [tgt({ path: exe, access: WRITABLE, signature: UNSIGNED })])).toEqual([
      expect.objectContaining({ status: 'review', matched: ['writable_target'], basis: 'targets' }),
    ]);
    // Signed in a writable folder (a per-user install): nothing to report.
    expect(withTask(exe, '', [tgt({ path: exe, access: WRITABLE })])).toEqual([]);
  });

  it('a writable script handed to a protected host is worth review', () => {
    const script = 'C:\\Users\\USER\\AppData\\Roaming\\u.ps1';
    const items = withTask(PS, `-File ${script}`, [
      tgt({ path: PS, signature: SYSTEM_SKIP }),
      tgt({ path: script, role: 'argument_file', access: WRITABLE, signature: UNSIGNED }),
    ]);
    expect(items[0]).toMatchObject({ status: 'review', matched: ['writable_target'] });
  });

  it('an unresolved or unprobed target excludes nothing', () => {
    expect(withTask(DEFENDER, '', [tgt({ path: null, resolution: 'not_found' })])[0]).toMatchObject({ status: 'review' });
    expect(withTask(DEFENDER, '', [tgt({ path: DEFENDER, signature: { check: 'error', trustResult: null } })])[0]).toMatchObject({ status: 'review' });
    expect(withTask(DEFENDER, '', [tgt({ path: DEFENDER, access: { check: 'skipped_remote', folder: null, file: null } })])[0]).toMatchObject({
      status: 'review',
    });
  });

  it('no targets at all (v2): the name rules alone, basis name_list', () => {
    expect(withTask(DEFENDER, '', undefined)).toEqual([
      expect.objectContaining({ status: 'review', matched: ['suspicious_dir'], dropped: [], basis: 'name_list' }),
    ]);
  });

  it('a Run entry follows the same rules', () => {
    const s = base();
    s.autostart.startupEntries.value.push(
      { name: 'A', command: `"${DEFENDER}" -x`, location: 'hklm_run', targets: [tgt({ path: DEFENDER })] },
      { name: 'B', command: 'powershell -w hidden -enc AAAA', location: 'hkcu_run', targets: [tgt({ path: PS, resolution: 'system32', signature: SYSTEM_SKIP })] },
    );
    const p = report(s).persistence;
    expect(p.map((i) => `${i.name}:${i.status}`)).toEqual(['A:excluded', 'B:review']);
  });

  it('the synthetic miner: its task and its hidden PowerShell entry are both under review', () => {
    const p = report(fixture('synth-miner')).persistence.filter((i) => i.status === 'review');
    expect(p.map((i) => i.name)).toEqual(['Updater', '\\Microsoft\\Windows\\Update\\WindowsUpdateCheck']);
  });

  it('a clean machine: the Defender and SMB1 tasks are excluded, nothing is under review', () => {
    const r = report(fixture('synth-i7-1360p'));
    expect(r.persistence.map((i) => i.status)).toEqual(['excluded', 'excluded']);
    expect(r.banner.key).toBe('risk.banner.none');
  });
});

describe('package_signed: a packaged app is judged by its package (ADR 0012 section 4)', () => {
  const APP = 'C:\\Program Files\\WindowsApps\\Contoso.App_1.0.0.0_x64__abc\\app.exe';
  type Pkg = NonNullable<Proc['signature']['package']>;
  const sig = (pkg: Partial<Pkg> | null) => {
    const full = pkg === null ? null : { signatureKind: 'store' as const, statusOk: true, imageInPackage: true, ...pkg };
    const s = withProc({ name: 'app.exe', path: APP, access: PROTECTED, hasVisibleWindow: false, signature: { ...UNSIGNED, package: full } });
    s.sample.tcpConnections.value.push({ pid: 9000, remoteAddress: '203.0.113.9', remotePort: 443, localPort: 50001, state: 5 });
    const p = scoreAll(s).find((x) => x.pid === 9000)!;
    return { indicator: p.indicators.signature, score: p.score, reasons: p.reasons.map((m) => m.key) };
  };

  it.each(['store', 'system', 'enterprise'] as const)('a %s package in good state vouches for its image', (signatureKind) => {
    expect(sig({ signatureKind })).toEqual({ indicator: { status: 'clear', detail: { state: 'package_signed' } }, score: 0, reasons: [] });
  });

  it('a developer package does not: anyone can make that certificate', () => {
    const r = sig({ signatureKind: 'developer' });
    expect(r.indicator).toEqual({ status: 'hit', detail: { state: 'unsigned' } });
    expect(r.reasons).toEqual(['risk.reason.unsigned', 'risk.reason.background_unsigned_network']);
  });

  it('no signature kind at all is unsigned', () => {
    expect(sig({ signatureKind: 'none' }).indicator.detail).toEqual({ state: 'unsigned' });
  });

  it('a tampered package is an invalid signature', () => {
    const r = sig({ statusOk: false });
    expect(r.indicator).toEqual({ status: 'hit', detail: { state: 'invalid' } });
    expect(r.reasons).toEqual(['risk.reason.invalid_signature']);
  });

  it('an image outside the package folder gets nothing from the package', () => {
    expect(sig({ imageInPackage: false }).indicator.detail).toEqual({ state: 'unsigned' });
  });

  it('no package (null) or no package facts (v2) is unsigned, as before', () => {
    expect(sig(null).indicator.detail).toEqual({ state: 'unsigned' });
    const s = withProc({ path: APP, access: PROTECTED, signature: { ...UNSIGNED } });
    expect(scoreAll(s).find((x) => x.pid === 9000)!.indicators.signature.detail).toEqual({ state: 'unsigned' });
  });

  it('the package does not override what WinVerifyTrust itself found', () => {
    const s = withProc({
      path: APP,
      access: PROTECTED,
      signature: { check: 'checked', trustResult: BAD_DIGEST, package: { signatureKind: 'store', statusOk: true, imageInPackage: true } },
    });
    expect(scoreAll(s).find((x) => x.pid === 9000)!.indicators.signature.detail).toEqual({ state: 'invalid' });
  });

  it('a package-signed image in a writable folder is excluded like any signed one', () => {
    const s = withProc({ access: WRITABLE, signature: { ...UNSIGNED, package: { signatureKind: 'store', statusOk: true, imageInPackage: true } } });
    expect(indicator(s).status).toBe('excluded');
  });

  it('the path alone means nothing: under WindowsApps with no package is unsigned', () => {
    expect(sig(null).indicator.status).toBe('hit');
  });
});
