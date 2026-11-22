//! lh-collect: run the standard collector once and write the snapshot JSON.
//!
//!   lh-collect [--out FILE] [--sample-seconds N] [--compact] [--unlock]
//!
//! Without --out the JSON goes to stdout. The snapshot contains raw paths
//! and addresses from this machine: it is for local analysis and must not
//! be committed (fixtures go through tools/sanitize-fixture.ts).
//!
//! Never elevates itself and never needs elevation (ADR 0002, 0011).
//! `--unlock` launches lh-elevated from this program's folder (a UAC
//! prompt), verifies it and merges its answers (ADR 0013 §8). Declined or
//! refused: the snapshot is the same as without it, and stderr says why.

#![forbid(unsafe_code)]

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    // First statement, before anything can load a DLL (ADR 0009).
    // Static imports are covered by /DEPENDENTLOADFLAG (build.rs).
    if !lh_collector::ffi::dll::restrict_dll_search() {
        eprintln!("lh-collect: SetDefaultDllDirectories failed; refusing to continue");
        return std::process::ExitCode::from(3);
    }

    let args = match Args::parse(std::env::args().skip(1)) {
        Ok(a) => a,
        Err(msg) => {
            eprintln!(
                "lh-collect: {msg}\nusage: lh-collect [--out FILE] [--sample-seconds 1-60] [--compact] [--unlock]"
            );
            return std::process::ExitCode::from(2);
        }
    };

    let cfg = lh_collector::collect::Config {
        sample_window: std::time::Duration::from_secs(args.sample_seconds),
        ..Default::default()
    };
    let started = std::time::Instant::now();
    let helper: Option<std::sync::Arc<dyn lh_collector::collect::ElevatedSource>> = if args.unlock {
        Some(std::sync::Arc::new(Helper))
    } else {
        None
    };
    let snapshot = lh_collector::collect::collect_with(
        std::sync::Arc::new(lh_collector::sources::WindowsSources::new()),
        helper,
        &cfg,
    );
    if args.unlock {
        report_coverage(&snapshot);
    }
    let json = if args.compact {
        serde_json::to_string(&snapshot)
    } else {
        serde_json::to_string_pretty(&snapshot)
    };
    let Ok(json) = json else {
        eprintln!("lh-collect: serialization failed");
        return std::process::ExitCode::from(1);
    };
    match &args.out {
        Some(path) => {
            if let Err(e) = std::fs::write(path, format!("{json}\n")) {
                eprintln!("lh-collect: cannot write {path}: {e}");
                return std::process::ExitCode::from(1);
            }
            eprintln!(
                "lh-collect: wrote {path} in {:.1} s",
                started.elapsed().as_secs_f64()
            );
        }
        None => {
            use std::io::Write;
            let mut out = std::io::stdout().lock();
            if writeln!(out, "{json}").is_err() {
                return std::process::ExitCode::from(1);
            }
        }
    }
    std::process::ExitCode::SUCCESS
}

/// The helper as the collector's elevated source.
#[cfg(windows)]
struct Helper;

#[cfg(windows)]
impl lh_collector::collect::ElevatedSource for Helper {
    fn unlock(&self) -> Option<lh_collector::collect::ElevatedFacts> {
        use lh_collector::elevation::{client, verify};
        match client::unlock(client::Mode::Elevated) {
            Ok(u) => {
                eprintln!(
                    "lh-collect: helper accepted ({})",
                    verify::describe(&u.helper)
                );
                eprintln!(
                    "lh-collect: helper answered: disks {:?} with {} counter rows, tpm {:?}, processes {:?} with {} rows",
                    u.disks.status,
                    u.disks.disks.len(),
                    u.tpm.status,
                    u.processes.status,
                    u.processes.processes.len(),
                );
                Some(lh_collector::collect::ElevatedFacts {
                    disks: u.disks,
                    tpm: u.tpm,
                    processes: u.processes,
                })
            }
            Err(e) => {
                eprintln!("lh-collect: unlock failed: {e}");
                None
            }
        }
    }
}

/// What the Unlock run measured, counts only (no names, no paths): process
/// coverage for ADR 0013 §5 (SeDebugPrivilege only above 10% blocked), the
/// CPU totals withheld by the 2% guard, and how many disks got counters.
#[cfg(windows)]
fn report_coverage(s: &lh_collector::model::Snapshot) {
    let c = lh_collector::elevation::merge::summary(&s.sample.processes.value, &s.disks.value);
    let pct = if c.processes == 0 {
        0.0
    } else {
        c.blocked as f64 * 100.0 / c.processes as f64
    };
    eprintln!(
        "lh-collect: processes {}: opened {}, opened by helper {}, still blocked {} ({pct:.1}%), gone {}",
        c.processes, c.opened, c.by_helper, c.blocked, c.gone,
    );
    eprintln!(
        "lh-collect: CPU total withheld (answer later than 2% of the lifetime): {} of {} opened by helper",
        c.cpu_withheld, c.by_helper,
    );
    eprintln!(
        "lh-collect: disks {}: reliability counters joined {}",
        c.disks, c.disks_joined,
    );
}

#[cfg(not(windows))]
fn main() {
    eprintln!("lh-collect runs on Windows only");
    std::process::exit(2);
}

#[derive(Debug, PartialEq)]
struct Args {
    out: Option<String>,
    sample_seconds: u64,
    compact: bool,
    unlock: bool,
}

impl Args {
    /// Strict parsing: unknown flags and out-of-range values are errors.
    fn parse(mut it: impl Iterator<Item = String>) -> Result<Self, String> {
        let mut a = Args {
            out: None,
            sample_seconds: 10,
            compact: false,
            unlock: false,
        };
        while let Some(arg) = it.next() {
            match arg.as_str() {
                "--out" => a.out = Some(it.next().ok_or("--out needs a file")?),
                "--sample-seconds" => {
                    let v = it.next().ok_or("--sample-seconds needs a value")?;
                    a.sample_seconds = v
                        .parse()
                        .ok()
                        .filter(|n| (1..=60).contains(n))
                        .ok_or("--sample-seconds must be 1-60")?;
                }
                "--compact" => a.compact = true,
                "--unlock" => a.unlock = true,
                other => return Err(format!("unknown argument {other:?}")),
            }
        }
        Ok(a)
    }
}

#[cfg(test)]
mod tests {
    use super::Args;

    fn p(v: &[&str]) -> Result<Args, String> {
        Args::parse(v.iter().map(|s| (*s).to_owned()))
    }

    #[test]
    fn args() {
        assert_eq!(
            p(&[]).unwrap(),
            Args {
                out: None,
                sample_seconds: 10,
                compact: false,
                unlock: false,
            }
        );
        assert_eq!(
            p(&["--out", "x.json", "--sample-seconds", "3", "--compact"])
                .unwrap()
                .sample_seconds,
            3
        );
        assert!(p(&["--sample-seconds", "0"]).is_err());
        assert!(p(&["--sample-seconds", "61"]).is_err());
        assert!(p(&["--out"]).is_err());
        assert!(p(&["--elevate"]).is_err());
        assert!(p(&["--unlock"]).unwrap().unlock);
        assert!(p(&["--unlock=yes"]).is_err());
    }
}
