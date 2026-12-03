//! lh-elevated: the one-shot elevated helper (ADR 0002, ADR 0013).
//!
//!   lh-elevated --pipe lh-elevated-<32 hex>
//!
//! Order, each step before the next:
//! 1. SetDefaultDllDirectories (static imports: /DEPENDENTLOADFLAG, build.rs);
//! 2. elevated: refuse to run from a location a standard user can write
//!    to (Authz, ADR 0013 §6), before anything else is looked at;
//! 3. the one argument, validated literally; anything else exits;
//! 4. the watchdog: 10 s to get a client, 30 s of life in all;
//! 5. the pipe (first instance, user-only ACL, no remote clients);
//! 6. the client: pid, handle kept, image path, judgment, before reading
//!    a single byte from it;
//! 7. commands from the fixed enum until Shutdown, a protocol error or
//!    the client leaving.
//!
//! Read-only. No log file, no registry key, no setting: the exit code is
//! all it says (`protocol::exit`), plus a line on stderr when a console
//! happens to be attached.

#![forbid(unsafe_code)]

mod commands;
mod lifetime;

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    use std::process::ExitCode;
    // First statement, before anything can load a DLL (ADR 0009).
    if !lh_collector::ffi::dll::restrict_dll_search() {
        return ExitCode::from(lh_collector::elevation::protocol::exit::DLL_SEARCH);
    }
    ExitCode::from(run())
}

#[cfg(windows)]
fn run() -> u8 {
    use lh_collector::elevation::protocol::{self, exit};
    use lh_collector::elevation::verify::{self, Side};
    use lh_collector::ffi::{self, pipe::Pipe};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    let started = std::time::Instant::now();
    let Some(own) = verify::own_image() else {
        eprintln!("lh-elevated: cannot read its own path.");
        return exit::INTERNAL;
    };
    // Elevated, or at high integrity (ADR 0018 §1): the location guard
    // applies. An unreadable token counts as elevated.
    let elevated = ffi::token::elevation() != Some(false);
    if elevated {
        if let Err(why) = ffi::authz::check_location(&own) {
            eprintln!(
                "lh-elevated: refusing to run elevated from a location a standard user can change ({why:?}). Install it under Program Files."
            );
            return exit::WRITABLE_LOCATION;
        }
    }
    // Only now the caller's input. The text never repeats the arguments.
    let Some(name) = protocol::parse_helper_args(
        std::env::args_os()
            .skip(1)
            .map(|a| a.to_string_lossy().into_owned()),
    ) else {
        eprintln!(
            "lh-elevated: started without a valid --pipe name. SpecFit starts this program itself."
        );
        return exit::BAD_ARGS;
    };

    let connected = Arc::new(AtomicBool::new(false));
    if !lifetime::spawn(started, Arc::clone(&connected)) {
        return exit::INTERNAL;
    }

    let pipe = match Pipe::create(&name) {
        Ok(p) => p,
        Err(_) => return exit::PIPE,
    };
    if pipe.accept().is_err() {
        return exit::NO_CLIENT;
    }
    connected.store(true, Ordering::SeqCst);

    // Who connected, before a byte of theirs is read. `_handle` keeps the
    // client's pid from being reused while it is judged and served.
    let Some(pid) = pipe.client_pid() else {
        return exit::CLIENT_REJECTED;
    };
    let (_handle, facts) = match verify::open_peer(
        pid,
        Some((&own, &lh_collector::elevation::peer::CLIENT_NAMES)),
    ) {
        Ok(v) => v,
        Err(why) => {
            eprintln!("lh-elevated: client rejected: {why}");
            return exit::CLIENT_REJECTED;
        }
    };
    if let Err(why) = verify::judge(Side::Helper, &own, &facts) {
        eprintln!("lh-elevated: client rejected: {why}");
        return exit::CLIENT_REJECTED;
    }

    serve(&pipe, elevated)
}

#[cfg(windows)]
fn serve(pipe: &lh_collector::ffi::pipe::Pipe, elevated: bool) -> u8 {
    use lh_collector::elevation::protocol::{self, Command, ERROR_RESPONSE, RequestError, exit};
    loop {
        match protocol::read_request(&mut &*pipe) {
            Ok(Command::Shutdown) => return exit::OK,
            Ok(c) => {
                let json = commands::respond(c, elevated);
                if protocol::write_response(&mut &*pipe, &json).is_err() {
                    return exit::DISCONNECTED;
                }
            }
            Err(RequestError::Disconnected) => return exit::DISCONNECTED,
            Err(_) => {
                let _ = protocol::write_response(&mut &*pipe, ERROR_RESPONSE);
                return exit::PROTOCOL;
            }
        }
    }
}

#[cfg(not(windows))]
fn main() {
    std::process::exit(2);
}
