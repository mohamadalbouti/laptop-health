//! The app's own files (ADR 0007, ADR 0014 §A.11, §B): `prefs.json` and
//! `history.jsonl` in `%LOCALAPPDATA%\laptop-health\`, each created with a
//! DACL that grants the current user alone (SPEC-SECURITY §8).
//!
//! The UI never names a path: the folder and both file names are fixed
//! here. What the UI sends is parsed into fixed structs with
//! `deny_unknown_fields`, every value checked against a closed set or a
//! range, and the file is written from the parsed struct, never from the
//! UI's bytes.

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub const PREFS_FILE: &str = "prefs.json";
pub const PREFS_TMP: &str = "prefs.json.tmp";
pub const HISTORY_FILE: &str = "history.jsonl";
/// Beyond this the history stops growing instead of filling the disk.
pub const HISTORY_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// A prefs file larger than this is not ours.
const PREFS_MAX_BYTES: u64 = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    En,
    Ar,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Auto,
    Light,
    Dark,
}

/// The saved choices (ADR 0014 §A.11, §C.1). `profile` and `aiUsage` are
/// keys of `src/data/work-profiles.json`, checked against that file as
/// embedded at build time, so each list has one source.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Prefs {
    pub lang: Lang,
    pub theme: Theme,
    pub profile: String,
    pub ai_usage: String,
}

const WORK_PROFILES: &str = include_str!("../../src/data/work-profiles.json");

/// The `key` of every entry of one list in the embedded reference data.
fn keys_of(list: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(WORK_PROFILES) else {
        return Vec::new();
    };
    v.get(list)
        .and_then(|p| p.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|p| p.get("key").and_then(|k| k.as_str()).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// The work-type keys.
pub fn profile_keys() -> Vec<String> {
    keys_of("profiles")
}

/// The AI-usage keys (SPEC-WINDOWS-V1 §4.3).
pub fn ai_usage_keys() -> Vec<String> {
    keys_of("aiUsage")
}

impl Prefs {
    pub fn valid(&self) -> bool {
        profile_keys().contains(&self.profile) && ai_usage_keys().contains(&self.ai_usage)
    }
}

/// Parse prefs from bytes: `None` for anything that is not exactly a valid
/// prefs object (unknown field, unknown value, wrong type, too large).
pub fn parse_prefs(bytes: &[u8]) -> Option<Prefs> {
    if bytes.len() as u64 > PREFS_MAX_BYTES {
        return None;
    }
    let p: Prefs = serde_json::from_slice(bytes).ok()?;
    p.valid().then_some(p)
}

/// One history line (ADR 0007 §6): aggregate numbers only. No name, no
/// path, no address, no text. Built by the engine (`src/engine/history.ts`),
/// checked here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HistoryRecord {
    pub schema_version: u32,
    pub collected_at_ms: Option<i64>,
    /// 1 when the round ran with the elevated helper (Unlock), else 0.
    pub elevated: u8,
    pub ram_used_pct: Option<f64>,
    pub cpu_load_pct: Option<f64>,
    pub disk_busy_pct: Option<f64>,
    pub battery_health_pct: Option<f64>,
    pub uptime_hours: Option<f64>,
    pub processes: Option<u32>,
    pub review: u32,
    pub strong: u32,
    pub pool_port: u32,
    pub needs_admin_fields: u32,
}

pub const HISTORY_SCHEMA_VERSION: u32 = 1;
/// 2000-01-01 and 2200-01-01, in Unix ms.
const MS_MIN: i64 = 946_684_800_000;
const MS_MAX: i64 = 7_258_118_400_000;

fn in_range(v: Option<f64>, lo: f64, hi: f64) -> bool {
    v.is_none_or(|x| x.is_finite() && (lo..=hi).contains(&x))
}

impl HistoryRecord {
    pub fn valid(&self) -> bool {
        const COUNT_MAX: u32 = 1_000_000;
        self.schema_version == HISTORY_SCHEMA_VERSION
            && self.collected_at_ms.is_none_or(|t| (MS_MIN..=MS_MAX).contains(&t))
            && self.elevated <= 1
            && in_range(self.ram_used_pct, 0.0, 100.0)
            && in_range(self.cpu_load_pct, 0.0, 100.0)
            && in_range(self.disk_busy_pct, 0.0, 100.0)
            // Full-charge capacity can read above the design capacity.
            && in_range(self.battery_health_pct, 0.0, 200.0)
            && in_range(self.uptime_hours, 0.0, 1_000_000.0)
            && self.processes.is_none_or(|n| n <= COUNT_MAX)
            && [self.review, self.strong, self.pool_port, self.needs_admin_fields]
                .iter()
                .all(|n| *n <= COUNT_MAX)
    }
}

/// The protected DACL for a data file: one allow ACE, full access, for
/// `user_sid`. `None` unless the SID is a plain `S-1-...` string, so no
/// other ACE can be smuggled into the descriptor.
pub fn file_sddl(user_sid: &str) -> Option<String> {
    let well_formed = user_sid.strip_prefix("S-1-").is_some_and(|rest| {
        !rest.is_empty()
            && rest
                .split('-')
                .all(|c| !c.is_empty() && c.bytes().all(|b| b.is_ascii_digit()))
    });
    well_formed.then(|| format!("D:P(A;;FA;;;{user_sid})"))
}

/// Creates a new, empty file that only the current user can open. Fails if
/// the file exists. On Windows this is the FFI call; the trait lets tests
/// run the file logic in a temporary folder.
pub trait CreatePrivate {
    fn create_private(&self, path: &Path) -> io::Result<()>;
}

/// The data folder and its two files.
pub struct Store<C: CreatePrivate> {
    pub dir: PathBuf,
    pub create: C,
}

impl<C: CreatePrivate> Store<C> {
    pub fn read_prefs(&self) -> Option<Prefs> {
        let path = self.dir.join(PREFS_FILE);
        let meta = std::fs::metadata(&path).ok()?;
        if !meta.is_file() || meta.len() > PREFS_MAX_BYTES {
            return None;
        }
        parse_prefs(&std::fs::read(path).ok()?)
    }

    /// Write to a fresh private temporary file, then rename it over the
    /// old one: a crash leaves the old prefs or the new, never half.
    pub fn write_prefs(&self, p: &Prefs) -> io::Result<()> {
        if !p.valid() {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        let json = serde_json::to_vec(p).map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?;
        let tmp = self.dir.join(PREFS_TMP);
        remove_if_present(&tmp)?;
        self.create.create_private(&tmp)?;
        {
            let mut f = OpenOptions::new().write(true).truncate(true).open(&tmp)?;
            f.write_all(&json)?;
            f.sync_all()?;
        }
        std::fs::rename(&tmp, self.dir.join(PREFS_FILE))
    }

    /// Append one record. `Ok(false)`: the file reached its cap and the
    /// record was dropped.
    pub fn append_history(&self, r: &HistoryRecord) -> io::Result<bool> {
        if !r.valid() {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        let path = self.dir.join(HISTORY_FILE);
        match std::fs::metadata(&path) {
            Ok(m) if !m.is_file() => return Err(io::Error::from(io::ErrorKind::InvalidInput)),
            Ok(m) if m.len() >= HISTORY_MAX_BYTES => return Ok(false),
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => self.create.create_private(&path)?,
            Err(e) => return Err(e),
        }
        let mut line =
            serde_json::to_vec(r).map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?;
        line.push(b'\n');
        let mut f = OpenOptions::new().append(true).open(&path)?;
        f.write_all(&line)?;
        Ok(true)
    }

    /// "Delete all data" (ADR 0007 §5, ADR 0014 §A.15).
    pub fn delete_all(&self) -> io::Result<()> {
        for name in [HISTORY_FILE, PREFS_FILE, PREFS_TMP] {
            remove_if_present(&self.dir.join(name))?;
        }
        Ok(())
    }
}

fn remove_if_present(p: &Path) -> io::Result<()> {
    match std::fs::remove_file(p) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Plain file creation, for tests: the DACL is the FFI's job.
    struct Plain;
    impl CreatePrivate for Plain {
        fn create_private(&self, path: &Path) -> io::Result<()> {
            OpenOptions::new().write(true).create_new(true).open(path).map(|_| ())
        }
    }

    fn store(tag: &str) -> Store<Plain> {
        let dir = std::env::temp_dir().join(format!("lh-data-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Store { dir, create: Plain }
    }

    fn prefs() -> Prefs {
        Prefs { lang: Lang::Ar, theme: Theme::Dark, profile: "virt_lab".into(), ai_usage: "local".into() }
    }

    fn record() -> HistoryRecord {
        HistoryRecord {
            schema_version: 1,
            collected_at_ms: Some(1_780_000_000_000),
            elevated: 0,
            ram_used_pct: Some(48.5),
            cpu_load_pct: Some(12.0),
            disk_busy_pct: None,
            battery_health_pct: Some(72.0),
            uptime_hours: Some(30.0),
            processes: Some(255),
            review: 1,
            strong: 0,
            pool_port: 0,
            needs_admin_fields: 9,
        }
    }

    #[test]
    fn profile_keys_come_from_the_reference_data() {
        let keys = profile_keys();
        for k in ["office", "dev", "virt_lab", "media", "design3d", "datasci", "gaming", "general"] {
            assert!(keys.iter().any(|x| x == k), "{k} missing from {keys:?}");
        }
        assert_eq!(keys.len(), 8);
        assert_eq!(ai_usage_keys(), ["none", "cloud", "agents", "local"]);
    }

    #[test]
    fn prefs_parse_only_exact_valid_objects() {
        assert_eq!(
            parse_prefs(br#"{"lang":"ar","theme":"dark","profile":"virt_lab","aiUsage":"local"}"#),
            Some(prefs())
        );
        for bad in [
            &br#"{"lang":"fr","theme":"dark","profile":"office","aiUsage":"cloud"}"#[..],
            br#"{"lang":"en","theme":"blue","profile":"office","aiUsage":"cloud"}"#,
            br#"{"lang":"en","theme":"auto","profile":"pentest","aiUsage":"cloud"}"#,
            br#"{"lang":"en","theme":"auto","profile":"office","aiUsage":"gpt"}"#,
            br#"{"lang":"en","theme":"auto","profile":"office","ai_usage":"cloud"}"#,
            br#"{"lang":"en","theme":"auto","profile":"office","aiUsage":"cloud","path":"C:\\x"}"#,
            br#"{"lang":"en","theme":"auto","profile":"office"}"#,
            br#"["en"]"#,
            b"",
            b"\xff\xfe",
        ] {
            assert_eq!(parse_prefs(bad), None, "{:?}", String::from_utf8_lossy(bad));
        }
        let big = format!(r#"{{"lang":"en","theme":"auto","profile":"office"{}}}"#, " ".repeat(5000));
        assert_eq!(parse_prefs(big.as_bytes()), None);
    }

    #[test]
    fn prefs_round_trip_and_replace() {
        let s = store("prefs");
        assert_eq!(s.read_prefs(), None);
        s.write_prefs(&prefs()).unwrap();
        assert_eq!(s.read_prefs(), Some(prefs()));
        let p2 = Prefs { lang: Lang::En, theme: Theme::Auto, profile: "office".into(), ai_usage: "cloud".into() };
        s.write_prefs(&p2).unwrap();
        assert_eq!(s.read_prefs(), Some(p2));
        assert!(!s.dir.join(PREFS_TMP).exists());
        let bad = Prefs { profile: "../x".into(), ..prefs() };
        assert!(s.write_prefs(&bad).is_err());
        let bad = Prefs { ai_usage: "../x".into(), ..prefs() };
        assert!(s.write_prefs(&bad).is_err());
    }

    #[test]
    fn a_corrupt_prefs_file_reads_as_none() {
        let s = store("corrupt");
        std::fs::write(s.dir.join(PREFS_FILE), b"{not json").unwrap();
        assert_eq!(s.read_prefs(), None);
    }

    #[test]
    fn history_appends_lines_of_numbers() {
        let s = store("history");
        assert!(s.append_history(&record()).unwrap());
        assert!(s.append_history(&HistoryRecord { elevated: 1, ..record() }).unwrap());
        let text = std::fs::read_to_string(s.dir.join(HISTORY_FILE)).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        let back: HistoryRecord = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(back.elevated, 1);
        assert!(lines[0].starts_with(r#"{"schemaVersion":1,"#), "{}", lines[0]);
    }

    #[test]
    fn history_rejects_out_of_range_records() {
        let s = store("bad-history");
        for bad in [
            HistoryRecord { schema_version: 2, ..record() },
            HistoryRecord { elevated: 2, ..record() },
            HistoryRecord { ram_used_pct: Some(f64::NAN), ..record() },
            HistoryRecord { cpu_load_pct: Some(101.0), ..record() },
            HistoryRecord { collected_at_ms: Some(0), ..record() },
            HistoryRecord { review: 2_000_000, ..record() },
        ] {
            assert!(s.append_history(&bad).is_err(), "{bad:?}");
        }
        assert!(!s.dir.join(HISTORY_FILE).exists());
        // Unknown fields and text never parse.
        assert!(serde_json::from_str::<HistoryRecord>(
            r#"{"schemaVersion":1,"collectedAtMs":null,"elevated":0,"ramUsedPct":null,"cpuLoadPct":null,"diskBusyPct":null,"batteryHealthPct":null,"uptimeHours":null,"processes":null,"review":0,"strong":0,"poolPort":0,"needsAdminFields":0,"name":"x"}"#
        )
        .is_err());
    }

    #[test]
    fn history_stops_at_its_cap() {
        let s = store("cap");
        let f = std::fs::File::create(s.dir.join(HISTORY_FILE)).unwrap();
        f.set_len(HISTORY_MAX_BYTES).unwrap();
        assert!(!s.append_history(&record()).unwrap());
        assert_eq!(std::fs::metadata(s.dir.join(HISTORY_FILE)).unwrap().len(), HISTORY_MAX_BYTES);
    }

    #[test]
    fn delete_all_removes_both_files_and_tolerates_absence() {
        let s = store("delete");
        s.delete_all().unwrap();
        s.write_prefs(&prefs()).unwrap();
        s.append_history(&record()).unwrap();
        s.delete_all().unwrap();
        assert!(!s.dir.join(PREFS_FILE).exists());
        assert!(!s.dir.join(HISTORY_FILE).exists());
    }

    #[test]
    fn sddl_takes_only_a_plain_sid() {
        assert_eq!(file_sddl("S-1-5-21-1-2-3-1001").as_deref(), Some("D:P(A;;FA;;;S-1-5-21-1-2-3-1001)"));
        for bad in ["", "S-1-", "S-1-5-21-1)(A;;FA;;;WD", "WD", "S-1-5--1", "S-1-5-x"] {
            assert_eq!(file_sddl(bad), None, "{bad}");
        }
    }
}
