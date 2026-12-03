//! Real processes, real pipes, no elevation (ADR 0013, acceptance
//! criteria). The helper runs here without elevation: it then answers
//! `needs_admin` and grants nothing, which is what makes these tests
//! possible without a UAC prompt (ADR 0013 §9).
//!
//! What runs in which profile:
//! - every test except `lh_unlock_direct_*` runs in debug and release;
//! - `lh_unlock_direct_*` needs the debug-only development peer check;
//! - `tests/release.rs` runs only on a release build.

#![cfg(windows)]
#![forbid(unsafe_code)]

use lh_collector::elevation::client::{self, UnlockError};
use lh_collector::elevation::peer::Reject;
use lh_collector::elevation::protocol::{self, exit};
use lh_collector::ffi::{self, launch::Launched, pipe::Pipe};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const HELPER: &str = env!("CARGO_BIN_EXE_lh-elevated");

/// Every other test here depends on this. Elevated, the helper refuses
/// the user-writable target folder (ADR 0009) and all of them fail with
/// exit code 4. CI runs this file through `tools/run-deelevated.ps1`.
#[test]
fn these_tests_run_without_elevation() {
    assert!(
        !ffi::token::is_elevated(),
        "run these tests without elevation (ADR 0013 §9); CI uses tools/run-deelevated.ps1"
    );
}

fn fresh_name() -> String {
    protocol::pipe_name(ffi::hash::random16().expect("rng"))
}

fn helper(args: &[&str]) -> std::process::Child {
    Command::new(HELPER)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn lh-elevated")
}

/// Wait for the exit code, failing the test after `secs`.
fn exit_code(child: &mut std::process::Child, secs: u64) -> i32 {
    let end = Instant::now() + Duration::from_secs(secs);
    loop {
        if let Some(s) = child.try_wait().expect("try_wait") {
            return s.code().expect("exit code");
        }
        if Instant::now() > end {
            let _ = child.kill();
            panic!("lh-elevated still running after {secs} s");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn open_with_retry(name: &str) -> Pipe {
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(p) = Pipe::open(name) {
            return p;
        }
        assert!(Instant::now() < end, "pipe {name} never appeared");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_malformed_name_or_an_extra_argument_exits_at_once() {
    let good = fresh_name();
    for args in [
        vec![],
        vec!["--pipe"],
        vec!["--pipe", "lh-elevated-xyz"],
        vec!["--pipe", r"\\.\pipe\x"],
        vec!["--pipe", &good, "--extra"],
        vec!["--pipe", &good, ""],
        vec!["--PIPE", &good],
        vec![&good],
    ] {
        let mut c = helper(&args);
        assert_eq!(exit_code(&mut c, 10), i32::from(exit::BAD_ARGS), "{args:?}");
        let mut err = String::new();
        use std::io::Read;
        c.stderr.take().unwrap().read_to_string(&mut err).unwrap();
        assert!(err.contains("without a valid --pipe name"), "{err}");
    }
    // Nothing was created under the good name.
    assert!(Pipe::open(&good).is_err());
}

#[test]
fn a_name_that_already_exists_is_refused() {
    let name = fresh_name();
    let squatter = Pipe::create(&name).expect("squat the name first");
    let mut c = helper(&["--pipe", &name]);
    assert_eq!(exit_code(&mut c, 10), i32::from(exit::PIPE));
    drop(squatter);
}

/// The acceptance test for "a client that fails the check": this test
/// binary lives in target\<profile>\deps, is unsigned and is not on the
/// development list. The helper must close the pipe without reading or
/// answering anything.
#[test]
fn a_client_that_fails_the_check_is_refused_before_any_request() {
    let name = fresh_name();
    let mut c = helper(&["--pipe", &name]);
    let pipe = open_with_retry(&name);
    // A well-formed request, which must never be answered.
    let _ = protocol::write_request(&mut &pipe, protocol::Command::GetTpmStatus);
    assert_eq!(exit_code(&mut c, 10), i32::from(exit::CLIENT_REJECTED));
    assert!(
        protocol::read_response(&mut &pipe).is_err(),
        "a rejected client got an answer"
    );
    let mut err = String::new();
    use std::io::Read;
    c.stderr.take().unwrap().read_to_string(&mut err).unwrap();
    assert!(err.contains("client rejected"), "{err}");
}

#[test]
fn no_client_within_ten_seconds_ends_the_helper() {
    let name = fresh_name();
    let t = Instant::now();
    let mut c = helper(&["--pipe", &name]);
    assert_eq!(exit_code(&mut c, 20), i32::from(exit::NO_CLIENT));
    let took = t.elapsed();
    assert!(
        took >= Duration::from_secs(9) && took < Duration::from_secs(20),
        "{took:?}"
    );
}

/// The client refuses a pipe server that is not the process it launched:
/// here the launched process is a real helper on another name, and the
/// pipe it is told to use belongs to an impostor (this test process).
#[test]
fn the_client_refuses_a_helper_it_did_not_launch() {
    let impostor_name = fresh_name();
    let impostor = Pipe::create(&impostor_name).expect("impostor pipe");
    let server = std::thread::spawn(move || {
        let _ = impostor.accept();
        // Hold the connection until the client has looked and left.
        let mut b = [0u8; 1];
        use std::io::Read;
        let _ = (&impostor).read(&mut b);
    });
    let launched = Launched::adopt(helper(&["--pipe", &fresh_name()]));
    let own = std::env::current_exe().unwrap();
    let r = client::session(&launched, HELPER, &impostor_name, &own.to_string_lossy());
    match r {
        Err(UnlockError::Rejected(Reject::NotLaunchedProcess {
            launched: l,
            server: s,
        })) => {
            assert_eq!(l, launched.pid());
            assert_eq!(s, std::process::id());
        }
        other => panic!("{other:?}"),
    }
    server.join().unwrap();
    // The real helper never got a client.
    assert_eq!(launched.wait(20_000), Some(u32::from(exit::NO_CLIENT)));
}

/// The full positive path without elevation: lh-unlock starts the helper
/// directly, both pass the development check, the three commands answer
/// and Shutdown ends the helper. Debug builds only (the development check
/// does not exist in release, see tests/release.rs).
#[cfg(debug_assertions)]
#[test]
fn lh_unlock_direct_completes_the_whole_exchange() {
    let unlock = env!("CARGO_BIN_EXE_lh-unlock");
    let out = Command::new(unlock)
        .arg("--direct")
        .output()
        .expect("run lh-unlock");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "lh-unlock failed: {stderr}");
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("JSON");
    let helper = v["helper"].as_str().unwrap();
    assert!(helper.starts_with("debug build, file sha256 "), "{helper}");
    assert_eq!(helper.len(), "debug build, file sha256 ".len() + 64);
    // Not elevated: every answer says so, none says "absent".
    for k in ["disks", "tpm", "processes"] {
        assert_eq!(v[k]["status"], "needs_admin", "{k}");
        assert_eq!(v[k]["reason"], "access_denied", "{k}");
    }
    assert_eq!(v["tpm"]["present"], serde_json::Value::Null);
    assert_eq!(v["processes"]["processes"], serde_json::json!([]));
}

#[cfg(debug_assertions)]
#[test]
fn lh_unlock_direct_takes_no_other_argument() {
    let unlock = env!("CARGO_BIN_EXE_lh-unlock");
    for args in [vec!["--direct", "x"], vec!["--pipe", "x"], vec!["-d"]] {
        let s = Command::new(unlock).args(&args).output().unwrap().status;
        assert_eq!(s.code(), Some(2), "{args:?}");
    }
}
