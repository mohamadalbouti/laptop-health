//! Pure conversions from raw OS values to contract values. No OS calls, no
//! judgments: dates, ports, paths and counter names only change shape.
//! Every function is total (never panics) and tested below.

#![forbid(unsafe_code)]

/// 100-ns intervals between 1601-01-01 and 1970-01-01.
const FILETIME_UNIX_EPOCH: u64 = 116_444_736_000_000_000;

/// Dates before this are sentinels (zero FILETIME, 1970, BIOS defaults),
/// never real facts for this app (schema `IsoDate`, engine guard 1990).
pub const MIN_PLAUSIBLE_YEAR: i64 = 1990;

/// Days since 1970-01-01 -> (year, month, day). Howard Hinnant's
/// civil_from_days, valid for the whole i64 range we can reach.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Milliseconds since the Unix epoch -> `YYYY-MM-DDTHH:MM:SS.mmmZ`.
pub fn iso_from_unix_ms(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let (y, mo, d) = civil_from_days(days);
    let (h, mi, s, milli) = (
        rem / 3_600_000,
        (rem / 60_000) % 60,
        (rem / 1000) % 60,
        rem % 1000,
    );
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
}

/// FILETIME (UTC, 100-ns since 1601) -> ISO 8601 with `Z`, or `None` for a
/// zero or pre-1990 value. Never returns a sentinel date (schema contract
/// on `Process.startTime`).
pub fn iso_from_filetime(ft: u64) -> Option<String> {
    if ft < FILETIME_UNIX_EPOCH {
        return None;
    }
    let ms = ((ft - FILETIME_UNIX_EPOCH) / 10_000) as i64;
    let (year, _, _) = civil_from_days(ms.div_euclid(86_400_000));
    (year >= MIN_PLAUSIBLE_YEAR).then(|| iso_from_unix_ms(ms))
}

/// Exactly the shape `iso_from_unix_ms` writes: `YYYY-MM-DDTHH:MM:SS.mmmZ`,
/// ASCII digits only. Used to check what the elevated helper sends.
pub fn is_iso_utc_ms(s: &str) -> bool {
    const SHAPE: &[u8; 24] = b"dddd-dd-ddTdd:dd:dd.dddZ";
    s.len() == SHAPE.len()
        && s.bytes().zip(SHAPE).all(|(c, &want)| match want {
            b'd' => c.is_ascii_digit(),
            other => c == other,
        })
}

/// (year, month, day) -> days since 1970-01-01 (Hinnant's days_from_civil).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The inverse of `iso_from_unix_ms`, for exactly that shape. `None` for
/// any other text or an out-of-range field.
pub fn unix_ms_from_iso(s: &str) -> Option<i64> {
    if !is_iso_utc_ms(s) {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s[r].parse::<i64>().ok();
    let (y, mo, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (h, mi, sec, ms) = (n(11..13)?, n(14..16)?, n(17..19)?, n(20..23)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || sec > 59 {
        return None;
    }
    let v = days_from_civil(y, mo, d) * 86_400_000 + ((h * 60 + mi) * 60 + sec) * 1000 + ms;
    // Rejects a day past the month's end (e.g. 02-30) by round trip.
    (iso_from_unix_ms(v) == s).then_some(v)
}

/// Result of reading a CIM datetime as a date.
#[derive(Debug, PartialEq, Eq)]
pub enum CimDate {
    /// `YYYY-MM-DD`.
    Date(String),
    /// Well-formed but a placeholder (before 1990): kept raw, not a fact.
    Implausible,
    /// Not a CIM datetime at all.
    Malformed,
}

/// CIM DATETIME `yyyymmddHHMMSS.mmmmmmsUUU` (e.g. Win32_BIOS.ReleaseDate)
/// -> the date part. Only the date is used, so the offset is irrelevant.
pub fn cim_date(s: &str) -> CimDate {
    let b = s.as_bytes();
    if b.len() < 8 || !b[..8].iter().all(u8::is_ascii_digit) {
        return CimDate::Malformed;
    }
    let num = |r: std::ops::Range<usize>| s[r].parse::<u32>().unwrap_or(0);
    let (y, m, d) = (num(0..4), num(4..6), num(6..8));
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return CimDate::Malformed;
    }
    if i64::from(y) < MIN_PLAUSIBLE_YEAR {
        return CimDate::Implausible;
    }
    CimDate::Date(format!("{y:04}-{m:02}-{d:02}"))
}

/// CIM DATETIME with its time and UTC offset -> ISO 8601 `Z` (e.g.
/// Win32_Process.CreationDate). `None` for any other shape, a wildcard
/// field, or a year before 1990: never a sentinel date.
pub fn iso_from_cim(s: &str) -> Option<String> {
    const SHAPE: &[u8; 25] = b"dddddddddddddd.ddddddsddd";
    let b = s.as_bytes();
    let fits = b.len() == SHAPE.len()
        && b.iter().zip(SHAPE).all(|(c, want)| match want {
            b'd' => c.is_ascii_digit(),
            b's' => matches!(c, b'+' | b'-'),
            other => c == other,
        });
    if !fits {
        return None;
    }
    let local = unix_ms_from_iso(&format!(
        "{}-{}-{}T{}:{}:{}.{}Z",
        &s[0..4],
        &s[4..6],
        &s[6..8],
        &s[8..10],
        &s[10..12],
        &s[12..14],
        &s[15..18]
    ))?;
    // UTC = local - offset, in minutes.
    let offset = s[22..25].parse::<i64>().ok()? * 60_000;
    let ms = if b[21] == b'-' { local + offset } else { local - offset };
    let (year, _, _) = civil_from_days(ms.div_euclid(86_400_000));
    (year >= MIN_PLAUSIBLE_YEAR).then(|| iso_from_unix_ms(ms))
}

/// The counters of an NVMe SMART / Health Information log (log page 02h),
/// raw. `None`: the drive did not report it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct NvmeHealth {
    /// Percentage Used; the specification lets it exceed 100.
    pub wear_pct: Option<f64>,
    pub temperature_c: Option<f64>,
    pub power_on_hours: Option<f64>,
    pub media_errors: Option<f64>,
}

/// What one `PhysicalDrive` answered: its size, which proves which disk it
/// is (ADR 0030 §2), and its health log if it has one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DriveLog {
    pub size_bytes: f64,
    pub health: Option<NvmeHealth>,
}

pub const NVME_HEALTH_LOG_BYTES: usize = 512;

/// Parse the log. An all-zero page is a driver that answered without
/// data, not a cold, unworn drive: nothing is reported.
pub fn nvme_health(log: &[u8]) -> Option<NvmeHealth> {
    if log.len() < NVME_HEALTH_LOG_BYTES || log.iter().all(|b| *b == 0) {
        return None;
    }
    // 128-bit little-endian counters. Above 2^53 the number would not
    // survive JSON, and no real drive gets there: not reported.
    let counter = |at: usize| -> Option<f64> {
        let v = u128::from_le_bytes(log[at..at + 16].try_into().ok()?);
        (v <= 1 << 53).then_some(v as f64)
    };
    let kelvin = u16::from_le_bytes([log[1], log[2]]);
    Some(NvmeHealth {
        wear_pct: Some(f64::from(log[5])),
        // 0 K: not reported.
        temperature_c: (kelvin != 0).then(|| f64::from(kelvin) - 273.0),
        power_on_hours: counter(128),
        media_errors: counter(160),
    })
}

/// A port from a MIB_TCPROW DWORD: network byte order in the low 16 bits.
/// Without this, pool port 3333 arrives as 1293 (schema `Port` contract).
pub fn port_from_dword(dw: u32) -> u16 {
    u16::from_be((dw & 0xFFFF) as u16)
}

/// IPv4 from a MIB_TCPROW DWORD, which holds the address in network order
/// as laid out in memory.
pub fn ipv4_from_dword(dw: u32) -> String {
    core::net::Ipv4Addr::from(dw.to_ne_bytes()).to_string()
}

/// IPv6 from 16 bytes in network order (RFC 5952 text form).
pub fn ipv6_from_bytes(b: [u8; 16]) -> String {
    core::net::Ipv6Addr::from(b).to_string()
}

/// Normalize what QueryFullProcessImageNameW returned into the contract's
/// Win32 path shape, or `None` if it cannot be expressed as one.
/// `\\?\C:\x` -> `C:\x`; `\\?\UNC\srv\share` -> `\\srv\share`.
/// NT device paths (`\Device\...`) are never passed through.
pub fn win32_path(raw: &str) -> Option<String> {
    let p = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        raw.to_owned()
    };
    let b = p.as_bytes();
    let drive = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\';
    let unc =
        b.len() >= 3 && b[0] == b'\\' && b[1] == b'\\' && !matches!(b[2], b'\\' | b'?' | b'.');
    (drive || unc).then_some(p)
}

/// What `GetDriveTypeW` says about a drive root, reduced to the one
/// question that matters before opening a file: can it reach the network?
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DriveKind {
    /// Fixed, removable, optical or RAM disk.
    Local,
    /// A mapped network drive.
    Remote,
    /// No such root, or a type the OS cannot name.
    Unknown,
}

/// True only for `X:\...` on a drive `kind_of` reports as local.
///
/// Why (ADR 0012 §0): opening a file on a UNC path or a mapped network
/// drive is a network connection, and Windows sends the user's NTLM
/// credentials with it. A process image path, a Startup folder and the
/// LocalAppData folder are all chosen by whoever controls the account, so
/// every file open in the collector goes through this first. UNC, `\\?\`,
/// `\\.\`, drive-relative (`C:x`) and relative paths are never local.
pub fn is_local_drive_path(path: &str, kind_of: impl Fn(char) -> DriveKind) -> bool {
    let b = path.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
        return false;
    }
    kind_of(char::from(b[0]).to_ascii_uppercase()) == DriveKind::Local
}

/// True if `path` is inside `dir` (case-insensitive, separator-aware).
pub fn is_under(path: &str, dir: &str) -> bool {
    let dir = dir.trim_end_matches('\\');
    if dir.is_empty() || path.len() <= dir.len() {
        return false;
    }
    path.is_char_boundary(dir.len())
        && path[..dir.len()].eq_ignore_ascii_case(dir)
        && path.as_bytes()[dir.len()] == b'\\'
}

/// PDH GPU Engine instance `pid_1234_luid_0x..._phys_0_eng_0_engtype_3D`
/// -> 1234.
pub fn pid_from_gpu_instance(instance: &str) -> Option<u32> {
    let rest = instance.strip_prefix("pid_")?;
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    rest[..end].parse().ok()
}

/// The three numbers the engine needs from `powercfg /batteryreport /xml`.
#[derive(Debug, Default, PartialEq)]
pub struct BatteryReport {
    pub design_mwh: Option<f64>,
    pub full_charge_mwh: Option<f64>,
    pub cycle_count: Option<i64>,
    /// Number of <Battery> elements found.
    pub batteries: usize,
}

/// Minimal reader for the battery report: the first `<Battery>` element's
/// DesignCapacity, FullChargeCapacity and CycleCount (mWh, mWh, count).
/// Not a general XML parser; the report's shape is fixed by Windows. The
/// rest of the report (it names the computer) is never kept.
pub fn battery_report(xml: &str) -> BatteryReport {
    let batteries = xml.matches("<Battery>").count();
    let Some(start) = xml.find("<Battery>") else {
        return BatteryReport::default();
    };
    let section = &xml[start..];
    let section = &section[..section.find("</Battery>").unwrap_or(section.len())];
    let tag = |name: &str| -> Option<&str> {
        let open = format!("<{name}>");
        let close = format!("</{name}>");
        let a = section.find(&open)? + open.len();
        let b = section[a..].find(&close)? + a;
        Some(section[a..b].trim())
    };
    BatteryReport {
        design_mwh: tag("DesignCapacity")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 0.0),
        full_charge_mwh: tag("FullChargeCapacity")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 0.0),
        cycle_count: tag("CycleCount").and_then(|v| v.parse::<i64>().ok()),
        batteries,
    }
}

/// Decode a file that may be UTF-16LE (with BOM) or UTF-8 (with or without).
pub fn decode_text(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let rest = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(rest).into_owned()
}

/// UTF-16 buffer up to the first NUL -> String (lossy for lone surrogates).
pub fn from_wide(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

/// Task Scheduler's "never ran" value for `LastRunTime`: 1999-11-30 00:00
/// local time as an OLE automation date. It is not a run time, so it is
/// reported as absent rather than as a date in 1999.
pub const TASK_NEVER_RAN: f64 = 36_494.0;

pub fn task_never_ran(ole_date: f64) -> bool {
    ole_date == TASK_NEVER_RAN
}

/// `IRegisteredTask::Path` is the full path including the task name; the
/// contract's `path` is the folder (PowerShell's TaskPath): `\` for the
/// root, `\Microsoft\Windows\SMB\` for a subfolder.
pub fn task_folder(full_path: &str) -> String {
    match full_path.rfind('\\') {
        Some(i) => full_path[..=i].to_owned(),
        None => "\\".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_round_trips_and_rejects_other_shapes() {
        for ms in [0, 1_731_067_200_123, 951_782_400_000, 4_102_444_799_999] {
            assert_eq!(unix_ms_from_iso(&iso_from_unix_ms(ms)), Some(ms));
        }
        for bad in [
            "2026-02-30T00:00:00.000Z",
            "2026-13-01T00:00:00.000Z",
            "2026-11-08T24:00:00.000Z",
            "2026-11-08T12:00:00Z",
            "2026-11-08T12:00:00.000+00:00",
        ] {
            assert_eq!(unix_ms_from_iso(bad), None, "{bad}");
        }
    }

    #[test]
    fn task_folder_keeps_the_trailing_backslash() {
        assert_eq!(
            task_folder(r"\Microsoft\Windows\SMB\UninstallSMB1ClientTask"),
            r"\Microsoft\Windows\SMB\"
        );
        assert_eq!(task_folder(r"\OneDrive Reporting Task"), r"\");
        assert_eq!(task_folder("odd"), r"\");
    }

    #[test]
    fn task_never_ran_is_the_1999_sentinel_only() {
        assert!(task_never_ran(36_494.0));
        assert!(!task_never_ran(36_494.5));
        assert!(!task_never_ran(46_000.0));
    }

    #[test]
    fn filetime_zero_and_sentinels_are_none() {
        assert_eq!(iso_from_filetime(0), None); // 1601-01-01
        assert_eq!(iso_from_filetime(FILETIME_UNIX_EPOCH), None); // 1970-01-01
        // 1989-12-31T23:59:59Z
        assert_eq!(
            iso_from_filetime(FILETIME_UNIX_EPOCH + 631_151_999 * 10_000_000),
            None
        );
    }

    #[test]
    fn filetime_to_iso_utc() {
        // 2026-11-08T12:34:56.789Z = 1 794 141 296 789 ms after the epoch.
        let ms: u64 = 1_794_141_296_789;
        assert_eq!(
            iso_from_filetime(FILETIME_UNIX_EPOCH + ms * 10_000).as_deref(),
            Some("2026-11-08T12:34:56.789Z")
        );
        assert_eq!(iso_from_unix_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            iso_from_unix_ms(951_782_400_000),
            "2000-02-29T00:00:00.000Z"
        ); // leap day
        assert_eq!(
            iso_from_unix_ms(1_709_164_800_000),
            "2024-02-29T00:00:00.000Z"
        );
    }

    #[test]
    fn cim_dates() {
        assert_eq!(
            cim_date("20200415000000.000000+000"),
            CimDate::Date("2020-04-15".into())
        );
        assert_eq!(cim_date("20230101"), CimDate::Date("2023-01-01".into()));
        assert_eq!(cim_date("16010101000000.000000+000"), CimDate::Implausible);
        assert_eq!(cim_date("19700101000000.000000+000"), CimDate::Implausible);
        assert_eq!(cim_date("2020-04-15"), CimDate::Malformed);
        assert_eq!(cim_date("20201345000000.000000+000"), CimDate::Malformed);
        assert_eq!(cim_date(""), CimDate::Malformed);
        assert_eq!(
            cim_date("\u{662}\u{660}\u{662}\u{660}\u{660}\u{664}\u{661}\u{665}"),
            CimDate::Malformed
        ); // non-ASCII digits
    }

    #[test]
    fn cim_datetimes_become_utc() {
        assert_eq!(
            iso_from_cim("20261231090500.123456+060").as_deref(),
            Some("2026-12-31T08:05:00.123Z")
        );
        assert_eq!(
            iso_from_cim("20261231200000.000000-300").as_deref(),
            Some("2027-01-01T01:00:00.000Z")
        );
        for bad in [
            "",
            "20261231",
            "20261231090500.123456",
            "********090500.123456+060",
            "20261331090500.123456+060",
            "16010101000000.000000+000",
            "20261231090500,123456+060",
        ] {
            assert_eq!(iso_from_cim(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_nvme_health_log_is_read_raw() {
        let mut log = [0u8; NVME_HEALTH_LOG_BYTES];
        assert_eq!(nvme_health(&log), None, "all zero is no answer");
        log[1..3].copy_from_slice(&311u16.to_le_bytes());
        log[5] = 104;
        log[128..144].copy_from_slice(&4321u128.to_le_bytes());
        log[160] = 2;
        assert_eq!(
            nvme_health(&log),
            Some(NvmeHealth {
                wear_pct: Some(104.0),
                temperature_c: Some(38.0),
                power_on_hours: Some(4321.0),
                media_errors: Some(2.0),
            })
        );
        log[1..3].fill(0);
        log[128..144].fill(0xFF);
        let h = nvme_health(&log).unwrap();
        assert_eq!((h.temperature_c, h.power_on_hours), (None, None));
        assert_eq!(h.wear_pct, Some(104.0));
        assert_eq!(nvme_health(&log[..511]), None);
    }

    #[test]
    fn ports_are_host_order() {
        // 3333 = 0x0D05, stored big-endian in the low word: bytes 0D 05.
        let dw = u32::from(u16::from_ne_bytes([0x0D, 0x05]));
        assert_eq!(port_from_dword(dw), 3333);
        assert_eq!(
            port_from_dword(u32::from(u16::from_ne_bytes([0x01, 0xBB]))),
            443
        );
        // High word is ignored.
        assert_eq!(port_from_dword(0xFFFF_0000 | dw), 3333);
    }

    #[test]
    fn addresses() {
        assert_eq!(
            ipv4_from_dword(u32::from_ne_bytes([203, 0, 113, 7])),
            "203.0.113.7"
        );
        let mut b = [0u8; 16];
        b[0] = 0x20;
        b[1] = 0x01;
        b[2] = 0x0d;
        b[3] = 0xb8;
        b[15] = 1;
        assert_eq!(ipv6_from_bytes(b), "2001:db8::1");
        assert_eq!(ipv6_from_bytes([0; 16]), "::");
    }

    #[test]
    fn win32_paths() {
        assert_eq!(
            win32_path(r"C:\Windows\System32\svchost.exe").as_deref(),
            Some(r"C:\Windows\System32\svchost.exe")
        );
        assert_eq!(
            win32_path(r"\\?\C:\x\y.exe").as_deref(),
            Some(r"C:\x\y.exe")
        );
        assert_eq!(
            win32_path(r"\\?\UNC\srv\share\a.exe").as_deref(),
            Some(r"\\srv\share\a.exe")
        );
        assert_eq!(
            win32_path(r"\\srv\share\a.exe").as_deref(),
            Some(r"\\srv\share\a.exe")
        );
        assert_eq!(win32_path(r"\Device\HarddiskVolume3\Windows\x.exe"), None);
        assert_eq!(win32_path(r"\\.\pipe\x"), None);
        assert_eq!(win32_path("svchost.exe"), None);
        assert_eq!(win32_path(""), None);
        assert_eq!(win32_path("C:"), None);
    }

    #[test]
    fn only_local_drive_paths_may_be_opened() {
        let kind = |d: char| match d {
            'C' => DriveKind::Local,
            'Z' => DriveKind::Remote,
            _ => DriveKind::Unknown,
        };
        assert!(is_local_drive_path(r"C:\Windows\x.exe", kind));
        assert!(is_local_drive_path(r"c:\x.exe", kind)); // letter case
        assert!(!is_local_drive_path(r"Z:\share\x.exe", kind)); // mapped network drive
        assert!(!is_local_drive_path(r"Q:\x.exe", kind)); // no such drive
        assert!(!is_local_drive_path(r"\\attacker\share\x.exe", kind));
        assert!(!is_local_drive_path(r"\\?\UNC\attacker\share\x.exe", kind));
        assert!(!is_local_drive_path(r"\\?\C:\x.exe", kind)); // normalize first; never guess
        assert!(!is_local_drive_path(r"\\.\pipe\x", kind));
        assert!(!is_local_drive_path(r"C:x.exe", kind)); // drive-relative
        assert!(!is_local_drive_path(r"x.exe", kind));
        assert!(!is_local_drive_path("", kind));
        assert!(!is_local_drive_path("\u{e9}:\\x", kind)); // non-ASCII "drive", no panic
    }

    #[test]
    fn under_dir() {
        assert!(is_under(r"C:\Windows\System32\a.exe", r"C:\Windows"));
        assert!(is_under(r"c:\windows\a.exe", r"C:\Windows\"));
        assert!(!is_under(r"C:\WindowsApps\a.exe", r"C:\Windows"));
        assert!(!is_under(r"C:\Windows", r"C:\Windows"));
        assert!(is_under("C:\\\u{e9}\\a", "C:\\"));
        assert!(!is_under("C:\\\u{e9}\\a", "C:\\x")); // cut inside a multibyte char: false, no panic
    }

    #[test]
    fn gpu_instances() {
        assert_eq!(
            pid_from_gpu_instance("pid_1234_luid_0x00000000_0x0000D1A8_phys_0_eng_0_engtype_3D"),
            Some(1234)
        );
        assert_eq!(pid_from_gpu_instance("pid_0_luid"), Some(0));
        assert_eq!(pid_from_gpu_instance("luid_0x0_pid_12"), None);
        assert_eq!(pid_from_gpu_instance("pid_"), None);
        assert_eq!(pid_from_gpu_instance("pid_99999999999_x"), None); // overflow
    }

    #[test]
    fn battery_xml() {
        let xml = "<?xml version=\"1.0\"?><BatteryReport><SystemInformation><ComputerName>X</ComputerName></SystemInformation>\
            <Batteries><Battery><Id>B</Id><DesignCapacity>48003</DesignCapacity>\
            <FullChargeCapacity> 41870 </FullChargeCapacity><CycleCount>212</CycleCount></Battery></Batteries></BatteryReport>";
        assert_eq!(
            battery_report(xml),
            BatteryReport {
                design_mwh: Some(48003.0),
                full_charge_mwh: Some(41870.0),
                cycle_count: Some(212),
                batteries: 1
            }
        );
        assert_eq!(
            battery_report("<BatteryReport><Batteries></Batteries></BatteryReport>"),
            BatteryReport::default()
        );
        let bad = "<Battery><DesignCapacity>n/a</DesignCapacity><FullChargeCapacity>-5</FullChargeCapacity></Battery>";
        assert_eq!(
            battery_report(bad),
            BatteryReport {
                batteries: 1,
                ..Default::default()
            }
        );
        // Unterminated: never panics.
        assert_eq!(
            battery_report("<Battery><DesignCapacity>5").design_mwh,
            None
        );
    }

    #[test]
    fn text_decoding() {
        assert_eq!(decode_text(&[0xFF, 0xFE, b'a', 0, b'b', 0]), "ab");
        assert_eq!(decode_text(&[0xEF, 0xBB, 0xBF, b'a']), "a");
        assert_eq!(decode_text(b"plain"), "plain");
        assert_eq!(from_wide(&[0x61, 0x62, 0, 0x63]), "ab");
    }
}
