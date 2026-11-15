//! Persistence targets (ADR 0012 §2): what a scheduled task action or a
//! startup entry starts, and the files its arguments name. Pure and
//! platform-independent: the file system, environment expansion and the
//! local-drive gate are injected, so every rule is tested here.
//!
//! Rules:
//! - Environment variables are expanded first (ExpandEnvironmentStringsW
//!   in the real `Env`).
//! - A bare program name is looked up in System32 only. Never SearchPathW:
//!   its order includes the current directory.
//! - A Run-key command follows CommandLineToArgvW for its first token. An
//!   unquoted path with spaces is resolved the way CreateProcess does
//!   (shortest existing space-delimited prefix, `.exe` appended when there
//!   is no extension) and recorded `unquoted_with_spaces`: a fact, not a
//!   verdict.
//! - Argument files: absolute paths in the arguments that exist as local
//!   files, at most `MAX_ARGUMENT_FILES` per action. The rule knows no
//!   interpreter names.
//! - Nothing remote is touched: a path that fails the local gate is never
//!   checked for existence (ADR 0012 §0). A remote executable is still
//!   reported, with its access and signature marked skipped_remote.
//!
//! The collector never judges: which program is a script host and what is
//! inline code is the engine's business.

#![forbid(unsafe_code)]

use crate::model::{
    Access, AccessCheck, FileSignature, PersistenceTarget, SignatureCheck, TargetResolution,
    TargetRole,
};

pub const MAX_ARGUMENT_FILES: usize = 4;
/// Cap on candidate checks per argument string: attacker-written text must
/// not turn into thousands of file-system calls.
const MAX_CANDIDATES: usize = 64;

/// What the resolver may ask of the system.
pub trait Env {
    fn expand(&self, s: &str) -> String;
    /// `X:\` on a local drive (ADR 0012 §0). Called before `is_file`.
    fn is_local(&self, path: &str) -> bool;
    /// Only ever called on a path that passed `is_local`.
    fn is_file(&self, path: &str) -> bool;
    /// e.g. `C:\Windows\System32`.
    fn system32(&self) -> Option<String>;
}

/// CommandLineToArgvW rules. `program_first`: the first token follows the
/// argv[0] rule (quotes delimit, backslashes are literal).
pub fn split_args(s: &str, program_first: bool) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    let ws = |c: char| c == ' ' || c == '\t';
    if program_first {
        while i < chars.len() && ws(chars[i]) {
            i += 1;
        }
        if i < chars.len() {
            let mut tok = String::new();
            if chars[i] == '"' {
                i += 1;
                while i < chars.len() && chars[i] != '"' {
                    tok.push(chars[i]);
                    i += 1;
                }
                i += 1; // closing quote
            } else {
                while i < chars.len() && !ws(chars[i]) {
                    tok.push(chars[i]);
                    i += 1;
                }
            }
            out.push(tok);
        }
    }
    loop {
        while i < chars.len() && ws(chars[i]) {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let mut tok = String::new();
        let mut quoted = false;
        while i < chars.len() && (quoted || !ws(chars[i])) {
            let c = chars[i];
            if c == '\\' {
                let start = i;
                while i < chars.len() && chars[i] == '\\' {
                    i += 1;
                }
                let n = i - start;
                if i < chars.len() && chars[i] == '"' {
                    tok.extend(std::iter::repeat_n('\\', n / 2));
                    if n % 2 == 1 {
                        tok.push('"');
                        i += 1;
                    }
                } else {
                    tok.extend(std::iter::repeat_n('\\', n));
                }
                continue;
            }
            if c == '"' {
                if quoted && chars.get(i + 1) == Some(&'"') {
                    tok.push('"');
                    i += 2;
                    continue;
                }
                quoted = !quoted;
                i += 1;
                continue;
            }
            tok.push(c);
            i += 1;
        }
        out.push(tok);
    }
    out
}

fn is_drive_absolute(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\'
}

fn is_unc(p: &str) -> bool {
    p.starts_with(r"\\")
}

fn has_extension(p: &str) -> bool {
    let name = p.rsplit('\\').next().unwrap_or(p);
    name.contains('.')
}

fn target(
    action: u32,
    role: TargetRole,
    path: Option<String>,
    resolution: TargetResolution,
) -> PersistenceTarget {
    // Facts filled later by the access and signature stages; until then
    // (and if those stages never reach it) the honest answer is "error".
    let (access, signature) = match (&path, resolution) {
        (None, _) => (
            Access::not_probed(AccessCheck::NoPath),
            FileSignature::new(SignatureCheck::NoPath),
        ),
        _ => (
            Access::not_probed(AccessCheck::Error),
            FileSignature::new(SignatureCheck::Error),
        ),
    };
    PersistenceTarget {
        action,
        role,
        path,
        resolution,
        access,
        signature,
    }
}

/// An absolute path as written (after expansion): remote kept unopened,
/// local only if it exists.
fn absolute(env: &dyn Env, p: &str) -> Option<(String, TargetResolution)> {
    if is_unc(p) || (is_drive_absolute(p) && !env.is_local(p)) {
        return Some((p.to_owned(), TargetResolution::AsWritten));
    }
    if !is_drive_absolute(p) {
        return None;
    }
    if env.is_file(p) {
        return Some((p.to_owned(), TargetResolution::AsWritten));
    }
    if !has_extension(p) {
        let exe = format!("{p}.exe");
        if env.is_file(&exe) {
            return Some((exe, TargetResolution::AsWritten));
        }
    }
    None
}

/// A bare name ("powershell.exe", "rundll32") in System32 only.
fn bare(env: &dyn Env, name: &str) -> Option<(String, TargetResolution)> {
    if name.is_empty() || name.contains(['\\', '/', ':']) {
        return None;
    }
    let sys = env.system32()?;
    let base = format!("{}\\{name}", sys.trim_end_matches('\\'));
    let mut cands = vec![base.clone()];
    if !has_extension(name) {
        cands.push(format!("{base}.exe"));
    }
    cands
        .into_iter()
        .find(|c| env.is_local(c) && env.is_file(c))
        .map(|c| (c, TargetResolution::System32))
}

fn program(env: &dyn Env, token: &str) -> Option<(String, TargetResolution)> {
    let t = token.trim();
    absolute(env, t).or_else(|| bare(env, t))
}

/// Absolute local paths named in an argument string that exist as files.
pub fn argument_files(env: &dyn Env, args: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut budget = MAX_CANDIDATES;
    for tok in split_args(args, false) {
        let bytes = tok.as_bytes();
        let starts: Vec<usize> = (0..bytes.len().saturating_sub(2))
            .filter(|&i| {
                bytes[i].is_ascii_alphabetic()
                    && bytes[i + 1] == b':'
                    && bytes[i + 2] == b'\\'
                    && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
            })
            .collect();
        for s in starts {
            if out.len() >= MAX_ARGUMENT_FILES || budget == 0 {
                return out;
            }
            let rest = &tok[s..];
            // The whole rest first, then shorter at each delimiter from the
            // right: "C:\x\a.ps1 -Force" and "C:\x\a.dll,Entry" both find
            // the file without guessing the quoting.
            let mut cand = rest.trim_end_matches(['"', '\'', ';', ')', ',', '}']);
            loop {
                if budget == 0 {
                    break;
                }
                budget -= 1;
                if env.is_local(cand) && env.is_file(cand) {
                    if !out.iter().any(|o| o.eq_ignore_ascii_case(cand)) {
                        out.push(cand.to_owned());
                    }
                    break;
                }
                match cand.rfind([' ', ',', ';', '\'', '"']) {
                    Some(i) if i > 3 => {
                        cand = cand[..i].trim_end_matches(['"', '\'', ';', ')', ',', '}'])
                    }
                    _ => break,
                }
            }
        }
    }
    out
}

fn with_arguments(
    env: &dyn Env,
    action: u32,
    exe: PersistenceTarget,
    args: &str,
) -> Vec<PersistenceTarget> {
    let mut out = vec![exe];
    for f in argument_files(env, args) {
        out.push(target(
            action,
            TargetRole::ArgumentFile,
            Some(f),
            TargetResolution::AsWritten,
        ));
    }
    out
}

/// A scheduled task exec action: Path and Arguments as the task stores them.
pub fn task_action(
    env: &dyn Env,
    action: u32,
    execute: &str,
    arguments: &str,
) -> Vec<PersistenceTarget> {
    let exe = env.expand(execute);
    let exe = exe.trim().trim_matches('"');
    let found = program(env, exe);
    let t = match found {
        Some((p, r)) => target(action, TargetRole::Executable, Some(p), r),
        None => target(
            action,
            TargetRole::Executable,
            None,
            TargetResolution::NotFound,
        ),
    };
    with_arguments(env, action, t, &env.expand(arguments))
}

/// A Run/RunOnce command line.
pub fn command_line(env: &dyn Env, command: &str) -> Vec<PersistenceTarget> {
    let cmd = env.expand(command);
    let trimmed = cmd.trim_start();
    if let Some(after_quote) = trimmed.strip_prefix('"') {
        let first = split_args(trimmed, true)
            .into_iter()
            .next()
            .unwrap_or_default();
        let rest = after_quote.find('"').map_or("", |i| &after_quote[i + 1..]);
        let t = match program(env, &first) {
            Some((p, r)) => target(0, TargetRole::Executable, Some(p), r),
            None => target(0, TargetRole::Executable, None, TargetResolution::NotFound),
        };
        return with_arguments(env, 0, t, rest);
    }
    // Unquoted: the CreateProcess prefix rule, shortest existing first.
    let words: Vec<&str> = trimmed.split(' ').collect();
    for n in 1..=words.len().min(MAX_CANDIDATES) {
        let cand = words[..n].join(" ");
        if let Some((p, r)) = program(env, &cand) {
            // The spaces split a path, not program and arguments: either
            // the match spans words, or a shorter prefix matched while the
            // next word still continues a path ("C:\Program" + ".exe"
            // before "Files\App\app.exe").
            // A next word that starts a path of its own is an argument,
            // not a continuation.
            let continues = |w: &&str| w.contains('\\') && !is_drive_absolute(w) && !is_unc(w);
            let splits_path = n > 1 || words.get(n).is_some_and(continues);
            let r = if splits_path {
                TargetResolution::UnquotedWithSpaces
            } else {
                r
            };
            let rest = words[n..].join(" ");
            return with_arguments(env, 0, target(0, TargetRole::Executable, Some(p), r), &rest);
        }
        // A bare name is only ever the first word.
        if n == 1 && !is_drive_absolute(&cand) && !is_unc(&cand) {
            break;
        }
    }
    let rest = words.get(1..).map(|w| w.join(" ")).unwrap_or_default();
    with_arguments(
        env,
        0,
        target(0, TargetRole::Executable, None, TargetResolution::NotFound),
        &rest,
    )
}

/// A file in a Startup folder: a shortcut's target, or the file itself.
pub fn startup_file(
    env: &dyn Env,
    file: &str,
    shortcut: Option<(&str, &str)>,
) -> Vec<PersistenceTarget> {
    match shortcut {
        Some((target_path, args)) => {
            let p = env.expand(target_path);
            let t = match absolute(env, p.trim()) {
                Some((p, _)) => target(
                    0,
                    TargetRole::Executable,
                    Some(p),
                    TargetResolution::ShortcutTarget,
                ),
                None => target(0, TargetRole::Executable, None, TargetResolution::NotFound),
            };
            with_arguments(env, 0, t, &env.expand(args))
        }
        None => vec![target(
            0,
            TargetRole::Executable,
            Some(file.to_owned()),
            TargetResolution::AsWritten,
        )],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeSet;

    struct Fake {
        files: BTreeSet<String>,
        asked: RefCell<Vec<String>>,
    }

    impl Fake {
        fn new(files: &[&str]) -> Self {
            Self {
                files: files.iter().map(|f| f.to_ascii_lowercase()).collect(),
                asked: RefCell::new(Vec::new()),
            }
        }
    }

    impl Env for Fake {
        fn expand(&self, s: &str) -> String {
            s.replace("%windir%", r"C:\Windows")
                .replace("%SystemRoot%", r"C:\Windows")
                .replace("%ProgramFiles%", r"C:\Program Files")
        }
        fn is_local(&self, p: &str) -> bool {
            is_drive_absolute(p) && p.as_bytes()[0].eq_ignore_ascii_case(&b'C')
        }
        fn is_file(&self, p: &str) -> bool {
            assert!(self.is_local(p), "is_file on a non-local path: {p}");
            self.asked.borrow_mut().push(p.to_owned());
            self.files.contains(&p.to_ascii_lowercase())
        }
        fn system32(&self) -> Option<String> {
            Some(r"C:\Windows\System32".into())
        }
    }

    const PS: &str = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
    const SMB: &str = r"C:\Windows\System32\Tasks\DisableUnusedSmb1.ps1";

    fn paths(t: &[PersistenceTarget]) -> Vec<(TargetRole, Option<&str>, TargetResolution)> {
        t.iter()
            .map(|t| (t.role, t.path.as_deref(), t.resolution))
            .collect()
    }

    #[test]
    fn argv_rules() {
        assert_eq!(
            split_args(r#""C:\a b\x.exe" -y "z w""#, true),
            vec![r"C:\a b\x.exe", "-y", "z w"]
        );
        assert_eq!(
            split_args(r#"a\\\"b "c""d" e\f"#, false),
            vec![r#"a\"b"#, r#"c"d"#, r"e\f"]
        );
        assert_eq!(split_args(r#"\\"x y""#, false), vec![r"\x y"]);
        assert_eq!(split_args("  ", false), Vec::<String>::new());
    }

    #[test]
    fn the_smb1_task_names_its_script() {
        let env = Fake::new(&[PS, SMB]);
        let t = task_action(
            &env,
            0,
            "%windir%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
            r#"-ExecutionPolicy Unrestricted -NonInteractive -NoProfile -WindowStyle Hidden -Command "& %windir%\System32\Tasks\DisableUnusedSmb1.ps1 -Scenario Client""#,
        );
        assert_eq!(
            paths(&t),
            vec![
                (
                    TargetRole::Executable,
                    Some(PS),
                    TargetResolution::AsWritten
                ),
                (
                    TargetRole::ArgumentFile,
                    Some(SMB),
                    TargetResolution::AsWritten
                ),
            ]
        );
    }

    #[test]
    fn a_bare_name_resolves_in_system32_only() {
        let env = Fake::new(&[r"C:\Windows\System32\rundll32.exe"]);
        let t = task_action(&env, 2, "rundll32", "");
        assert_eq!(
            paths(&t),
            vec![(
                TargetRole::Executable,
                Some(r"C:\Windows\System32\rundll32.exe"),
                TargetResolution::System32
            )]
        );
        assert_eq!(t[0].action, 2);
        let t = task_action(&env, 0, "evil.exe", "");
        assert_eq!(t[0].resolution, TargetResolution::NotFound);
        assert_eq!(t[0].path, None);
        // Only System32 was ever asked about, never a working directory.
        assert!(
            env.asked
                .borrow()
                .iter()
                .all(|p| p.starts_with(r"C:\Windows\System32\"))
        );
    }

    #[test]
    fn inline_code_names_no_file() {
        let env = Fake::new(&[PS]);
        let t = task_action(&env, 0, PS, "-w hidden -enc SQBFAFgAIAAoAE4AZQB3AC0ATwBi");
        assert_eq!(t.len(), 1);
    }

    #[test]
    fn at_most_four_argument_files() {
        let files: Vec<String> = (0..6).map(|i| format!(r"C:\d\f{i}.ps1")).collect();
        let refs: Vec<&str> = files.iter().map(String::as_str).collect();
        let env = Fake::new(&refs);
        assert_eq!(
            argument_files(&env, &files.join(" ")).len(),
            MAX_ARGUMENT_FILES
        );
    }

    #[test]
    fn remote_paths_are_never_touched() {
        let env = Fake::new(&[]);
        let t = command_line(&env, r"\\attacker\share\m.exe Z:\x\a.ps1 \\h\s\b.ps1");
        assert_eq!(
            paths(&t),
            vec![(
                TargetRole::Executable,
                Some(r"\\attacker\share\m.exe"),
                TargetResolution::AsWritten
            )]
        );
        assert!(env.asked.borrow().is_empty());
        let t = command_line(&env, r"Z:\mapped\m.exe");
        assert_eq!(t[0].path.as_deref(), Some(r"Z:\mapped\m.exe"));
    }

    #[test]
    fn run_key_quoting() {
        let app = r"C:\Program Files\App\app.exe";
        let env = Fake::new(&[app, r"C:\Program.exe"]);
        let t = command_line(&env, &format!(r#""{app}" --tray"#));
        assert_eq!(
            paths(&t),
            vec![(
                TargetRole::Executable,
                Some(app),
                TargetResolution::AsWritten
            )]
        );
        // Unquoted with a space: CreateProcess tries C:\Program.exe first.
        let t = command_line(&env, &format!("{app} --tray"));
        assert_eq!(
            paths(&t),
            vec![(
                TargetRole::Executable,
                Some(r"C:\Program.exe"),
                TargetResolution::UnquotedWithSpaces
            )]
        );
        let env = Fake::new(&[app]);
        let t = command_line(&env, &format!("{app} --tray"));
        assert_eq!(t[0].path.as_deref(), Some(app));
        assert_eq!(t[0].resolution, TargetResolution::UnquotedWithSpaces);
        let t = command_line(&env, "%ProgramFiles%\\App\\app.exe");
        assert_eq!(t[0].resolution, TargetResolution::UnquotedWithSpaces);
    }

    #[test]
    fn rundll32_with_a_dll_argument() {
        let dll = r"C:\Users\U\AppData\Roaming\x.dll";
        let env = Fake::new(&[r"C:\Windows\System32\rundll32.exe", dll]);
        let t = command_line(&env, &format!("rundll32.exe {dll},Start"));
        assert_eq!(t[1].path.as_deref(), Some(dll));
    }

    #[test]
    fn startup_folder_files() {
        let env = Fake::new(&[r"C:\Program Files\App\app.exe"]);
        let t = startup_file(
            &env,
            r"C:\S\App.lnk",
            Some((r"C:\Program Files\App\app.exe", "")),
        );
        assert_eq!(t[0].resolution, TargetResolution::ShortcutTarget);
        let t = startup_file(&env, r"C:\S\run.bat", None);
        assert_eq!(t[0].path.as_deref(), Some(r"C:\S\run.bat"));
    }
}
