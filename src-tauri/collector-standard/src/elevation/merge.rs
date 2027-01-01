//! Merging the helper's answers into the snapshot (ADR 0013 §8). Pure.
//!
//! The helper's facts only fill what the collector could not read:
//! - a process is merged only if the collector was denied (`needs_admin`),
//!   the helper reports the same pid, and the row is one the client
//!   believes (`is_well_formed`);
//! - pid reuse between the sample and the helper's list is guarded twice:
//!   the image's file name must be the process name the sample saw, and
//!   the process must have started before the sample ended. A row that
//!   fails either stays `needs_admin`; nothing is repaired;
//! - the helper reads CPU time after the sample ended, but the engine
//!   divides it by the lifetime up to `collectedAt` (schema contract on
//!   `cpuTimeTotalMs`). The total is kept only where that delay is at most
//!   `MAX_CPU_SKEW` of the lifetime; otherwise it stays null, so a young
//!   process cannot read as a high lifetime average it never had;
//! - disks are joined on MSFT_PhysicalDisk.DeviceId; an id the helper
//!   reports twice joins nothing.
//!
//! Nothing here judges: values pass as the helper sent them.

#![forbid(unsafe_code)]

use super::protocol::{DiskCounters, DiskReliability, ProcessFact, ProcessFacts, TpmStatus};
use crate::model::{Disk, Field, OpenStatus, PathStatus, Process, Reason, Status, Tpm};
use std::collections::BTreeMap;
use std::time::Duration;

/// The largest share of a process's lifetime by which the helper's CPU
/// reading may postdate the sample end. At 2%, a lifetime average is
/// overstated by at most 2% of itself.
pub const MAX_CPU_SKEW: f64 = 0.02;

pub const DISK_SOURCE: &str = "elevated_helper:MSFT_StorageReliabilityCounter";
pub const TPM_SOURCE: &str = "elevated_helper:Win32_Tpm";

/// Values keyed by a field that must be unique; a key seen twice is
/// dropped entirely (ambiguous, so it joins nothing).
pub(crate) fn unique<'a, T, K: Ord>(items: &'a [T], key: impl Fn(&'a T) -> K) -> BTreeMap<K, &'a T> {
    let mut seen: BTreeMap<K, Option<&T>> = BTreeMap::new();
    for i in items {
        seen.entry(key(i))
            .and_modify(|v| *v = None)
            .or_insert(Some(i));
    }
    seen.into_iter()
        .filter_map(|(k, v)| v.map(|v| (k, v)))
        .collect()
}

pub(crate) fn file_name(path: &str) -> &str {
    path.rsplit('\\').next().unwrap_or(path)
}

/// The same process: the image file is the name the sample saw, and it
/// did not start after the sample ended.
fn same_process(p: &Process, f: &ProcessFact, sample_end: Option<&str>) -> bool {
    let Some(path) = f.path.as_deref() else {
        return false;
    };
    if file_name(path).to_lowercase() != p.name.to_lowercase() {
        return false;
    }
    started_in_time(f.start_time.as_deref(), sample_end)
}

/// Both are the contract's UTC millisecond form, so text order is time
/// order. Without a usable sample time this guard cannot run, and the
/// name guard stands alone.
pub(crate) fn started_in_time(start: Option<&str>, sample_end: Option<&str>) -> bool {
    match (start, sample_end) {
        (Some(start), Some(end)) if crate::parse::is_iso_utc_ms(end) => start <= end,
        _ => true,
    }
}

/// A CPU total read after the sample, if it was read soon enough after the
/// sample end for the engine's lifetime division to hold.
pub(crate) fn cpu_total(
    start: Option<&str>,
    total: Option<f64>,
    sample_end: Option<&str>,
    delay: Duration,
) -> Option<f64> {
    let end = crate::parse::unix_ms_from_iso(sample_end?)?;
    let start = crate::parse::unix_ms_from_iso(start?)?;
    let life_ms = (end - start) as f64;
    (life_ms > 0.0 && delay.as_secs_f64() * 1000.0 <= life_ms * MAX_CPU_SKEW)
        .then_some(total)
        .flatten()
}

/// Merge the helper's process facts. `delay`: from the sample end to the
/// helper's answer. Returns how many processes it filled.
pub fn merge_processes(
    procs: &mut [Process],
    facts: &ProcessFacts,
    sample_end: Option<&str>,
    delay: Duration,
) -> usize {
    if facts.status != Status::Ok {
        return 0;
    }
    let by_pid = unique(&facts.processes, |f| f.pid);
    let mut merged = 0;
    for p in procs
        .iter_mut()
        .filter(|p| p.open_status == OpenStatus::NeedsAdmin)
    {
        let Some(f) = by_pid.get(&p.pid) else {
            continue;
        };
        if !f.is_well_formed() || !same_process(p, f, sample_end) {
            continue;
        }
        p.path = f.path.clone();
        p.path_status = PathStatus::Ok;
        p.open_status = OpenStatus::OkElevated;
        p.start_time = f.start_time.clone();
        // The collector's own reading was closer to the sample end.
        p.cpu_time_total_ms = p.cpu_time_total_ms.or(cpu_total(
            f.start_time.as_deref(),
            f.cpu_time_total_ms,
            sample_end,
            delay,
        ));
        // The image itself is known now.
        p.service_image_path = None;
        p.working_set_bytes = f.working_set_bytes;
        // No sample window in the helper (schema v4).
        p.cpu_time_delta_ms = None;
        p.io_bytes_delta = None;
        // Opened, but the package was not read: not reported, which is
        // not the same as "no package".
        p.signature.package = None;
        merged += 1;
    }
    merged
}

/// A non-ok answer other than `needs_admin` becomes `unavailable`.
fn failed_reason(status: Status, reason: Option<Reason>) -> Reason {
    debug_assert!(status != Status::Ok && status != Status::NeedsAdmin);
    reason.unwrap_or(Reason::QueryFailed)
}

/// The helper fills only what the collector did not read (ADR 0030).
fn fill<T>(f: &mut Field<T>, helper: Field<T>) {
    if f.status != Status::Ok {
        *f = helper;
    }
}

fn counters(d: &mut Disk, c: Option<&DiskCounters>) {
    let field = |v: Option<f64>| match c {
        // The row exists but the drive does not report this counter.
        Some(_) => Field::from_option(v, DISK_SOURCE, Reason::NotSupported),
        None => Field::unavailable(DISK_SOURCE, Reason::NotPresent),
    };
    fill(&mut d.wear_pct, field(c.and_then(|c| c.wear_pct)));
    fill(&mut d.temperature_c, field(c.and_then(|c| c.temperature_c)));
    fill(&mut d.power_on_hours, field(c.and_then(|c| c.power_on_hours)));
    fill(
        &mut d.read_errors_total,
        field(c.and_then(|c| c.read_errors_total)),
    );
}

/// Merge the reliability counters into the disks the collector listed.
/// `needs_admin` from the helper leaves the fields as they are.
pub fn merge_disks(disks: &mut [Disk], r: &DiskReliability) {
    match r.status {
        Status::Ok => {
            let by_id = unique(&r.disks, |c| c.device_id.as_str());
            for d in disks {
                let row = d.device_id.as_deref().and_then(|id| by_id.get(id)).copied();
                counters(d, row);
            }
        }
        Status::NeedsAdmin => {}
        other => {
            let reason = failed_reason(other, r.reason);
            for d in disks {
                for f in [
                    &mut d.wear_pct,
                    &mut d.temperature_c,
                    &mut d.power_on_hours,
                    &mut d.read_errors_total,
                ] {
                    fill(f, Field::unavailable(DISK_SOURCE, reason));
                }
            }
        }
    }
}

/// The helper's TPM answer where the collector has none of its own.
pub fn merge_tpm(own: &mut Tpm, t: &TpmStatus) {
    if let Some(h) = tpm(t) {
        fill(&mut own.present, h.present);
        fill(&mut own.enabled, h.enabled);
        fill(&mut own.spec_version, h.spec_version);
    }
}

/// The TPM fields from the helper's answer; `None` keeps `needs_admin`.
pub fn tpm(t: &TpmStatus) -> Option<Tpm> {
    match t.status {
        Status::Ok => {
            // No TPM: its details are "not present", never "not supported".
            let why = if t.present == Some(false) {
                Reason::NotPresent
            } else {
                Reason::NotSupported
            };
            Some(Tpm {
                present: Field::from_option(t.present, TPM_SOURCE, Reason::QueryFailed),
                enabled: Field::from_option(t.enabled, TPM_SOURCE, why),
                spec_version: Field::from_option(t.spec_version.clone(), TPM_SOURCE, why),
            })
        }
        Status::NeedsAdmin => None,
        other => {
            let reason = failed_reason(other, t.reason);
            Some(Tpm {
                present: Field::unavailable(TPM_SOURCE, reason),
                enabled: Field::unavailable(TPM_SOURCE, reason),
                spec_version: Field::unavailable(TPM_SOURCE, reason),
            })
        }
    }
}

/// What an Unlock run achieved, in counts only (no names, no paths): the
/// numbers the real run is meant to measure (ADR 0013 §5, addendum).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UnlockSummary {
    pub processes: usize,
    pub opened: usize,
    pub by_helper: usize,
    pub blocked: usize,
    pub gone: usize,
    /// Opened by the helper, start time known, CPU total withheld because
    /// the answer came too late for the lifetime (`MAX_CPU_SKEW`).
    pub cpu_withheld: usize,
    pub disks: usize,
    /// Disks the helper's counters were joined to (a row existed, even if
    /// some of its counters are not reported).
    pub disks_joined: usize,
}

fn joined(d: &Disk) -> bool {
    [
        &d.wear_pct,
        &d.temperature_c,
        &d.power_on_hours,
        &d.read_errors_total,
    ]
    .iter()
    .any(|f| {
        f.source == DISK_SOURCE
            && (f.status == Status::Ok || f.reason == Some(Reason::NotSupported))
    })
}

pub fn summary(procs: &[Process], disks: &[Disk]) -> UnlockSummary {
    let n = |st: OpenStatus| procs.iter().filter(|p| p.open_status == st).count();
    UnlockSummary {
        processes: procs.len(),
        opened: n(OpenStatus::Ok),
        by_helper: n(OpenStatus::OkElevated),
        blocked: n(OpenStatus::NeedsAdmin),
        gone: n(OpenStatus::Unavailable),
        cpu_withheld: procs
            .iter()
            .filter(|p| {
                p.open_status == OpenStatus::OkElevated
                    && p.start_time.is_some()
                    && p.cpu_time_total_ms.is_none()
            })
            .count(),
        disks: disks.len(),
        disks_joined: disks.iter().filter(|d| joined(d)).count(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::model::{Signature, SignatureCheck, elevated_disk_fields, no_media_errors};

    const END: &str = "2026-11-08T12:00:00.000Z";

    pub(crate) fn denied(pid: u32, name: &str) -> Process {
        Process {
            pid,
            parent_pid: Some(4),
            name: name.into(),
            path: None,
            path_status: PathStatus::NeedsAdmin,
            open_status: OpenStatus::NeedsAdmin,
            service_image_path: None,
            session_id: Some(0),
            access: None,
            company: None,
            description: None,
            working_set_bytes: None,
            cpu_time_delta_ms: None,
            io_bytes_delta: None,
            cpu_time_total_ms: None,
            start_time: None,
            has_visible_window: false,
            signature: Signature {
                check: SignatureCheck::NoPath,
                trust_result: None,
                package: Some(None),
            },
        }
    }

    fn fact(pid: u32, path: &str) -> ProcessFact {
        ProcessFact {
            pid,
            path: Some(path.into()),
            start_time: Some("2026-11-08T09:00:00.000Z".into()),
            cpu_time_total_ms: Some(1234.5),
            working_set_bytes: Some(4096.0),
        }
    }

    fn ok(processes: Vec<ProcessFact>) -> ProcessFacts {
        ProcessFacts {
            status: Status::Ok,
            reason: None,
            processes,
        }
    }

    #[test]
    fn a_denied_process_is_filled_and_marked_ok_elevated() {
        let mut p = vec![denied(10, "Svc.exe")];
        let n = merge_processes(
            &mut p,
            &ok(vec![fact(10, r"C:\Windows\svc.EXE")]),
            Some(END),
            Duration::from_secs(5),
        );
        assert_eq!(n, 1);
        let p = &p[0];
        assert_eq!(p.open_status, OpenStatus::OkElevated);
        assert_eq!(p.path_status, PathStatus::Ok);
        assert_eq!(p.path.as_deref(), Some(r"C:\Windows\svc.EXE"));
        assert_eq!(p.start_time.as_deref(), Some("2026-11-08T09:00:00.000Z"));
        assert_eq!(p.cpu_time_total_ms, Some(1234.5));
        assert_eq!(p.working_set_bytes, Some(4096.0));
        assert_eq!((p.cpu_time_delta_ms, p.io_bytes_delta), (None, None));
        assert_eq!(p.signature.package, None, "package not reported");
    }

    /// A 3-hour-old process: 2% of its life is 216 s. Read later than that
    /// after the sample, its CPU total would overstate the lifetime average.
    #[test]
    fn a_cpu_total_read_too_late_for_the_lifetime_stays_null() {
        let run = |delay_s: u64, end: Option<&str>| {
            let mut p = vec![denied(10, "a.exe")];
            let f = ok(vec![fact(10, r"C:\x\a.exe")]);
            merge_processes(&mut p, &f, end, Duration::from_secs(delay_s));
            (p[0].open_status, p[0].cpu_time_total_ms)
        };
        assert_eq!(run(216, Some(END)), (OpenStatus::OkElevated, Some(1234.5)));
        assert_eq!(run(217, Some(END)), (OpenStatus::OkElevated, None));
        // No usable sample time: the delay cannot be bounded.
        assert_eq!(run(0, None), (OpenStatus::OkElevated, None));
        assert_eq!(run(0, Some("2026-11-08T12:00:00Z")).1, None);
    }

    #[test]
    fn only_denied_processes_with_the_same_pid_are_touched() {
        let mut opened = denied(10, "a.exe");
        opened.open_status = OpenStatus::Ok;
        opened.cpu_time_delta_ms = Some(5.0);
        let mut gone = denied(11, "b.exe");
        gone.open_status = OpenStatus::Unavailable;
        let mut p = vec![opened.clone(), gone.clone(), denied(12, "c.exe")];
        let facts = ok(vec![
            fact(10, r"C:\x\a.exe"),
            fact(11, r"C:\x\b.exe"),
            fact(13, r"C:\x\c.exe"),
        ]);
        assert_eq!(
            merge_processes(&mut p, &facts, Some(END), Duration::ZERO),
            0
        );
        assert_eq!(p[0], opened);
        assert_eq!(p[1], gone);
        assert_eq!(p[2].open_status, OpenStatus::NeedsAdmin);
    }

    #[test]
    fn pid_reuse_is_refused_by_name_and_by_start_time() {
        let mut p = vec![denied(10, "miner.exe"), denied(11, "x.exe")];
        let mut later = fact(11, r"C:\x\x.exe");
        later.start_time = Some("2026-11-08T12:00:00.001Z".into());
        let facts = ok(vec![fact(10, r"C:\Windows\notepad.exe"), later]);
        assert_eq!(
            merge_processes(&mut p, &facts, Some(END), Duration::ZERO),
            0
        );
        assert!(p.iter().all(|p| p.open_status == OpenStatus::NeedsAdmin));
    }

    #[test]
    fn malformed_pathless_and_duplicate_rows_merge_nothing() {
        let mut p = vec![
            denied(10, "a.exe"),
            denied(11, "b.exe"),
            denied(12, "c.exe"),
        ];
        let mut bad = fact(10, r"C:\x\a.exe");
        bad.cpu_time_total_ms = Some(-1.0);
        let mut pathless = fact(11, r"C:\x\b.exe");
        pathless.path = None;
        let facts = ok(vec![
            bad,
            pathless,
            fact(12, r"C:\x\c.exe"),
            fact(12, r"C:\y\c.exe"),
        ]);
        assert_eq!(
            merge_processes(&mut p, &facts, Some(END), Duration::ZERO),
            0
        );
        // A relative or device path is not a contract path either.
        for path in [r"a.exe", r"\\?\C:\a.exe"] {
            let mut p = vec![denied(10, "a.exe")];
            assert_eq!(
                merge_processes(&mut p, &ok(vec![fact(10, path)]), Some(END), Duration::ZERO),
                0
            );
        }
    }

    #[test]
    fn a_helper_that_could_not_list_merges_nothing() {
        let mut p = vec![denied(10, "a.exe")];
        let mut f = ok(vec![fact(10, r"C:\x\a.exe")]);
        f.status = Status::NeedsAdmin;
        assert_eq!(merge_processes(&mut p, &f, Some(END), Duration::ZERO), 0);
    }

    fn disk(id: Option<&str>) -> Disk {
        let (w, t, h, e) = elevated_disk_fields();
        Disk {
            device_id: id.map(str::to_owned),
            friendly_name: None,
            media_type: Some(4),
            bus_type: Some(17),
            size_bytes: None,
            health_status: Some(0),
            wear_pct: w,
            temperature_c: t,
            power_on_hours: h,
            read_errors_total: e,
            media_errors_total: no_media_errors(),
        }
    }

    fn row(id: &str) -> DiskCounters {
        DiskCounters {
            device_id: id.into(),
            wear_pct: Some(3.0),
            temperature_c: Some(41.0),
            power_on_hours: Some(900.0),
            read_errors_total: None,
        }
    }

    /// The first real run: one drive reports PowerOnHours, the other does
    /// not. Availability is per counter, not per disk: the missing one is
    /// unavailable and its neighbours are filled.
    #[test]
    fn a_missing_counter_never_drops_its_neighbours() {
        let mut d = vec![disk(Some("0")), disk(Some("1"))];
        let mut r0 = row("0");
        r0.wear_pct = Some(0.0);
        r0.temperature_c = Some(44.0);
        r0.power_on_hours = None;
        let mut r1 = row("1");
        r1.wear_pct = Some(0.0);
        r1.temperature_c = Some(27.0);
        r1.power_on_hours = Some(150.0);
        let r = DiskReliability {
            status: Status::Ok,
            reason: None,
            disks: vec![r1, r0],
        };
        merge_disks(&mut d, &r);
        assert_eq!(
            (d[0].wear_pct.value, d[0].temperature_c.value),
            (Some(0.0), Some(44.0))
        );
        assert_eq!(
            (d[0].power_on_hours.status, d[0].power_on_hours.reason),
            (Status::Unavailable, Some(Reason::NotSupported))
        );
        assert_eq!(d[1].power_on_hours.value, Some(150.0));
        assert_eq!(d[1].temperature_c.value, Some(27.0));
        assert_eq!(summary(&[], &d).disks_joined, 2);
    }

    #[test]
    fn the_summary_counts_what_the_run_measures() {
        let mut opened = denied(1, "a.exe");
        opened.open_status = OpenStatus::Ok;
        let mut gone = denied(2, "b.exe");
        gone.open_status = OpenStatus::Unavailable;
        let mut p = vec![
            opened,
            gone,
            denied(3, "c.exe"),
            denied(4, "d.exe"),
            denied(5, "e.exe"),
        ];
        let f = ok(vec![fact(3, r"C:\x\c.exe"), fact(4, r"C:\x\d.exe")]);
        // 3 h lifetime, 300 s late: over 2%, so both CPU totals are withheld.
        merge_processes(&mut p, &f, Some(END), Duration::from_secs(300));
        let mut disks = vec![disk(Some("0")), disk(Some("1"))];
        merge_disks(
            &mut disks,
            &DiskReliability {
                status: Status::Ok,
                reason: None,
                disks: vec![row("1")],
            },
        );
        assert_eq!(
            summary(&p, &disks),
            UnlockSummary {
                processes: 5,
                opened: 1,
                by_helper: 2,
                blocked: 1,
                gone: 1,
                cpu_withheld: 2,
                disks: 2,
                disks_joined: 1,
            }
        );
        // Before any merge, nothing counts as joined.
        assert_eq!(summary(&[], &[disk(Some("0"))]).disks_joined, 0);
    }

    #[test]
    fn disks_join_on_device_id() {
        let mut d = vec![disk(Some("0")), disk(Some("1")), disk(None)];
        let r = DiskReliability {
            status: Status::Ok,
            reason: None,
            disks: vec![row("0")],
        };
        merge_disks(&mut d, &r);
        assert_eq!(d[0].wear_pct.value, Some(3.0));
        assert_eq!(d[0].temperature_c.value, Some(41.0));
        assert_eq!(d[0].power_on_hours.value, Some(900.0));
        assert_eq!(
            (d[0].read_errors_total.status, d[0].read_errors_total.reason),
            (Status::Unavailable, Some(Reason::NotSupported))
        );
        for x in &d[1..] {
            assert_eq!(
                (x.wear_pct.status, x.wear_pct.reason),
                (Status::Unavailable, Some(Reason::NotPresent))
            );
        }
    }

    #[test]
    fn a_device_id_reported_twice_joins_nothing() {
        let mut d = vec![disk(Some("0"))];
        let r = DiskReliability {
            status: Status::Ok,
            reason: None,
            disks: vec![row("0"), row("0")],
        };
        merge_disks(&mut d, &r);
        assert_eq!(d[0].wear_pct.reason, Some(Reason::NotPresent));
    }

    #[test]
    fn disk_needs_admin_keeps_and_failure_explains() {
        let mut d = vec![disk(Some("0"))];
        let before = d.clone();
        let mut r = DiskReliability {
            status: Status::NeedsAdmin,
            reason: Some(Reason::AccessDenied),
            disks: vec![row("0")],
        };
        merge_disks(&mut d, &r);
        assert_eq!(d, before);
        r.status = Status::Unavailable;
        r.reason = Some(Reason::Timeout);
        merge_disks(&mut d, &r);
        assert_eq!(
            (d[0].wear_pct.status, d[0].wear_pct.reason),
            (Status::Unavailable, Some(Reason::Timeout))
        );
    }

    /// ADR 0030: what the collector read itself survives the helper, and a
    /// helper that failed never erases it.
    #[test]
    fn the_helper_only_fills_what_the_collector_did_not_read() {
        let mut d = vec![disk(Some("0"))];
        d[0].wear_pct = Field::ok(7.0, "own");
        let mut r = DiskReliability {
            status: Status::Unavailable,
            reason: Some(Reason::Timeout),
            disks: vec![],
        };
        merge_disks(&mut d, &r);
        assert_eq!(d[0].wear_pct, Field::ok(7.0, "own"));
        r.status = Status::Ok;
        r.disks = vec![row("0")];
        merge_disks(&mut d, &r);
        assert_eq!(d[0].wear_pct, Field::ok(7.0, "own"));
        assert_eq!(d[0].temperature_c.value, Some(41.0));

        let mut own = Tpm::needs_admin();
        own.present = Field::ok(true, "own");
        own.spec_version = Field::ok("2.0".into(), "own");
        merge_tpm(&mut own, &t(Some(true), Some(true), Some("2.0, 0, 1.59")));
        assert_eq!(own.spec_version.value.as_deref(), Some("2.0"));
        assert_eq!(own.enabled.value, Some(true));
    }

    fn t(present: Option<bool>, enabled: Option<bool>, spec: Option<&str>) -> TpmStatus {
        TpmStatus {
            status: Status::Ok,
            reason: None,
            present,
            enabled,
            spec_version: spec.map(str::to_owned),
        }
    }

    #[test]
    fn tpm_values_pass_raw_and_absence_is_not_present() {
        let got = tpm(&t(Some(true), Some(true), Some("2.0, 0, 1.59"))).unwrap();
        assert_eq!(got.present.value, Some(true));
        assert_eq!(got.enabled.value, Some(true));
        assert_eq!(got.spec_version.value.as_deref(), Some("2.0, 0, 1.59"));
        assert_eq!(got.present.source, TPM_SOURCE);

        let none = tpm(&t(Some(false), None, None)).unwrap();
        assert_eq!(none.present.value, Some(false));
        assert_eq!(none.enabled.reason, Some(Reason::NotPresent));
        assert_eq!(none.spec_version.reason, Some(Reason::NotPresent));

        let mut denied = t(None, None, None);
        denied.status = Status::NeedsAdmin;
        assert!(tpm(&denied).is_none());
        denied.status = Status::Unavailable;
        denied.reason = None;
        assert_eq!(
            tpm(&denied).unwrap().present.reason,
            Some(Reason::QueryFailed)
        );
    }
}
