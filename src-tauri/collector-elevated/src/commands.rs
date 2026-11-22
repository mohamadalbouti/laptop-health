//! What the helper does for each command (ADR 0013 §1). Read-only, and
//! nothing here takes an input: the queries, class names and namespaces
//! are constants, and `GetProcessFacts` covers every process or none.
//!
//! The helper never opens a program's file: no signature check, no
//! version resource, no write probe. Those run in the non-elevated client
//! on the paths returned here.
//!
//! A helper that is not elevated answers `needs_admin` for everything
//! without asking the system (ADR 0013 §9): an unprivileged WMI query can
//! come back empty instead of denied, and "no TPM" must never be said
//! because the question was not allowed.

#![forbid(unsafe_code)]

use lh_collector::elevation::protocol::{
    Command, DiskCounters, DiskReliability, ERROR_RESPONSE, MAX_RESPONSE_BYTES, ProcessFact,
    ProcessFacts, TpmStatus,
};
use lh_collector::ffi::wmi::{Row, Wmi};
use lh_collector::ffi::{self, OsError};
use lh_collector::model::{Reason, Status};
use lh_collector::parse::{iso_from_filetime, win32_path};
use lh_collector::stage::Deadline;
use std::time::Duration;

pub const STORAGE_NAMESPACE: &str = r"ROOT\Microsoft\Windows\Storage";
pub const DISK_QUERY: &str = "SELECT DeviceId, Wear, Temperature, PowerOnHours, ReadErrorsTotal FROM MSFT_StorageReliabilityCounter";
pub const DISK_PROPS: [&str; 5] = [
    "DeviceId",
    "Wear",
    "Temperature",
    "PowerOnHours",
    "ReadErrorsTotal",
];
pub const TPM_NAMESPACE: &str = r"ROOT\CIMV2\Security\MicrosoftTpm";
pub const TPM_QUERY: &str = "SELECT IsEnabled_InitialValue, SpecVersion FROM Win32_Tpm";
pub const TPM_PROPS: [&str; 2] = ["IsEnabled_InitialValue", "SpecVersion"];

/// Budget for one WMI query inside the helper's 30-second life.
const WMI_BUDGET: Duration = Duration::from_secs(8);

fn failure(e: OsError) -> (Status, Option<Reason>) {
    match e {
        OsError::AccessDenied => (Status::NeedsAdmin, Some(Reason::AccessDenied)),
        OsError::NotFound => (Status::Unavailable, Some(Reason::NotPresent)),
        OsError::Timeout => (Status::Unavailable, Some(Reason::Timeout)),
        OsError::Other(_) => (Status::Unavailable, Some(Reason::QueryFailed)),
    }
}

const NOT_ELEVATED: (Status, Option<Reason>) = (Status::NeedsAdmin, Some(Reason::AccessDenied));

fn query(ns: &str, wql: &str, props: &[&str]) -> Result<Vec<Row>, OsError> {
    let _com = ffi::com::init();
    Wmi::connect(ns)?.query(wql, props, &Deadline::after(WMI_BUDGET))
}

/// Rows of MSFT_StorageReliabilityCounter, raw. A row without a DeviceId
/// cannot be joined to a disk and is dropped.
pub fn disk_rows(rows: &[Row]) -> Vec<DiskCounters> {
    rows.iter()
        .filter_map(|r| {
            Some(DiskCounters {
                device_id: r.get("DeviceId").str().filter(|s| !s.is_empty())?,
                wear_pct: r.get("Wear").f64(),
                temperature_c: r.get("Temperature").f64(),
                power_on_hours: r.get("PowerOnHours").f64(),
                read_errors_total: r.get("ReadErrorsTotal").f64(),
            })
        })
        .collect()
}

pub fn disk_reliability(elevated: bool) -> DiskReliability {
    if !elevated {
        return DiskReliability {
            status: NOT_ELEVATED.0,
            reason: NOT_ELEVATED.1,
            disks: Vec::new(),
        };
    }
    match query(STORAGE_NAMESPACE, DISK_QUERY, &DISK_PROPS) {
        Ok(rows) => DiskReliability {
            status: Status::Ok,
            reason: None,
            disks: disk_rows(&rows),
        },
        Err(e) => {
            let (status, reason) = failure(e);
            DiskReliability {
                status,
                reason,
                disks: Vec::new(),
            }
        }
    }
}

/// Win32_Tpm: no instance means no TPM the OS can see; the values are
/// passed raw (SpecVersion is a comma-separated string).
pub fn tpm_from_rows(rows: &[Row]) -> TpmStatus {
    let first = rows.first();
    TpmStatus {
        status: Status::Ok,
        reason: None,
        present: Some(first.is_some()),
        enabled: first.and_then(|r| r.get("IsEnabled_InitialValue").bool()),
        spec_version: first
            .and_then(|r| r.get("SpecVersion").str())
            .filter(|s| !s.trim().is_empty()),
    }
}

pub fn tpm_status(elevated: bool) -> TpmStatus {
    let empty = |(status, reason): (Status, Option<Reason>)| TpmStatus {
        status,
        reason,
        present: None,
        enabled: None,
        spec_version: None,
    };
    if !elevated {
        return empty(NOT_ELEVATED);
    }
    match query(TPM_NAMESPACE, TPM_QUERY, &TPM_PROPS) {
        Ok(rows) => tpm_from_rows(&rows),
        Err(e) => empty(failure(e)),
    }
}

/// Every process this helper can open with PROCESS_QUERY_LIMITED_INFORMATION.
pub fn process_facts(elevated: bool) -> ProcessFacts {
    if !elevated {
        return ProcessFacts {
            status: NOT_ELEVATED.0,
            reason: NOT_ELEVATED.1,
            processes: Vec::new(),
        };
    }
    let list = match ffi::process::list() {
        Ok(l) => l,
        Err(e) => {
            let (status, reason) = failure(e);
            return ProcessFacts {
                status,
                reason,
                processes: Vec::new(),
            };
        }
    };
    let processes = list
        .iter()
        .filter_map(|p| {
            let h = ffi::process::open(p.pid).ok()?;
            let f = h.facts();
            Some(ProcessFact {
                pid: p.pid,
                path: h.image_path().ok().and_then(|raw| win32_path(&raw)),
                start_time: f.creation.and_then(iso_from_filetime),
                cpu_time_total_ms: f.cpu_100ns.map(|t| t as f64 / 10_000.0),
                working_set_bytes: f.working_set.map(|v| v as f64),
            })
        })
        .filter(ProcessFact::is_well_formed)
        .collect();
    ProcessFacts {
        status: Status::Ok,
        reason: None,
        processes,
    }
}

/// The JSON for one command. A reply that would exceed the response limit
/// is replaced by an "unavailable" reply with no data: all or nothing.
pub fn respond(c: Command, elevated: bool) -> Vec<u8> {
    let json = match c {
        Command::GetDiskReliability => serde_json::to_vec(&disk_reliability(elevated)),
        Command::GetTpmStatus => serde_json::to_vec(&tpm_status(elevated)),
        Command::GetProcessFacts => {
            let facts = process_facts(elevated);
            match serde_json::to_vec(&facts) {
                Ok(v) if v.len() as u64 <= u64::from(MAX_RESPONSE_BYTES) => Ok(v),
                _ => serde_json::to_vec(&ProcessFacts {
                    status: Status::Unavailable,
                    reason: Some(Reason::QueryFailed),
                    processes: Vec::new(),
                }),
            }
        }
        Command::Shutdown => Ok(Vec::new()),
    };
    json.unwrap_or_else(|_| ERROR_RESPONSE.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use lh_collector::ffi::wmi::Val;
    use std::collections::BTreeMap;

    fn row(pairs: &[(&str, Val)]) -> Row {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.clone()))
            .collect::<BTreeMap<_, _>>()
            .into()
    }

    #[test]
    fn the_queries_are_constants_naming_their_columns() {
        for (q, props) in [(DISK_QUERY, &DISK_PROPS[..]), (TPM_QUERY, &TPM_PROPS[..])] {
            assert!(!q.contains('*'), "no SELECT *: {q}");
            for p in props {
                assert!(q.contains(p), "{p} in {q}");
            }
        }
        assert!(DISK_QUERY.ends_with("FROM MSFT_StorageReliabilityCounter"));
        assert!(TPM_QUERY.ends_with("FROM Win32_Tpm"));
    }

    #[test]
    fn disk_rows_are_raw_and_need_a_device_id() {
        let rows = [
            row(&[
                ("DeviceId", Val::Str("0".into())),
                ("Wear", Val::Int(3)),
                ("Temperature", Val::Int(41)),
                ("PowerOnHours", Val::Int(1234)),
                ("ReadErrorsTotal", Val::Str("0".into())),
            ]),
            row(&[("DeviceId", Val::Str("1".into()))]),
            row(&[("Wear", Val::Int(9))]),
        ];
        let d = disk_rows(&rows);
        assert_eq!(d.len(), 2);
        assert_eq!(
            d[0],
            DiskCounters {
                device_id: "0".into(),
                wear_pct: Some(3.0),
                temperature_c: Some(41.0),
                power_on_hours: Some(1234.0),
                read_errors_total: Some(0.0),
            }
        );
        assert_eq!(d[1].wear_pct, None);
    }

    #[test]
    fn tpm_rows() {
        let none = tpm_from_rows(&[]);
        assert_eq!((none.present, none.enabled), (Some(false), None));
        let t = tpm_from_rows(&[row(&[
            ("IsEnabled_InitialValue", Val::Bool(true)),
            ("SpecVersion", Val::Str("2.0, 0, 1.59".into())),
        ])]);
        assert_eq!(t.present, Some(true));
        assert_eq!(t.enabled, Some(true));
        assert_eq!(t.spec_version.as_deref(), Some("2.0, 0, 1.59"));
    }

    #[test]
    fn a_helper_without_elevation_asks_nothing_and_says_needs_admin() {
        for c in [
            Command::GetDiskReliability,
            Command::GetTpmStatus,
            Command::GetProcessFacts,
        ] {
            let v: serde_json::Value = serde_json::from_slice(&respond(c, false)).unwrap();
            assert_eq!(v["status"], "needs_admin", "{c:?}");
            assert_eq!(v["reason"], "access_denied", "{c:?}");
        }
        let t = tpm_status(false);
        assert_eq!(t.present, None, "never 'no TPM' for a question not asked");
    }
}
