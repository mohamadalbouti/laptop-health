//! lh-unlock: development client for lh-elevated (ADR 0013 §8). Launches
//! the helper that sits next to it, verifies it, asks the three commands
//! and prints the answers as JSON. Not packaged in phase 6.
//!
//!   lh-unlock            runas: UAC prompt, elevated helper
//!   lh-unlock --direct   debug builds only: helper started without
//!                        elevation; every answer is needs_admin
//!
//! The output holds paths from this machine: for local inspection only.

#![forbid(unsafe_code)]

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    use lh_collector::elevation::client::{self, Mode};
    use lh_collector::elevation::verify;
    use std::io::Write;
    use std::process::ExitCode;

    if !lh_collector::ffi::dll::restrict_dll_search() {
        return ExitCode::from(3);
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mode = match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => Mode::Elevated,
        #[cfg(debug_assertions)]
        ["--direct"] => Mode::Direct,
        _ => {
            eprintln!(
                "usage: lh-unlock{}",
                if cfg!(debug_assertions) {
                    " [--direct]"
                } else {
                    ""
                }
            );
            return ExitCode::from(2);
        }
    };
    match client::unlock(mode) {
        Ok(u) => {
            let out = serde_json::json!({
                "helper": verify::describe(&u.helper),
                "disks": u.disks,
                "tpm": u.tpm,
                "processes": u.processes,
            });
            let text = serde_json::to_string_pretty(&out).unwrap_or_default();
            if writeln!(std::io::stdout().lock(), "{text}").is_err() {
                return ExitCode::from(1);
            }
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("lh-unlock: {e}");
            ExitCode::from(1)
        }
    }
}

#[cfg(not(windows))]
fn main() {
    std::process::exit(2);
}
