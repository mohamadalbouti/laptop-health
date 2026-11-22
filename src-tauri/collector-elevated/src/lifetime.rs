//! The helper's watchdog (ADR 0013 §7): started before the pipe exists,
//! it ends the process 30 seconds after start whatever its state, and
//! after 10 seconds if no client has connected.

#![forbid(unsafe_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const TICK: Duration = Duration::from_millis(50);

/// Watch until a limit passes, then call `expire` with the exit code. In
/// the helper `expire` is `process::exit` and never returns.
pub fn watch(
    started: Instant,
    connect: Duration,
    life: Duration,
    connected: &AtomicBool,
    expire: impl FnOnce(u8),
) {
    use lh_collector::elevation::protocol::exit;
    loop {
        let elapsed = started.elapsed();
        if elapsed >= life {
            return expire(exit::LIFETIME);
        }
        if elapsed >= connect && !connected.load(Ordering::SeqCst) {
            return expire(exit::NO_CLIENT);
        }
        std::thread::sleep(TICK);
    }
}

/// Start the watchdog thread for the real helper.
pub fn spawn(started: Instant, connected: Arc<AtomicBool>) -> bool {
    use lh_collector::elevation::protocol::{CONNECT_TIMEOUT_SECS, HELPER_LIFETIME_SECS};
    std::thread::Builder::new()
        .name("lh-elevated-watchdog".into())
        .spawn(move || {
            watch(
                started,
                Duration::from_secs(CONNECT_TIMEOUT_SECS),
                Duration::from_secs(HELPER_LIFETIME_SECS),
                &connected,
                |code| std::process::exit(i32::from(code)),
            );
        })
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use lh_collector::elevation::protocol::exit;

    fn run(connected: bool) -> (u8, Duration) {
        let flag = AtomicBool::new(connected);
        let t = Instant::now();
        let mut code = None;
        watch(
            t,
            Duration::from_millis(200),
            Duration::from_millis(600),
            &flag,
            |c| code = Some(c),
        );
        (code.unwrap(), t.elapsed())
    }

    #[test]
    fn no_client_ends_at_the_connect_limit() {
        let (code, took) = run(false);
        assert_eq!(code, exit::NO_CLIENT);
        assert!(took < Duration::from_millis(600), "{took:?}");
    }

    #[test]
    fn a_connected_helper_still_ends_at_its_lifetime() {
        let (code, took) = run(true);
        assert_eq!(code, exit::LIFETIME);
        assert!(took >= Duration::from_millis(600));
    }

    #[test]
    fn the_limits_are_the_adr_values() {
        use lh_collector::elevation::protocol::{CONNECT_TIMEOUT_SECS, HELPER_LIFETIME_SECS};
        assert_eq!((CONNECT_TIMEOUT_SECS, HELPER_LIFETIME_SECS), (10, 30));
    }
}
