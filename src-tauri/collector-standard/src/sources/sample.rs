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

/// Package facts from the raw answers (ADR 0012 §4). A signature kind
/// outside the documented five is not passed on as one of them.
pub fn package_facts(raw: &ffi::package::RawPackage, image: Option<&str>) -> Option<PackageFacts> {
    let signature_kind = match raw.signature_kind {
        0 => PackageSignatureKind::None,
        1 => PackageSignatureKind::Developer,
        2 => PackageSignatureKind::Enterprise,
        3 => PackageSignatureKind::Store,
        4 => PackageSignatureKind::System,
        _ => return None,
    };
    Some(PackageFacts {
        signature_kind,
        status_ok: raw.status_ok,
        // Unknown install folder or unknown image path: not "in the
        // package". The engine then treats the file as any unsigned file.
        image_in_package: image
            .zip(raw.install_path.as_deref())
            .is_some_and(|(img, dir)| is_under(img, dir)),
    })
}

/// Time kept back from the window for reading every process after it.
/// Without it a slow start ended the stage with none read (1.0.1).
pub const LOOP_RESERVE: Duration = Duration::from_secs(5);
/// The shortest interval the PDH rates are measured over.
pub const PDH_MIN_INTERVAL: Duration = Duration::from_secs(1);

/// How long the process sample waits: the window, but never into the time
/// kept for reading the processes after it.
pub fn window_wait(since_t0: Duration, window: Duration, remaining: Duration) -> Duration {
    window
        .saturating_sub(since_t0)
        .min(remaining.saturating_sub(LOOP_RESERVE))
}

/// How long the PDH thread waits once its counters are set up: to the end of
/// the window, and at least its own interval after the first collect. `None` when that would pass
/// the deadline: the counters are then reported as timed out.
pub fn pdh_wait(until_window_end: Duration, remaining: Duration) -> Option<Duration> {
    let wait = until_window_end.max(PDH_MIN_INTERVAL);
    (wait < remaining).then_some(wait)
}

type PdhPart = (
    ListField<GpuEngineUsage>,
    Field<f64>,
    Field<f64>,
    Field<f64>,
);

fn pdh_unavailable(r: Reason) -> PdhPart {
    (
        ListField::unavailable("pdh:GPU Engine", r),
        Field::unavailable("pdh:Processor", r),
        Field::unavailable("pdh:PhysicalDisk", r),
        Field::unavailable("pdh:PhysicalDisk", r),
    )
}

/// All PDH work, on its own thread. Setting up the counters took 14 s on a
/// real machine (the GPU Engine wildcard); on the stage thread that left no
/// time to read a single process (1.0.0 showed "None of the 0").
fn pdh_sample(window_end: Instant, hard_end: Instant) -> PdhPart {
    let Some(c) = counters() else {
        return pdh_unavailable(Reason::QueryFailed);
    };
    let now = Instant::now();
    let Some(wait) = pdh_wait(
        window_end.saturating_duration_since(now),
        hard_end.saturating_duration_since(now),
    ) else {
        return pdh_unavailable(Reason::Timeout);
    };
    std::thread::sleep(wait);
    if c.q.collect().is_err() {
        return pdh_unavailable(Reason::QueryFailed);
    }
    read_counters(&c)
}

fn read_counters(c: &Counters) -> PdhPart {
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

/// The process list as read. A list cut short by the deadline with nothing
/// in it is not an empty machine: it is a timeout, and says so.
pub fn process_list(out: Vec<Process>, cut_short: bool) -> ListField<Process> {
    if cut_short && out.is_empty() {
        ListField::unavailable(PROCESS_SOURCE, Reason::Timeout)
    } else {
        ListField::ok(out, PROCESS_SOURCE)
    }
}

const PROCESS_SOURCE: &str = "toolhelp+GetProcessTimes";

pub fn sample(d: &Deadline, window: Duration, elevated: bool) -> (SamplePart, StageStatus) {
    let mut all_ok = true;
    let _com = ffi::com::init(); // PackageManager
    let mut packages = ffi::package::Lookup::new();
    let t0_ft = now_filetime();
    let before = times_now();
    let t0 = Instant::now();
    let hard_end = t0 + d.remaining();
    let (pdh_tx, pdh_rx) = std::sync::mpsc::sync_channel(1);
    let pdh_thread = std::thread::Builder::new()
        .name("lh-pdh".into())
        .spawn(move || {
            // The receiver may be gone (timed out); nothing to do then.
            let _ = pdh_tx.send(pdh_sample(t0 + window, hard_end));
        });

    std::thread::sleep(window_wait(t0.elapsed(), window, d.remaining()));

    let after_list = ffi::process::list();
    let duration_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let windows = ffi::window::visible_window_pids();
    let sessions = ffi::process::sessions();
    let tcp = ffi::tcp::connections();
    // "now" for the engine: the end of the sample, same clock as the
    // process start times (both system time, UTC).
    let collected_at = iso_from_filetime(now_filetime());

    let processes = match after_list {
        Ok(list) => {
            let mut out = Vec::with_capacity(list.len());
            let mut cut_short = false;
            for p in list {
                if d.expired() {
                    all_ok = false;
                    cut_short = true;
                    break;
                }
                out.push(one_process(
                    &p,
                    &before,
                    t0_ft,
                    elevated,
                    windows.as_ref(),
                    &sessions,
                    &mut packages,
                ));
            }
            process_list(out, cut_short)
        }
        Err(e) => {
            all_ok = false;
            ListField::unavailable(PROCESS_SOURCE, reason(e))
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

    // The PDH thread has run beside the process loop; what it has not
    // answered by the deadline is reported as timed out, never as zero.
    let (gpu_engine_usage, load_pct, disk_busy_pct, disk_queue_length) = match pdh_thread {
        Ok(_) => pdh_rx
            .recv_timeout(d.remaining())
            .unwrap_or_else(|_| pdh_unavailable(Reason::Timeout)),
        Err(_) => pdh_unavailable(Reason::QueryFailed),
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
    sessions: &BTreeMap<u32, u32>,
    packages: &mut ffi::package::Lookup,
) -> Process {
    let (denied, open_denied) = if elevated {
        (PathStatus::Unavailable, OpenStatus::Unavailable)
    } else {
        (PathStatus::NeedsAdmin, OpenStatus::NeedsAdmin)
    };
    let mut out = Process {
        pid: p.pid,
        parent_pid: Some(i64::from(p.parent_pid)),
        name: p.exe.clone(),
        path: None,
        path_status: PathStatus::Unavailable,
        open_status: OpenStatus::Unavailable,
        service_image_path: None,
        // The list answers for processes that cannot be opened; the
        // direct call covers one born after the list was taken.
        session_id: sessions
            .get(&p.pid)
            .copied()
            .or_else(|| ffi::process::session_of(p.pid)),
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
            // null: no package, or the process could not be opened.
            package: Some(None),
        },
    };
    let h = match ffi::process::open(p.pid) {
        Ok(h) => h,
        Err(OsError::AccessDenied) => {
            out.path_status = denied;
            out.open_status = open_denied;
            return out;
        }
        Err(_) => return out,
    };
    out.open_status = OpenStatus::Ok;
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
    out.signature.package = match h.package_identity() {
        ffi::process::PackageIdentity::None => Some(None),
        // Packaged, but the facts could not be read: the field is left
        // out ("not reported") rather than sent as "no package".
        ffi::process::PackageIdentity::Unknown => None,
        ffi::process::PackageIdentity::FullName(name) => packages
            .find(&name)
            .and_then(|raw| package_facts(&raw, out.path.as_deref()))
            .map(Some),
    };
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

/// Kernel access facts per image path (ADR 0012 §1). Elevated, the answer
/// would describe the admin token, not the signed-in user: not_supported.
/// `ffi::access::probe` refuses remote paths itself (ADR 0012 §0).
pub fn access(
    d: &Deadline,
    paths: Vec<String>,
    elevated: bool,
) -> (BTreeMap<String, Access>, StageStatus) {
    let mut out = BTreeMap::new();
    for p in paths {
        if d.expired() {
            // Paths not reached stay absent: collect.rs reports "error".
            return (out, StageStatus::Partial);
        }
        let a = if elevated {
            Access::not_probed(AccessCheck::NotSupported)
        } else {
            ffi::access::probe(&p)
        };
        out.insert(p, a);
    }
    (out, StageStatus::Ok)
}

/// Max process images whose signature is checked per scan (as v3).
pub const SIGNATURE_BUDGET: usize = 90;
const SIGNATURE_THREADS: usize = 4;

/// The kernel granted no right at all on the file or its folder.
pub fn no_rights(a: Option<&Access>) -> bool {
    a.is_some_and(|a| {
        a.check == AccessCheck::Checked
            && a.folder.as_ref().is_some_and(Vec::is_empty)
            && a.file.as_ref().is_some_and(Vec::is_empty)
    })
}

/// Decide, per path, whether it is checked, skipped as remote, skipped as a
/// system file, or skipped for budget. Pure (`is_local` is injected), so
/// the policy is tested apart from the API.
///
/// - Remote first: such a path is never opened, whatever else is true of
///   it (ADR 0012 §0).
/// - Under %SystemRoot%, skipped only when the kernel granted no right on
///   the file and its folder (ADR 0012 §1). `C:\Windows\Tasks` and
///   `Tracing` are writable by standard users: a file dropped there is
///   checked like any other.
/// - The budget goes to files outside %SystemRoot% first, then to system
///   files whose folder is writable or unknown (elevated scan, failed
///   probe), so an elevated scan does not spend it all on System32.
pub fn signature_plan(
    paths: &[String],
    windows_dir: Option<&str>,
    access: &BTreeMap<String, Access>,
    budget: usize,
    is_local: impl Fn(&str) -> bool,
) -> (Vec<String>, BTreeMap<String, FileSignature>) {
    let mut decided = BTreeMap::new();
    let mut outside = Vec::new();
    let mut system = Vec::new();
    for p in paths {
        let in_system = windows_dir.is_some_and(|w| is_under(p, w));
        if !is_local(p) {
            decided.insert(p.clone(), FileSignature::new(SignatureCheck::SkippedRemote));
        } else if in_system && no_rights(access.get(p)) {
            decided.insert(
                p.clone(),
                FileSignature::new(SignatureCheck::SkippedSystemDir),
            );
        } else if in_system {
            system.push(p.clone());
        } else {
            outside.push(p.clone());
        }
    }
    let mut to_check = Vec::new();
    for p in outside.into_iter().chain(system) {
        if to_check.len() < budget {
            to_check.push(p);
        } else {
            decided.insert(p, FileSignature::new(SignatureCheck::SkippedBudget));
        }
    }
    (to_check, decided)
}

/// Max persistence target files whose signature is checked per scan, on
/// top of `SIGNATURE_BUDGET`.
pub const TARGET_SIGNATURE_BUDGET: usize = 60;

/// The plan for process images plus the plan for persistence targets
/// (ADR 0012 §2). A target that is also a running image is decided once,
/// by the process plan. Argument files come first in the target budget and
/// are never skipped as system files: for a script host they are the only
/// evidence there is, so their signature is always the verified answer,
/// not an assumption about the folder.
pub fn full_signature_plan(
    paths: &[String],
    targets: &TargetPaths,
    windows_dir: Option<&str>,
    access: &BTreeMap<String, Access>,
    is_local: impl Fn(&str) -> bool + Copy,
) -> (Vec<String>, BTreeMap<String, FileSignature>) {
    let (mut to_check, mut decided) =
        signature_plan(paths, windows_dir, access, SIGNATURE_BUDGET, is_local);
    let known: std::collections::BTreeSet<&String> = paths.iter().collect();
    let fresh = |v: &[String]| -> Vec<String> {
        v.iter().filter(|p| !known.contains(p)).cloned().collect()
    };
    let args = fresh(&targets.argument_files);
    let exes = fresh(&targets.executables);
    let (check_args, decided_args) =
        signature_plan(&args, None, access, TARGET_SIGNATURE_BUDGET, is_local);
    let left = TARGET_SIGNATURE_BUDGET - check_args.len();
    let (check_exes, decided_exes) = signature_plan(&exes, windows_dir, access, left, is_local);
    to_check.extend(check_args);
    to_check.extend(check_exes);
    decided.extend(decided_args);
    decided.extend(decided_exes);
    (to_check, decided)
}

pub fn signatures(
    d: &Deadline,
    paths: Vec<String>,
    targets: &TargetPaths,
    access: &BTreeMap<String, Access>,
    windows_dir: Option<&str>,
) -> (BTreeMap<String, FileSignature>, StageStatus) {
    let (to_check, decided) = full_signature_plan(
        &paths,
        targets,
        windows_dir,
        access,
        ffi::sys::is_local_file_path,
    );
    check_all(d, to_check, decided)
}

/// WinVerifyTrust for each queued path, on a few threads, under the
/// deadline. Paths not reached stay absent: the caller reports them as
/// "error", never as clear.
pub fn check_all(
    d: &Deadline,
    to_check: Vec<String>,
    decided: BTreeMap<String, FileSignature>,
) -> (BTreeMap<String, FileSignature>, StageStatus) {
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
                        Err(_) => FileSignature::new(SignatureCheck::Error),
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
    (map, stage_status(!unfinished))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn protected() -> Access {
        Access {
            check: AccessCheck::Checked,
            folder: Some(vec![]),
            file: Some(vec![]),
        }
    }

    #[test]
    fn package_facts_from_raw_answers() {
        let raw = |kind, dir: Option<&str>| ffi::package::RawPackage {
            signature_kind: kind,
            status_ok: true,
            install_path: dir.map(str::to_owned),
        };
        let dir = r"C:\Program Files\WindowsApps\Contoso.App_1.0.0.0_x64__abc";
        let image = format!(r"{dir}\app.exe");
        let f = package_facts(&raw(3, Some(dir)), Some(&image)).unwrap();
        assert_eq!(f.signature_kind, PackageSignatureKind::Store);
        assert!(f.status_ok && f.image_in_package);
        // An image elsewhere claiming the package's identity.
        let f = package_facts(&raw(3, Some(dir)), Some(r"C:\Users\U\x.exe")).unwrap();
        assert!(!f.image_in_package);
        // A sibling folder with the same prefix is not inside.
        let f = package_facts(&raw(3, Some(dir)), Some(&format!(r"{dir}2\app.exe"))).unwrap();
        assert!(!f.image_in_package);
        // Unknown folder or unknown image: never "in the package".
        assert!(
            !package_facts(&raw(4, None), Some(&image))
                .unwrap()
                .image_in_package
        );
        assert!(
            !package_facts(&raw(4, Some(dir)), None)
                .unwrap()
                .image_in_package
        );
        assert_eq!(
            package_facts(&raw(1, Some(dir)), Some(&image))
                .unwrap()
                .signature_kind,
            PackageSignatureKind::Developer
        );
        assert_eq!(package_facts(&raw(9, Some(dir)), Some(&image)), None);
    }

    #[test]
    fn signature_policy() {
        let mut paths: Vec<String> = vec![
            r"C:\Windows\System32\svchost.exe".into(),
            r"C:\WindowsApps\x.exe".into(),
        ];
        paths.extend((0..100).map(|i| format!(r"C:\Program Files\App{i}\a.exe")));
        let access = BTreeMap::from([(paths[0].clone(), protected())]);
        let (check, decided) = signature_plan(
            &paths,
            Some(r"C:\Windows"),
            &access,
            SIGNATURE_BUDGET,
            |_| true,
        );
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
        let (_, d2) = signature_plan(&paths[..1], None, &access, SIGNATURE_BUDGET, |_| true);
        assert!(d2.is_empty());
    }

    /// The blind spot ADR 0012 closes: a file dropped in a user-writable
    /// folder under %SystemRoot% is checked, not skipped as "system".
    #[test]
    fn a_writable_folder_under_the_windows_dir_is_not_skipped() {
        let tasks = r"C:\Windows\Tasks\x.exe".to_owned();
        let tracing = r"C:\Windows\Tracing\y.exe".to_owned();
        let unknown = r"C:\Windows\System32\z.exe".to_owned();
        let access = BTreeMap::from([
            (
                tasks.clone(),
                Access {
                    check: AccessCheck::Checked,
                    folder: Some(vec![FolderRight::AddFile]),
                    file: Some(vec![]),
                },
            ),
            (
                tracing.clone(),
                Access {
                    check: AccessCheck::Checked,
                    folder: Some(vec![]),
                    file: Some(vec![FileRight::WriteData]),
                },
            ),
            (
                unknown.clone(),
                Access::not_probed(AccessCheck::NotSupported),
            ),
        ]);
        let paths = vec![tasks, tracing, unknown];
        let (check, decided) = signature_plan(&paths, Some(r"C:\Windows"), &access, 10, |_| true);
        assert_eq!(check, paths);
        assert!(decided.is_empty());
        // No access entry at all (the probe never ran): checked too.
        let (check, _) = signature_plan(
            &[r"C:\Windows\a.exe".to_owned()],
            Some(r"C:\Windows"),
            &BTreeMap::new(),
            10,
            |_| true,
        );
        assert_eq!(check.len(), 1);
    }

    #[test]
    fn the_budget_goes_to_files_outside_the_windows_dir_first() {
        let sys = r"C:\Windows\System32\a.exe".to_owned();
        let app = r"C:\Program Files\App\b.exe".to_owned();
        let (check, decided) = signature_plan(
            &[sys.clone(), app.clone()],
            Some(r"C:\Windows"),
            &BTreeMap::new(),
            1,
            |_| true,
        );
        assert_eq!(check, vec![app]);
        assert_eq!(decided[&sys].check, SignatureCheck::SkippedBudget);
    }

    #[test]
    fn persistence_targets_join_the_plan() {
        let ps = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe".to_owned();
        let script = r"C:\Windows\System32\x\task.ps1".to_owned();
        let running = r"C:\Program Files\App\a.exe".to_owned();
        let remote = r"\\attacker\share\m.exe".to_owned();
        let access = BTreeMap::from([(ps.clone(), protected()), (script.clone(), protected())]);
        let targets = TargetPaths {
            executables: vec![ps.clone(), running.clone(), remote.clone()],
            argument_files: vec![script.clone()],
        };
        let local = |p: &str| !p.starts_with(r"\\");
        let (check, decided) = full_signature_plan(
            std::slice::from_ref(&running),
            &targets,
            Some(r"C:\Windows"),
            &access,
            local,
        );
        // The running image once; the protected script checked although it
        // is under the Windows dir; the protected host skipped like any
        // system image; the remote target never opened.
        assert_eq!(check, vec![running, script]);
        assert_eq!(decided[&ps].check, SignatureCheck::SkippedSystemDir);
        assert_eq!(decided[&remote].check, SignatureCheck::SkippedRemote);

        // Argument files are served before executables.
        let many = TargetPaths {
            executables: (0..TARGET_SIGNATURE_BUDGET)
                .map(|i| format!(r"C:\e\{i}.exe"))
                .collect(),
            argument_files: vec![r"C:\s\a.ps1".to_owned()],
        };
        let (check, decided) = full_signature_plan(&[], &many, None, &BTreeMap::new(), local);
        assert_eq!(check.len(), TARGET_SIGNATURE_BUDGET);
        assert_eq!(check[0], r"C:\s\a.ps1");
        assert_eq!(decided.len(), 1);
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
        let access = BTreeMap::from([(paths[2].clone(), protected())]);
        let (check, decided) = signature_plan(
            &paths,
            Some(r"C:\Windows"),
            &access,
            SIGNATURE_BUDGET,
            local,
        );
        assert_eq!(check, vec![r"C:\Program Files\App\a.exe".to_owned()]);
        for remote in &paths[..2] {
            assert_eq!(decided[remote].check, SignatureCheck::SkippedRemote);
            assert_eq!(decided[remote].trust_result, None);
        }
    }

    const S: fn(u64) -> Duration = Duration::from_secs;
    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn the_window_is_kept_when_there_is_time() {
        assert_eq!(window_wait(MS(50), S(10), S(20)), MS(9_950));
    }

    #[test]
    fn the_process_loop_always_keeps_its_reserve() {
        assert_eq!(window_wait(MS(0), S(10), S(12)), S(7));
        assert_eq!(window_wait(S(14), S(10), S(4)), Duration::ZERO);
    }

    #[test]
    fn slow_counters_still_get_their_own_interval() {
        // Ready 14 s in, past a 10 s window: one more second for the rates.
        assert_eq!(pdh_wait(Duration::ZERO, S(4)), Some(MS(1_000)));
        // Ready early: wait out the window.
        assert_eq!(pdh_wait(S(8), S(18)), Some(S(8)));
    }

    #[test]
    fn counters_that_cannot_finish_in_time_say_so() {
        // The real case of 1.0.0: the counters took the whole stage.
        assert_eq!(pdh_wait(Duration::ZERO, MS(500)), None);
    }

    #[test]
    fn an_empty_list_cut_short_is_a_timeout_not_an_empty_machine() {
        let l = process_list(Vec::new(), true);
        assert_eq!(l.status, Status::Unavailable);
        assert_eq!(l.reason, Some(Reason::Timeout));
        assert_eq!(process_list(Vec::new(), false).status, Status::Ok);
    }
}
