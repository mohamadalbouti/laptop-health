//! What the helper does for each command (ADR 0013 §1). Read-only, and
//! nothing here takes an input: no value from outside the helper enters a
//! query. The queries, class names and namespaces are constants; the one
//! template (a disk's counters) takes only a disk path this helper read
//! from WMI in the same command, after an allowlist (`DiskPath`).
//! `GetProcessFacts` covers every process or none.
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
/// The disks, with their key (`ObjectId`) so that WMI fills `__RELPATH`.
pub const DISK_QUERY: &str = "SELECT DeviceId, ObjectId FROM MSFT_PhysicalDisk";
pub const DISK_PROPS: [&str; 2] = ["DeviceId", "__RELPATH"];
/// The counters of one disk, through the association the system's own
/// `Get-StorageReliabilityCounter` uses (ADR 0013 addendum). A constant
/// template; the only thing put in it is a `DiskPath`.
pub const COUNTER_QUERY_HEAD: &str = "ASSOCIATORS OF {";
pub const COUNTER_QUERY_TAIL: &str = "} WHERE AssocClass = MSFT_PhysicalDiskToStorageReliabilityCounter ResultClass = MSFT_StorageReliabilityCounter";
pub const COUNTER_PROPS: [&str; 4] = ["Wear", "Temperature", "PowerOnHours", "ReadErrorsTotal"];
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

/// Longest disk path accepted. Real ones are about 200 characters.
const MAX_DISK_PATH: usize = 1024;
/// A disk path the allowlist refused: the disk command fails as a whole
/// (`query_failed`) rather than call one disk's counters "not present".
const REFUSED_PATH: OsError = OsError::Other(0x8000_FFFFu32 as i32); // E_UNEXPECTED

/// A `MSFT_PhysicalDisk.__RELPATH` that passed the allowlist (ADR 0013 §1).
///
/// It can only be made by `DiskPath::check` from a row this module just
/// read from WMI, and only `counters_with` does that, inside one command.
/// It is not `Clone`, not serializable and never leaves the call: a path
/// is never stored, passed in from elsewhere or read from a file.
pub struct DiskPath(String);

impl DiskPath {
    /// Allowlist, not denylist: the path must be exactly
    /// `MSFT_PhysicalDisk.ObjectId="<value>"`, every character must be one
    /// of `A-Z a-z 0-9 _ . = " { } \ / : -`, and inside the value:
    /// - `\` only as the escapes `\\` and `\"`, so no `"` ends it early;
    /// - `{` only as a group of hex digits and `-` closed by `}`, so no
    ///   `}` can close the `ASSOCIATORS OF {...}` braces.
    ///
    /// Anything else (a space, a quote of another kind, a non-ASCII
    /// letter, a control character) is refused.
    fn check(raw: &str) -> Option<Self> {
        const PREFIX: &str = "MSFT_PhysicalDisk.ObjectId=\"";
        let allowed = |c: char| c.is_ascii_alphanumeric() || "_.=\"{}\\/:-".contains(c);
        if raw.len() > MAX_DISK_PATH || !raw.chars().all(allowed) {
            return None;
        }
        let value = raw.strip_prefix(PREFIX)?.strip_suffix('"')?;
        let mut it = value.chars();
        let mut any = false;
        while let Some(c) = it.next() {
            any = true;
            match c {
                '\\' => match it.next() {
                    Some('\\' | '"') => {}
                    _ => return None,
                },
                '"' | '}' => return None,
                '{' => {
                    let mut n = 0;
                    loop {
                        match it.next() {
                            Some('}') if n > 0 => break,
                            Some(h) if h.is_ascii_hexdigit() || h == '-' => n += 1,
                            _ => return None,
                        }
                    }
                }
                _ => {}
            }
        }
        any.then(|| Self(raw.to_owned()))
    }

    fn counter_query(&self) -> String {
        format!("{COUNTER_QUERY_HEAD}{}{COUNTER_QUERY_TAIL}", self.0)
    }
}

/// The counter rows of one disk, raw, under the disk's own DeviceId: the
/// association is the join. A disk with no counter instance gets no row
/// (the client says `not_present`); one with several gets several, which
/// the client refuses to join.
fn counter_rows(device_id: &str, rows: &[Row]) -> Vec<DiskCounters> {
    rows.iter()
        .map(|r| DiskCounters {
            device_id: device_id.to_owned(),
            wear_pct: r.get("Wear").f64(),
            temperature_c: r.get("Temperature").f64(),
            power_on_hours: r.get("PowerOnHours").f64(),
            read_errors_total: r.get("ReadErrorsTotal").f64(),
        })
        .collect()
}

/// The disks, then each disk's counters, all through `query` (one WMI
/// connection in the real helper). A disk without a DeviceId cannot be
/// joined by the client and is skipped; a refused path fails the command.
fn counters_with(
    mut query: impl FnMut(&str, &[&str]) -> Result<Vec<Row>, OsError>,
) -> Result<Vec<DiskCounters>, OsError> {
    let disks = query(DISK_QUERY, &DISK_PROPS)?;
    let mut out = Vec::new();
    for d in &disks {
        let Some(id) = d.get("DeviceId").str().filter(|s| !s.is_empty()) else {
            continue;
        };
        let path = d
            .get("__RELPATH")
            .str()
            .and_then(|p| DiskPath::check(&p))
            .ok_or(REFUSED_PATH)?;
        let rows = query(&path.counter_query(), &COUNTER_PROPS)?;
        out.extend(counter_rows(&id, &rows));
    }
    Ok(out)
}

fn disk_counters() -> Result<Vec<DiskCounters>, OsError> {
    let _com = ffi::com::init();
    let wmi = Wmi::connect(STORAGE_NAMESPACE)?;
    let deadline = Deadline::after(WMI_BUDGET);
    counters_with(|wql, props| wmi.query(wql, props, &deadline))
}

pub fn disk_reliability(elevated: bool) -> DiskReliability {
    if !elevated {
        return DiskReliability {
            status: NOT_ELEVATED.0,
            reason: NOT_ELEVATED.1,
            disks: Vec::new(),
        };
    }
    match disk_counters() {
        Ok(disks) => DiskReliability {
            status: Status::Ok,
            reason: None,
            disks,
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
        assert!(!TPM_QUERY.contains('*'));
        for p in TPM_PROPS {
            assert!(TPM_QUERY.contains(p), "{p} in {TPM_QUERY}");
        }
        assert!(TPM_QUERY.ends_with("FROM Win32_Tpm"));
        assert_eq!(
            DISK_QUERY,
            "SELECT DeviceId, ObjectId FROM MSFT_PhysicalDisk"
        );
        assert_eq!(COUNTER_QUERY_HEAD, "ASSOCIATORS OF {");
        assert!(
            COUNTER_QUERY_TAIL
                .starts_with("} WHERE AssocClass = MSFT_PhysicalDiskToStorageReliabilityCounter ")
        );
        assert!(COUNTER_QUERY_TAIL.ends_with("ResultClass = MSFT_StorageReliabilityCounter"));
    }

    /// The shape of a real `MSFT_PhysicalDisk.__RELPATH`, with a made-up
    /// machine name and made-up ids.
    fn path(n: u8) -> String {
        format!(
            r#"MSFT_PhysicalDisk.ObjectId="{{1}}\\\\HOST\\root/Microsoft/Windows/Storage/Providers_v2\\SPACES_PhysicalDisk.ObjectId=\"{{00000000-0000-0000-0000-00000000000{n}}}:PD:{{aBcD-0{n}}}\"""#
        )
    }

    #[test]
    fn a_real_disk_path_passes_the_allowlist() {
        for n in 0..3 {
            let p = path(n);
            let q = DiskPath::check(&p).expect("accepted").counter_query();
            assert_eq!(q, format!("{COUNTER_QUERY_HEAD}{p}{COUNTER_QUERY_TAIL}"));
        }
    }

    #[test]
    fn anything_outside_the_allowlist_is_refused() {
        let good = path(1);
        let value = |v: &str| format!("MSFT_PhysicalDisk.ObjectId=\"{v}\"");
        let refused = [
            String::new(),
            value(""),
            // Another class, or no key.
            good.replacen("MSFT_PhysicalDisk", "MSFT_Disk", 1),
            good.replacen(".ObjectId=", "=", 1),
            "MSFT_PhysicalDisk=@".to_owned(),
            // The injections: close the value, then the braces.
            value(r#"x"} WHERE AssocClass = Win32_Process"#),
            value(r"x\"),
            value(r"x\n"),
            value("x}"),
            value("{x}"),
            value("{}"),
            value("{1"),
            value("{1{2}}"),
            // Characters that are not on the list at all.
            value("a b"),
            value("a'b"),
            value("a`b"),
            value("a;b"),
            value("a\u{0}b"),
            value("a\tb"),
            value("a\u{202E}b"),
            value("\u{0627}"),
            value("a\u{FF5D}b"), // fullwidth right brace
            format!("{good} "),
            format!("{good}\n"),
            // Over the length cap.
            value(&"a".repeat(MAX_DISK_PATH)),
        ];
        for r in &refused {
            assert!(DiskPath::check(r).is_none(), "accepted: {r:?}");
        }
        assert!(DiskPath::check(&value(r#"a\\b\"c{0f-A}"#)).is_some());
    }

    /// A WMI stand-in: the disk query answers `disks`, each association
    /// query answers the counters registered for that exact path. Every
    /// query is recorded.
    struct FakeWmi {
        disks: Vec<Row>,
        counters: Vec<(String, Vec<Row>)>,
        asked: Vec<String>,
    }

    impl FakeWmi {
        fn query(&mut self, wql: &str, props: &[&str]) -> Result<Vec<Row>, OsError> {
            self.asked.push(wql.to_owned());
            if wql == DISK_QUERY {
                assert_eq!(props, DISK_PROPS);
                return Ok(self.disks.clone());
            }
            assert_eq!(props, COUNTER_PROPS);
            Ok(self
                .counters
                .iter()
                .find(|(p, _)| format!("{COUNTER_QUERY_HEAD}{p}{COUNTER_QUERY_TAIL}") == wql)
                .map(|(_, r)| r.clone())
                .unwrap_or_default())
        }
    }

    fn disk(id: Option<&str>, p: &str) -> Row {
        let mut pairs = vec![("__RELPATH", Val::Str(p.into()))];
        if let Some(id) = id {
            pairs.push(("DeviceId", Val::Str(id.into())));
        }
        row(&pairs)
    }

    #[test]
    fn counters_come_through_each_disks_association() {
        // The first real run's shape: disk 0 has no PowerOnHours, disk 1
        // has all three; disk 2 has no counter instance at all.
        let mut wmi = FakeWmi {
            disks: vec![
                disk(Some("0"), &path(0)),
                disk(Some("1"), &path(1)),
                disk(Some("2"), &path(2)),
                disk(None, &path(3)),
            ],
            counters: vec![
                (
                    path(0),
                    vec![row(&[
                        ("Wear", Val::Int(0)),
                        ("Temperature", Val::Int(44)),
                        ("PowerOnHours", Val::Null),
                    ])],
                ),
                (
                    path(1),
                    vec![row(&[
                        ("Wear", Val::Int(0)),
                        ("Temperature", Val::Int(27)),
                        ("PowerOnHours", Val::Str("150".into())),
                        ("ReadErrorsTotal", Val::Str("0".into())),
                    ])],
                ),
            ],
            asked: Vec::new(),
        };
        let d = counters_with(|q, p| wmi.query(q, p)).unwrap();
        assert_eq!(
            d,
            [
                DiskCounters {
                    device_id: "0".into(),
                    wear_pct: Some(0.0),
                    temperature_c: Some(44.0),
                    power_on_hours: None,
                    read_errors_total: None,
                },
                DiskCounters {
                    device_id: "1".into(),
                    wear_pct: Some(0.0),
                    temperature_c: Some(27.0),
                    power_on_hours: Some(150.0),
                    read_errors_total: Some(0.0),
                },
            ]
        );
        // The disk query, then one association per joinable disk, each
        // built only from the path that disk query returned.
        let expected: Vec<String> = std::iter::once(DISK_QUERY.to_owned())
            .chain((0..3).map(|n| format!("{COUNTER_QUERY_HEAD}{}{COUNTER_QUERY_TAIL}", path(n))))
            .collect();
        assert_eq!(wmi.asked, expected);
    }

    #[test]
    fn a_refused_path_fails_the_command_before_any_association_query() {
        let mut wmi = FakeWmi {
            disks: vec![
                disk(Some("0"), &path(0)),
                disk(
                    Some("1"),
                    r#"MSFT_PhysicalDisk.ObjectId="x"} WHERE AssocClass = Win32_Process"#,
                ),
            ],
            counters: Vec::new(),
            asked: Vec::new(),
        };
        let e = counters_with(|q, p| wmi.query(q, p)).unwrap_err();
        assert_eq!(failure(e), (Status::Unavailable, Some(Reason::QueryFailed)));
        assert!(wmi.asked.iter().all(|q| !q.contains("Win32_Process")));
        // A disk without __RELPATH fails the same way.
        let mut wmi = FakeWmi {
            disks: vec![row(&[("DeviceId", Val::Str("0".into()))])],
            counters: Vec::new(),
            asked: Vec::new(),
        };
        assert!(counters_with(|q, p| wmi.query(q, p)).is_err());
        assert_eq!(wmi.asked, [DISK_QUERY]);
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
