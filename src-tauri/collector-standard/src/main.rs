//! lh-collect: run the standard collector once and write the snapshot JSON.
//!
//!   lh-collect [--out FILE] [--sample-seconds N] [--compact]
//!
//! Without --out the JSON goes to stdout. The snapshot contains raw paths
//! and addresses from this machine: it is for local analysis and must not
//! be committed (fixtures go through tools/sanitize-fixture.ts).
//!
//! Never elevates itself and never needs elevation (ADR 0002, 0011).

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
                "lh-collect: {msg}\nusage: lh-collect [--out FILE] [--sample-seconds 1-60] [--compact]"
            );
            return std::process::ExitCode::from(2);
        }
    };

    let cfg = lh_collector::collect::Config {
        sample_window: std::time::Duration::from_secs(args.sample_seconds),
        ..Default::default()
    };
    let started = std::time::Instant::now();
    let snapshot = lh_collector::collect::collect(
        std::sync::Arc::new(lh_collector::sources::WindowsSources::new()),
        &cfg,
    );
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
}

impl Args {
    /// Strict parsing: unknown flags and out-of-range values are errors.
    fn parse(mut it: impl Iterator<Item = String>) -> Result<Self, String> {
        let mut a = Args {
            out: None,
            sample_seconds: 10,
            compact: false,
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
                compact: false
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
    }
}
