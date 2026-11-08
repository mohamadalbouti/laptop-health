//! Stage runner with a hard deadline per stage (ADR 0011 §3).
//!
//! A damaged WMI repository can hang a query for thirty seconds or for
//! ever, and the machines that need a diagnostic tool most are exactly
//! those. So every stage runs on its own worker thread and the caller
//! waits with `recv_timeout`. When the budget expires the result is
//! discarded, the stage is reported `timeout`, its fields become
//! `unavailable/timeout`, and collection goes on.
//!
//! Two layers: the stage receives an inner `Deadline` (90% of the budget)
//! to pass to sources with a native timeout (WMI `Next`, a child process
//! wait), so they usually give up cleanly first; the watchdog is the
//! guarantee for sources without one (COM calls, DXGI).
//!
//! A Windows thread blocked in a COM call cannot be killed safely, so an
//! expired worker is abandoned. It holds read-only handles and is gone when
//! the process exits (accepted and documented in ADR 0011).
//!
//! A panic inside a stage drops the sender: the stage is `failed`, the
//! rest of the snapshot is unaffected.

#![forbid(unsafe_code)]

use crate::model::{StageStatus, StageTiming};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

/// The moment a source must give up by.
#[derive(Clone, Copy, Debug)]
pub struct Deadline {
    end: Instant,
}

impl Deadline {
    pub fn after(d: Duration) -> Self {
        let now = Instant::now();
        // Saturate instead of panicking on an absurd duration.
        let end = now
            .checked_add(d)
            .unwrap_or_else(|| now + Duration::from_secs(86_400 * 365));
        Self { end }
    }

    pub fn remaining(&self) -> Duration {
        self.end.saturating_duration_since(Instant::now())
    }

    pub fn expired(&self) -> bool {
        self.remaining().is_zero()
    }

    /// Remaining time in ms, clamped for Win32 APIs that take an i32/u32.
    pub fn remaining_ms(&self) -> u32 {
        u32::try_from(self.remaining().as_millis())
            .unwrap_or(u32::MAX)
            .min(i32::MAX as u32)
    }
}

/// What a finished (or abandoned) stage produced.
pub struct StageResult<T> {
    /// `None` when the stage timed out or failed: the caller then reports
    /// every field of the stage as unavailable.
    pub value: Option<T>,
    pub timing: StageTiming,
}

impl<T> StageResult<T> {
    pub fn status(&self) -> StageStatus {
        self.timing.status
    }
}

/// A stage that has been started and not yet joined.
pub struct Pending<T> {
    name: &'static str,
    start: Instant,
    budget: Duration,
    /// The worker sends its value, status and its own elapsed time, so a
    /// stage joined after a slower sibling still reports its real duration,
    /// not the time until it was collected.
    rx: Option<mpsc::Receiver<(T, StageStatus, Duration)>>,
}

/// Start `f` on a worker thread with `budget` as its hard limit.
/// `f` returns its value and whether every source inside it answered
/// (`Ok`) or only some (`Partial`).
pub fn spawn<T, F>(name: &'static str, budget: Duration, f: F) -> Pending<T>
where
    T: Send + 'static,
    F: FnOnce(&Deadline) -> (T, StageStatus) + Send + 'static,
{
    let start = Instant::now();
    let inner = Deadline::after(budget.mul_f64(0.9));
    let (tx, rx) = mpsc::sync_channel(1);
    let spawned = thread::Builder::new()
        .name(format!("lh-stage-{name}"))
        .spawn(move || {
            let (value, status) = f(&inner);
            // The receiver may be gone (timed out); nothing to do then.
            let _ = tx.send((value, status, start.elapsed()));
        });
    Pending {
        name,
        start,
        budget,
        rx: spawned.ok().map(|_| rx),
    }
}

impl<T> Pending<T> {
    /// Wait for the stage, but never past its budget.
    pub fn join(self) -> StageResult<T> {
        let (value, status, took) = match &self.rx {
            None => (None, StageStatus::Failed, None),
            Some(rx) => {
                let left = self.budget.saturating_sub(self.start.elapsed());
                match rx.recv_timeout(left) {
                    Ok((v, st, took)) => (Some(v), st, Some(took)),
                    Err(mpsc::RecvTimeoutError::Timeout) => (None, StageStatus::Timeout, None),
                    Err(mpsc::RecvTimeoutError::Disconnected) => (None, StageStatus::Failed, None),
                }
            }
        };
        let took = took.unwrap_or_else(|| self.start.elapsed());
        let ms = (took.as_secs_f64() * 1000.0 * 10.0).round() / 10.0;
        StageResult {
            value,
            timing: StageTiming {
                stage: self.name.to_owned(),
                ms,
                status,
            },
        }
    }
}

/// Run one stage and wait for it.
pub fn run<T, F>(name: &'static str, budget: Duration, f: F) -> StageResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Deadline) -> (T, StageStatus) + Send + 'static,
{
    spawn(name, budget, f).join()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fast_stage_returns_its_value() {
        let r = run("fast", Duration::from_secs(5), |_| (42, StageStatus::Ok));
        assert_eq!(r.value, Some(42));
        assert_eq!(r.status(), StageStatus::Ok);
        assert_eq!(r.timing.stage, "fast");
    }

    #[test]
    fn a_hung_stage_is_abandoned_at_its_budget() {
        let t = Instant::now();
        let r = run("hung", Duration::from_millis(200), |_| {
            thread::sleep(Duration::from_secs(30)); // a WMI query that never returns
            (1, StageStatus::Ok)
        });
        assert_eq!(r.value, None);
        assert_eq!(r.status(), StageStatus::Timeout);
        assert!(
            t.elapsed() < Duration::from_secs(5),
            "waited {:?}",
            t.elapsed()
        );
        assert!(r.timing.ms >= 150.0);
    }

    #[test]
    fn a_stage_joined_late_reports_its_own_duration() {
        // Parallel stages are joined one after another; a fast stage joined
        // after a slow sibling must not inherit the sibling's time. The
        // margins are seconds wide so machine load cannot flip the result.
        let (done_tx, done_rx) = mpsc::channel();
        let p = spawn("fast", Duration::from_secs(30), move |_| {
            let _ = done_tx.send(());
            (1, StageStatus::Ok)
        });
        done_rx.recv().unwrap();
        thread::sleep(Duration::from_millis(1500));
        let r = p.join();
        assert_eq!(r.value, Some(1));
        assert!(
            r.timing.ms < 1000.0,
            "reported {} ms for an instant stage",
            r.timing.ms
        );
    }

    #[test]
    fn a_panicking_stage_is_failed_not_fatal() {
        let r: StageResult<i32> = run("boom", Duration::from_secs(5), |_| {
            panic!("source exploded")
        });
        assert_eq!(r.value, None);
        assert_eq!(r.status(), StageStatus::Failed);
    }

    #[test]
    fn the_inner_deadline_is_shorter_than_the_budget() {
        let r = run("inner", Duration::from_millis(1000), |d| {
            (d.remaining(), StageStatus::Ok)
        });
        let inner = r.value.expect("value");
        assert!(
            inner <= Duration::from_millis(900) && inner > Duration::from_millis(500),
            "{inner:?}"
        );
    }

    #[test]
    fn stages_run_in_parallel() {
        // Each stage waits for the other: sequential execution would
        // deadlock until the budget, so success proves concurrency without
        // a timing threshold that depends on machine load.
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let (b1, b2) = (barrier.clone(), barrier);
        let a = spawn("a", Duration::from_secs(60), move |_| {
            b1.wait();
            (1, StageStatus::Ok)
        });
        let b = spawn("b", Duration::from_secs(60), move |_| {
            b2.wait();
            (2, StageStatus::Ok)
        });
        assert_eq!((a.join().value, b.join().value), (Some(1), Some(2)));
    }

    #[test]
    fn deadline_ms_is_clamped() {
        assert!(
            Deadline::after(Duration::from_secs(u64::MAX / 4)).remaining_ms() <= i32::MAX as u32
        );
        assert_eq!(Deadline::after(Duration::ZERO).remaining_ms(), 0);
    }
}
