//! The process sample: per-process CPU/IO over the window, lifetime CPU,
//! start times, paths, windows, TCP table and PDH counters. Then file
//! version info and signatures for the paths seen.

#![forbid(unsafe_code)]

use super::{reason, stage_status};
use crate::collect::*;
use crate::ffi::{self, OsError};
use crate::model::*;
use crate::parse::{self, is_under, iso_from_filetime, pid_from_gpu_instance, win32_path};
use crate::stage::Deadline;
use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const FILETIME_UNIX_EPOCH: u64 = 116_444_736_000_000_000;

fn now_filetime() -> u64 {
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    FILETIME_UNIX_EPOCH + (since.as_nanos() / 100) as u64
}

/// (creation, cpu_100ns, io_bytes) of one process at one instant.
type Facts = (Option<u64>, Option<u64>, Option<u64>);
type Times = BTreeMap<u32, Facts>;

fn times_now() -> Times {
    let mut out = Times::new();
    if let Ok(list) = ffi::process::list() {
        for p in list {
            if let Ok(h) = ffi::process::open(p.pid) {
                let f = h.facts();
                out.insert(p.pid, (f.creation, f.cpu_100ns, f.io_bytes));
            }
        }
    }
    out
}

struct Counters {
    q: ffi::pdh::Query,
    gpu: Result<ffi::pdh::Counter, OsError>,
    cpu: Result<ffi::pdh::Counter, OsError>,
    busy: Result<ffi::pdh::Counter, OsError>,
    queue: Result<ffi::pdh::Counter, OsError>,
}

fn counters() -> Option<Counters> {
    let q = ffi::pdh::Query::open().ok()?;
    let gpu = q.add(r"\GPU Engine(*)\Utilization Percentage");
    let cpu = q.add(r"\Processor(_Total)\% Processor Time");
    let busy = q.add(r"\PhysicalDisk(_Total)\% Disk Time");
    let queue = q.add(r"\PhysicalDisk(_Total)\Avg. Disk Queue Length");
    let _ = q.collect();
    Some(Counters {
        q,
        gpu,
        cpu,
        busy,
        queue,
    })
}

pub fn sample(d: &Deadline, window: Duration, elevated: bool) -> (SamplePart, StageStatus) {
    let mut all_ok = true;
    let pdh = counters();
    let t0_ft = now_filetime();
    let before = times_now();
    let t0 = Instant::now();

    // The window, bounded by the stage deadline.
    std::thread::sleep(window.min(d.remaining()));

    let after_list = ffi::process::list();
    let pdh_ok = pdh.as_ref().is_some_and(|c| c.q.collect().is_ok());
    let duration_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let windows = ffi::window::visible_window_pids();
    let tcp = ffi::tcp::connections();
    // "now" for the engine: the end of the sample, same clock as the
    // process start times (both system time, UTC).
    let collected_at = iso_from_filetime(now_filetime());

    let processes = match after_list {
        Ok(list) => {
            let mut out = Vec::with_capacity(list.len());
            for p in list {
                if d.expired() {
                    all_ok = false;
                    break;
                }
                out.push(one_process(&p, &before, t0_ft, elevated, windows.as_ref()));
            }
            ListField::ok(out, "toolhelp+GetProcessTimes")
        }
        Err(e) => {
            all_ok = false;
            ListField::unavailable("toolhelp+GetProcessTimes", reason(e))
        }
    };

    let tcp_connections = match tcp {
        Ok(rows) => ListField::ok(
            rows.into_iter()
                .filter_map(|r| {
                    let state = u8::try_from(r.state)
                        .ok()
                        .filter(|s| (1..=12).contains(s))?;
                    Some(TcpConnection {
                        pid: r.pid,
                        remote_address: match r.remote {
                            ffi::tcp::RawAddr::V4(a) => parse::ipv4_from_dword(a),
                            ffi::tcp::RawAddr::V6(b) => parse::ipv6_from_bytes(b),
                        },
                        remote_port: parse::port_from_dword(r.remote_port_dw),
                        local_port: parse::port_from_dword(r.local_port_dw),
                        state,
                    })
                })
                .collect(),
            "GetExtendedTcpTable",
        ),
        Err(e) => {
            all_ok = false;
            ListField::unavailable("GetExtendedTcpTable", reason(e))
        }
    };

    let (gpu_engine_usage, load_pct, disk_busy_pct, disk_queue_length) = match (&pdh, pdh_ok) {
        (Some(c), true) => {
            let gpu = match &c.gpu {
                Ok(counter) => match c.q.array(*counter) {
                    Ok(items) => {
                        let mut by_pid: BTreeMap<u32, f64> = BTreeMap::new();
                        for (inst, v) in items {
                            if let Some(pid) = pid_from_gpu_instance(&inst) {
                                *by_pid.entry(pid).or_default() += v.max(0.0);
                            }
                        }
                        ListField::ok(
                            by_pid
                                .into_iter()
                                .map(|(pid, utilization_pct)| GpuEngineUsage {
                                    pid,
                                    utilization_pct,
                                })
                                .collect(),
                            "pdh:GPU Engine(*)\\Utilization Percentage",
                        )
                    }
                    Err(e) => ListField::unavailable("pdh:GPU Engine", reason(e)),
                },
                // No GPU Engine object on this machine (old driver, VM).
                Err(_) => ListField::unavailable("pdh:GPU Engine", Reason::NotSupported),
            };
            let one = |r: &Result<ffi::pdh::Counter, OsError>, src: &str| match r {
                Ok(counter) => Field::from_option(c.q.value(*counter), src, Reason::QueryFailed),
                Err(_) => Field::unavailable(src, Reason::NotSupported),
            };
            (
                gpu,
                one(&c.cpu, "pdh:Processor(_Total)\\% Processor Time"),
                one(&c.busy, "pdh:PhysicalDisk(_Total)\\% Disk Time"),
                one(&c.queue, "pdh:PhysicalDisk(_Total)\\Avg. Disk Queue Length"),
            )
        }
        _ => {
            all_ok = false;
            let r = Reason::QueryFailed;
            (
                ListField::unavailable("pdh:GPU Engine", r),
                Field::unavailable("pdh:Processor", r),
                Field::unavailable("pdh:PhysicalDisk", r),
                Field::unavailable("pdh:PhysicalDisk", r),
            )
        }
    };
    if gpu_engine_usage.status != Status::Ok || load_pct.status != Status::Ok {
        all_ok = false;
    }

    (
        SamplePart {
            collected_at,
            duration_ms: Field::ok((duration_ms * 10.0).round() / 10.0, "sample"),
            processes,
            gpu_engine_usage,
            tcp_connections,
            load_pct,
            disk_busy_pct,
            disk_queue_length,
        },
        stage_status(all_ok),
    )
}

fn one_process(
    p: &ffi::process::ProcEntry,
    before: &Times,
    t0_ft: u64,
    elevated: bool,
    windows: Option<&std::collections::BTreeSet<u32>>,
) -> Process {
    let denied = if elevated {
        PathStatus::Unavailable
    } else {
        PathStatus::NeedsAdmin
    };
    let mut out = Process {
        pid: p.pid,
        parent_pid: Some(i64::from(p.parent_pid)),
        name: p.exe.clone(),
        path: None,
        path_status: PathStatus::Unavailable,
        open_status: PathStatus::Unavailable,
        session_id: ffi::process::session_of(p.pid),
        access: None,
        company: None,
        description: None,
        working_set_bytes: None,
        cpu_time_delta_ms: None,
        io_bytes_delta: None,
        cpu_time_total_ms: None,
        start_time: None,
        has_visible_window: windows.is_some_and(|w| w.contains(&p.pid)),
        signature: Signature {
            check: SignatureCheck::NoPath,
            trust_result: None,
            package: None,
        },
    };
    let h = match ffi::process::open(p.pid) {
        Ok(h) => h,
        Err(OsError::AccessDenied) => {
            out.path_status = denied;
            out.open_status = denied;
            return out;
        }
        Err(_) => return out,
    };
    out.open_status = PathStatus::Ok;
    let f = h.facts();
    out.working_set_bytes = f.working_set.map(|v| v as f64);
    out.cpu_time_total_ms = f.cpu_100ns.map(|t| t as f64 / 10_000.0);
    out.start_time = f.creation.and_then(iso_from_filetime);
    // Delta over the window. The same pid must be the same process (same
    // creation time); a process born inside the window counts from zero.
    let prev = before
        .get(&p.pid)
        .filter(|b| b.0.is_some() && b.0 == f.creation);
    let born_inside = f.creation.is_some_and(|c| c >= t0_ft);
    let base = |pick: fn(&Facts) -> Option<u64>| -> Option<u64> {
        match prev {
            Some(b) => pick(b),
            None if born_inside => Some(0),
            None => None,
        }
    };
    out.cpu_time_delta_ms = f
        .cpu_100ns
        .zip(base(|b| b.1))
        .map(|(now, then)| now.saturating_sub(then) as f64 / 10_000.0);
    out.io_bytes_delta = f
        .io_bytes
        .zip(base(|b| b.2))
        .map(|(now, then)| now.saturating_sub(then) as f64);
    match h.image_path() {
        Ok(raw) => match win32_path(&raw) {
            Some(path) => {
                out.path = Some(path);
                out.path_status = PathStatus::Ok;
            }
            None => out.path_status = PathStatus::Unavailable,
        },
        Err(OsError::AccessDenied) => out.path_status = denied,
        Err(_) => out.path_status = PathStatus::Unavailable,
    }
    out
}

pub fn file_info(d: &Deadline, paths: Vec<String>) -> (BTreeMap<String, FileInfo>, StageStatus) {
    let mut out = BTreeMap::new();
    for p in paths {
        if d.expired() {
            return (out, StageStatus::Partial);
        }
        // A remote image is never opened (ADR 0012 §0): no company or
        // description rather than a connection to whoever serves it.
        let (company, description) = if ffi::sys::is_local_file_path(&p) {
            ffi::version::company_and_description(&p)
        } else {
            (None, None)
        };
        out.insert(
            p,
            FileInfo {
                company,
                description,
            },
        );
    }
    (out, StageStatus::Ok)
}

/// Max files whose signature is checked per scan (as v3).
pub const SIGNATURE_BUDGET: usize = 90;
const SIGNATURE_THREADS: usize = 4;

/// Decide, per path, whether it is checked, skipped as remote, skipped as a
/// system file, or skipped for budget. Pure (`is_local` is injected), so
/// the policy is tested apart from the API. Remote comes first: such a path
/// is never opened, whatever else is true of it (ADR 0012 §0).
pub fn signature_plan(
    paths: &[String],
    windows_dir: Option<&str>,
    is_local: impl Fn(&str) -> bool,
) -> (Vec<String>, BTreeMap<String, FileSignature>) {
    let mut to_check = Vec::new();
    let mut decided = BTreeMap::new();
    for p in paths {
        if !is_local(p) {
            decided.insert(
                p.clone(),
                FileSignature {
                    check: SignatureCheck::SkippedRemote,
                    trust_result: None,
                },
            );
        } else if windows_dir.is_some_and(|w| is_under(p, w)) {
            decided.insert(
                p.clone(),
                FileSignature {
                    check: SignatureCheck::SkippedSystemDir,
                    trust_result: None,
                },
            );
        } else if to_check.len() < SIGNATURE_BUDGET {
            to_check.push(p.clone());
        } else {
            decided.insert(
                p.clone(),
                FileSignature {
                    check: SignatureCheck::SkippedBudget,
                    trust_result: None,
                },
            );
        }
    }
    (to_check, decided)
}

pub fn signatures(
    d: &Deadline,
    paths: Vec<String>,
    windows_dir: Option<&str>,
) -> (BTreeMap<String, FileSignature>, StageStatus) {
    let (to_check, decided) = signature_plan(&paths, windows_dir, ffi::sys::is_local_file_path);
    let queue = Mutex::new(VecDeque::from(to_check));
    let results = Mutex::new(decided);
    std::thread::scope(|s| {
        for _ in 0..SIGNATURE_THREADS {
            s.spawn(|| {
                let _com = ffi::com::init();
                loop {
                    if d.expired() {
                        return;
                    }
                    let Some(path) = queue.lock().ok().and_then(|mut q| q.pop_front()) else {
                        return;
                    };
                    let sig = match ffi::trust::trust_result(&path) {
                        Ok(hr) => FileSignature {
                            check: SignatureCheck::Checked,
                            trust_result: Some(i64::from(hr)),
                        },
                        Err(_) => FileSignature {
                            check: SignatureCheck::Error,
                            trust_result: None,
                        },
                    };
                    if let Ok(mut r) = results.lock() {
                        r.insert(path, sig);
                    }
                }
            });
        }
    });
    let unfinished = queue.lock().map(|q| !q.is_empty()).unwrap_or(true);
    let map = results.into_inner().unwrap_or_default();
    // Paths not reached stay absent: collect.rs reports them as "error",
    // never as clear.
    (map, stage_status(!unfinished))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_policy() {
        let mut paths: Vec<String> = vec![
            r"C:\Windows\System32\svchost.exe".into(),
            r"C:\WindowsApps\x.exe".into(),
        ];
        paths.extend((0..100).map(|i| format!(r"C:\Program Files\App{i}\a.exe")));
        let (check, decided) = signature_plan(&paths, Some(r"C:\Windows"), |_| true);
        assert_eq!(check.len(), SIGNATURE_BUDGET);
        assert!(
            check.contains(&r"C:\WindowsApps\x.exe".to_owned()),
            "a sibling of the Windows dir is not inside it"
        );
        assert_eq!(
            decided[r"C:\Windows\System32\svchost.exe"].check,
            SignatureCheck::SkippedSystemDir
        );
        assert_eq!(
            decided
                .values()
                .filter(|s| s.check == SignatureCheck::SkippedBudget)
                .count(),
            101 - SIGNATURE_BUDGET
        );
        // Unknown Windows dir: nothing is skipped as a system file.
        let (_, d2) = signature_plan(&paths[..1], None, |_| true);
        assert!(d2.is_empty());
    }

    #[test]
    fn remote_images_are_never_queued_for_opening() {
        let paths: Vec<String> = vec![
            r"\\attacker\share\miner.exe".into(),
            r"Z:\mapped\tool.exe".into(),
            r"C:\Windows\System32\svchost.exe".into(),
            r"C:\Program Files\App\a.exe".into(),
        ];
        let local = |p: &str| {
            crate::parse::is_local_drive_path(p, |d| {
                if d == 'C' {
                    crate::parse::DriveKind::Local
                } else {
                    crate::parse::DriveKind::Remote
                }
            })
        };
        let (check, decided) = signature_plan(&paths, Some(r"C:\Windows"), local);
        assert_eq!(check, vec![r"C:\Program Files\App\a.exe".to_owned()]);
        for remote in &paths[..2] {
            assert_eq!(decided[remote].check, SignatureCheck::SkippedRemote);
            assert_eq!(decided[remote].trust_result, None);
        }
    }
}
