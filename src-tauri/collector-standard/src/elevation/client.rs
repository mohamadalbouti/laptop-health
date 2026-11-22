//! The client side of Unlock (ADR 0013 §3-§4, §7). Windows only.
//!
//! 1. Elevated launch only: the helper's location must pass the same
//!    Authz check the helper runs on itself (§6). A helper in a folder a
//!    standard user can write to is never launched.
//! 2. A fresh pipe name from 128 random bits, then the launch. The process
//!    handle stays in hand until the end.
//! 3. Connect, then check BEFORE sending anything: the pipe server is the
//!    launched process, it runs the launched image, and it passes the
//!    signature judgment (or, in a debug build, the development check).
//! 4. The three commands, then `Shutdown`. One connection; no retry.

use super::peer::{self, Accepted, PeerFacts, Reject};
use super::protocol::{
    self, CONNECT_TIMEOUT_SECS, Command, DiskReliability, ProcessFacts, ResponseError, TpmStatus,
};
use super::verify::{self, Side};
use crate::ffi::{self, OsError, launch::Launched, pipe::Pipe};
use std::time::{Duration, Instant};

pub const HELPER_FILE: &str = "lh-elevated.exe";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// `runas`: the UAC prompt, then an elevated helper.
    Elevated,
    /// A plain child process, without elevation. Its answers are all
    /// `needs_admin`; it exists so the whole path can be tested without a
    /// UAC prompt. Debug builds only.
    #[cfg(debug_assertions)]
    Direct,
}

/// What the helper answered.
#[derive(Clone, Debug, PartialEq)]
pub struct Unlocked {
    pub helper: Accepted,
    pub disks: DiskReliability,
    pub tpm: TpmStatus,
    pub processes: ProcessFacts,
}

#[derive(Debug, PartialEq)]
pub enum UnlockError {
    /// This program's own path could not be read.
    NoOwnImage,
    /// The helper's location is unsafe to launch elevated (§6).
    Location(super::location::Unsafe),
    /// The user declined the UAC prompt.
    Declined,
    Launch(String),
    /// The helper ended before the pipe opened; its exit code.
    HelperExited(u32),
    /// No pipe within the connect timeout.
    NoPipe,
    /// The pipe refused this user: the helper runs under another account
    /// (an administrator's credentials were typed at the UAC prompt). Not
    /// supported in this version (ADR 0013 §3).
    DifferentUser,
    /// The helper is not the expected one.
    Rejected(Reject),
    /// The helper refused or broke the exchange; its exit code if it ended.
    Protocol(ResponseError, Option<u32>),
}

impl std::fmt::Display for UnlockError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UnlockError::NoOwnImage => write!(f, "own image path unreadable"),
            UnlockError::Location(u) => write!(f, "helper location refused: {u:?}"),
            UnlockError::Declined => write!(f, "declined at the UAC prompt"),
            UnlockError::Launch(e) => write!(f, "launch failed: {e}"),
            UnlockError::HelperExited(c) => write!(f, "helper exited with code {c}"),
            UnlockError::NoPipe => write!(f, "the helper's pipe did not appear"),
            UnlockError::DifferentUser => write!(
                f,
                "different_user: the helper runs under another account (not supported)"
            ),
            UnlockError::Rejected(r) => write!(f, "helper rejected: {r}"),
            UnlockError::Protocol(e, code) => {
                write!(f, "protocol error {e:?}, helper exit code {code:?}")
            }
        }
    }
}

/// Launch the helper next to this program and ask it everything.
pub fn unlock(mode: Mode) -> Result<Unlocked, UnlockError> {
    let own = verify::own_image().ok_or(UnlockError::NoOwnImage)?;
    let dir = verify::folder_of(&own).ok_or(UnlockError::NoOwnImage)?;
    let helper = format!(r"{}\{HELPER_FILE}", dir.trim_end_matches('\\'));
    let random = ffi::hash::random16().ok_or(UnlockError::Launch("no random bytes".into()))?;
    let name = protocol::pipe_name(random);
    let launched = match mode {
        Mode::Elevated => {
            ffi::authz::check_location(&helper).map_err(UnlockError::Location)?;
            ffi::launch::run_elevated(&helper, &name).map_err(|e| match e {
                ffi::launch::LaunchError::Declined => UnlockError::Declined,
                other => UnlockError::Launch(format!("{other:?}")),
            })?
        }
        #[cfg(debug_assertions)]
        Mode::Direct => {
            let child = std::process::Command::new(&helper)
                .args(["--pipe", &name])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .spawn()
                .map_err(|e| UnlockError::Launch(e.to_string()))?;
            Launched::adopt(child)
        }
    };
    session(&launched, &helper, &name, &own)
}

/// Open the pipe, waiting for the helper to create it.
fn connect(name: &str, launched: &Launched) -> Result<Pipe, UnlockError> {
    let end = Instant::now() + Duration::from_secs(CONNECT_TIMEOUT_SECS);
    loop {
        match Pipe::open(name) {
            Ok(p) => return Ok(p),
            Err(OsError::AccessDenied) => return Err(UnlockError::DifferentUser),
            Err(_) => {}
        }
        if let Some(code) = launched.wait(0) {
            return Err(UnlockError::HelperExited(code));
        }
        if Instant::now() >= end {
            return Err(UnlockError::NoPipe);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Everything after the launch, for a helper already started. Public so
/// the integration tests can point it at a pipe the launched process does
/// not own.
pub fn session(
    launched: &Launched,
    helper_image: &str,
    name: &str,
    own_image: &str,
) -> Result<Unlocked, UnlockError> {
    let pipe = connect(name, launched)?;
    let server = pipe
        .server_pid()
        .ok_or(UnlockError::Rejected(Reject::NoPeerPid))?;
    // The launched handle names the image; a pipe owned by anyone else is
    // refused before its image is even looked at.
    let image = if server == launched.pid() {
        launched
            .image_path()
            .ok()
            .and_then(|p| crate::parse::win32_path(&p))
    } else {
        None
    };
    let facts = PeerFacts {
        pid: server,
        signer: image
            .as_deref()
            .map(ffi::signer::embedded_signer)
            .unwrap_or_default(),
        image,
    };
    peer::check_launched(launched.pid(), helper_image, &facts).map_err(UnlockError::Rejected)?;
    let accepted = verify::judge(Side::Client, own_image, &facts).map_err(UnlockError::Rejected)?;

    let fail = |e: ResponseError| UnlockError::Protocol(e, launched.wait(2000));
    let disks: DiskReliability = call(&pipe, Command::GetDiskReliability).map_err(fail)?;
    let tpm: TpmStatus = call(&pipe, Command::GetTpmStatus).map_err(fail)?;
    let processes: ProcessFacts = call(&pipe, Command::GetProcessFacts).map_err(fail)?;
    let _ = protocol::write_request(&mut &pipe, Command::Shutdown);
    drop(pipe);
    let _ = launched.wait(5000);
    Ok(Unlocked {
        helper: accepted,
        disks,
        tpm,
        processes,
    })
}

fn call<T: serde::de::DeserializeOwned>(pipe: &Pipe, c: Command) -> Result<T, ResponseError> {
    protocol::write_request(&mut &*pipe, c).map_err(|_| ResponseError::Io)?;
    let body = protocol::read_response(&mut &*pipe)?;
    protocol::parse_reply(&body)
}
