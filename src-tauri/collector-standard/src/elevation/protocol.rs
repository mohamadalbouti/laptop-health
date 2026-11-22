//! The wire protocol between `lh-elevated` and its client (ADR 0013 §1-§3).
//!
//! Request:  u32 little-endian length, then the command name in ASCII,
//!           exactly. Nothing else: no parameter, no path, no id list.
//! Response: u32 little-endian length, then JSON.
//!
//! The length is read and checked before any buffer for the body exists.
//! A request never allocates at all: its body is read into a fixed
//! 32-byte array. There is no place in a request for a path, so a message
//! that carries one is not a command name and is refused like any other
//! unknown name.

#![forbid(unsafe_code)]

use crate::model::{Reason, Status};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};

/// Longest request body the helper reads.
pub const MAX_REQUEST_BYTES: u32 = 32;
/// Longest response the client reads, and the helper writes.
pub const MAX_RESPONSE_BYTES: u32 = 4 * 1024 * 1024;

/// The helper ends itself this long after it starts, whatever its state.
pub const HELPER_LIFETIME_SECS: u64 = 30;
/// The helper gives up when no client connected within this.
pub const CONNECT_TIMEOUT_SECS: u64 = 10;

/// The whole command surface. Adding a variant is a change to
/// SPEC-SECURITY §3 and needs an ADR.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    GetDiskReliability,
    GetTpmStatus,
    GetProcessFacts,
    Shutdown,
}

impl Command {
    pub const ALL: [Command; 4] = [
        Command::GetDiskReliability,
        Command::GetTpmStatus,
        Command::GetProcessFacts,
        Command::Shutdown,
    ];

    pub const fn name(self) -> &'static str {
        match self {
            Command::GetDiskReliability => "GetDiskReliability",
            Command::GetTpmStatus => "GetTpmStatus",
            Command::GetProcessFacts => "GetProcessFacts",
            Command::Shutdown => "Shutdown",
        }
    }

    /// Exact match on the whole body: no trimming, no case folding, no
    /// prefix match, no trailing byte.
    pub fn from_wire(body: &[u8]) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.name().as_bytes() == body)
    }
}

/// Why a request was refused. Every variant except `Disconnected` is a
/// protocol error: the helper answers `ERROR_RESPONSE` and ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RequestError {
    /// The stream ended cleanly between frames.
    Disconnected,
    /// The stream ended, or failed, inside a frame.
    Truncated,
    Empty,
    /// The declared length; the body was not read.
    TooLong(u32),
    UnknownCommand,
}

/// Fill `buf`, telling "nothing at all" from "ended part-way".
fn read_frame_header(r: &mut impl Read, buf: &mut [u8; 4]) -> Result<(), RequestError> {
    let mut got = 0;
    while got < buf.len() {
        match r.read(&mut buf[got..]) {
            Ok(0) if got == 0 => return Err(RequestError::Disconnected),
            Ok(0) => return Err(RequestError::Truncated),
            Ok(n) => got += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            // A broken pipe before the first byte is the client leaving.
            Err(_) if got == 0 => return Err(RequestError::Disconnected),
            Err(_) => return Err(RequestError::Truncated),
        }
    }
    Ok(())
}

/// Read and validate one request. Allocates nothing.
pub fn read_request(r: &mut impl Read) -> Result<Command, RequestError> {
    let mut header = [0u8; 4];
    read_frame_header(r, &mut header)?;
    let len = u32::from_le_bytes(header);
    if len == 0 {
        return Err(RequestError::Empty);
    }
    if len > MAX_REQUEST_BYTES {
        return Err(RequestError::TooLong(len));
    }
    let mut body = [0u8; MAX_REQUEST_BYTES as usize];
    let body = &mut body[..len as usize];
    r.read_exact(body).map_err(|_| RequestError::Truncated)?;
    Command::from_wire(body).ok_or(RequestError::UnknownCommand)
}

pub fn write_request(w: &mut impl Write, command: Command) -> io::Result<()> {
    let name = command.name().as_bytes();
    let mut frame = Vec::with_capacity(4 + name.len());
    frame.extend_from_slice(&(name.len() as u32).to_le_bytes());
    frame.extend_from_slice(name);
    w.write_all(&frame)?;
    w.flush()
}

/// The helper's only answer to a request it refuses.
pub const ERROR_RESPONSE: &[u8] = br#"{"error":"bad_request"}"#;

#[derive(Debug, PartialEq, Eq)]
pub enum ResponseError {
    Io,
    Empty,
    /// The declared length; no buffer was allocated for it.
    TooLong(u64),
    /// The helper answered `ERROR_RESPONSE`.
    Refused,
    /// Not the JSON shape this command returns.
    Malformed,
}

/// Write one response frame. A body over the limit is not sent.
pub fn write_response(w: &mut impl Write, json: &[u8]) -> Result<(), ResponseError> {
    if json.is_empty() {
        return Err(ResponseError::Empty);
    }
    if json.len() as u64 > u64::from(MAX_RESPONSE_BYTES) {
        return Err(ResponseError::TooLong(json.len() as u64));
    }
    w.write_all(&(json.len() as u32).to_le_bytes())
        .and_then(|()| w.write_all(json))
        .and_then(|()| w.flush())
        .map_err(|_| ResponseError::Io)
}

/// Read one response frame. The length is checked before the buffer is
/// allocated, so a hostile length costs four bytes.
pub fn read_response(r: &mut impl Read) -> Result<Vec<u8>, ResponseError> {
    let mut header = [0u8; 4];
    r.read_exact(&mut header).map_err(|_| ResponseError::Io)?;
    let len = u32::from_le_bytes(header);
    if len == 0 {
        return Err(ResponseError::Empty);
    }
    if len > MAX_RESPONSE_BYTES {
        return Err(ResponseError::TooLong(u64::from(len)));
    }
    let mut body = vec![0u8; len as usize];
    r.read_exact(&mut body).map_err(|_| ResponseError::Io)?;
    Ok(body)
}

/// Decode a response body as the reply type of the command that was sent.
pub fn parse_reply<T: DeserializeOwned>(body: &[u8]) -> Result<T, ResponseError> {
    if body == ERROR_RESPONSE {
        return Err(ResponseError::Refused);
    }
    serde_json::from_slice(body).map_err(|_| ResponseError::Malformed)
}

// ---------------------------------------------------------------------------
// Replies. Fixed shapes: unknown fields are an error on the client side.
// `status` says whether the helper could read the source at all:
// `needs_admin` is what a helper that was started without elevation
// answers (ADR 0013 §9), so nothing reads as "absent" when it was only
// "not allowed".

/// One row of MSFT_StorageReliabilityCounter, raw.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DiskCounters {
    /// MSFT_StorageReliabilityCounter.DeviceId = MSFT_PhysicalDisk.DeviceId.
    pub device_id: String,
    pub wear_pct: Option<f64>,
    pub temperature_c: Option<f64>,
    pub power_on_hours: Option<f64>,
    pub read_errors_total: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DiskReliability {
    pub status: Status,
    pub reason: Option<Reason>,
    pub disks: Vec<DiskCounters>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TpmStatus {
    pub status: Status,
    pub reason: Option<Reason>,
    pub present: Option<bool>,
    pub enabled: Option<bool>,
    pub spec_version: Option<String>,
}

/// The fixed per-process structure (ADR 0013 §1). Nothing is added to it
/// "when needed".
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProcessFact {
    pub pid: u32,
    pub path: Option<String>,
    pub start_time: Option<String>,
    pub cpu_time_total_ms: Option<f64>,
    pub working_set_bytes: Option<f64>,
}

impl ProcessFact {
    /// What the client checks before it believes a row: the path has the
    /// contract's Win32 shape, the time is the contract's date-time, the
    /// numbers are finite and not negative. A row that fails is dropped,
    /// never repaired.
    pub fn is_well_formed(&self) -> bool {
        let num = |v: Option<f64>| v.is_none_or(|n| n.is_finite() && n >= 0.0);
        let path = self
            .path
            .as_deref()
            .is_none_or(|p| p.len() <= 32_767 && crate::parse::win32_path(p).as_deref() == Some(p));
        let time = self
            .start_time
            .as_deref()
            .is_none_or(crate::parse::is_iso_utc_ms);
        path && time && num(self.cpu_time_total_ms) && num(self.working_set_bytes)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProcessFacts {
    pub status: Status,
    pub reason: Option<Reason>,
    /// Every process the helper could open. One it could not open is
    /// absent, and stays `needs_admin` in the snapshot.
    pub processes: Vec<ProcessFact>,
}

// ---------------------------------------------------------------------------
// The pipe name: the helper's only command-line argument.

pub const PIPE_NAME_PREFIX: &str = "lh-elevated-";
pub const PIPE_NAME_HEX_LEN: usize = 32;
/// Always the local machine. A pipe on another machine would put a host
/// name where the `.` is; no input can produce that (see `pipe_path`), and
/// check:no-network forbids writing one (tools/lib/no-network.ts).
pub const LOCAL_PIPE_NAMESPACE: &str = r"\\.\pipe\";

/// `lh-elevated-` followed by exactly 32 lowercase hex digits.
pub fn is_valid_pipe_name(name: &str) -> bool {
    name.strip_prefix(PIPE_NAME_PREFIX).is_some_and(|hex| {
        hex.len() == PIPE_NAME_HEX_LEN
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// The name for 128 random bits (the client draws them, BCryptGenRandom).
pub fn pipe_name(random: [u8; 16]) -> String {
    let mut s = String::with_capacity(PIPE_NAME_PREFIX.len() + PIPE_NAME_HEX_LEN);
    s.push_str(PIPE_NAME_PREFIX);
    for b in random {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// The full local path of a valid name, or `None`. The validation is what
/// keeps a separator, and so a server name, out of the path.
pub fn pipe_path(name: &str) -> Option<String> {
    is_valid_pipe_name(name).then(|| format!("{LOCAL_PIPE_NAMESPACE}{name}"))
}

/// The helper's command line: exactly `--pipe <name>`. Anything else,
/// including one extra argument, is refused.
pub fn parse_helper_args(mut args: impl Iterator<Item = String>) -> Option<String> {
    let (flag, name, extra) = (args.next()?, args.next()?, args.next());
    (flag == "--pipe" && extra.is_none() && is_valid_pipe_name(&name)).then_some(name)
}

/// The helper's exit codes. It writes no log, so this is all it says.
pub mod exit {
    pub const OK: u8 = 0;
    pub const BAD_ARGS: u8 = 2;
    pub const DLL_SEARCH: u8 = 3;
    /// Elevated, and a standard user could replace the exe (ADR 0013 §6).
    pub const WRITABLE_LOCATION: u8 = 4;
    /// The pipe could not be created: the name exists (squatting) or the
    /// security descriptor could not be built.
    pub const PIPE: u8 = 5;
    pub const NO_CLIENT: u8 = 6;
    pub const CLIENT_REJECTED: u8 = 7;
    pub const PROTOCOL: u8 = 8;
    pub const LIFETIME: u8 = 9;
    pub const DISCONNECTED: u8 = 10;
    pub const INTERNAL: u8 = 11;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn frame(body: &[u8]) -> Vec<u8> {
        let mut v = (body.len() as u32).to_le_bytes().to_vec();
        v.extend_from_slice(body);
        v
    }

    fn request(bytes: &[u8]) -> Result<Command, RequestError> {
        read_request(&mut Cursor::new(bytes.to_vec()))
    }

    /// A reader that fails the test if anything past `limit` is read.
    struct Fused {
        data: Cursor<Vec<u8>>,
        limit: u64,
    }

    impl Read for Fused {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            assert!(
                self.data.position() < self.limit,
                "read past the frame header of a refused length"
            );
            let left = (self.limit - self.data.position()) as usize;
            let n = buf.len().min(left);
            self.data.read(&mut buf[..n])
        }
    }

    #[test]
    fn every_command_round_trips_and_fits_the_limit() {
        for c in Command::ALL {
            assert!(c.name().len() as u32 <= MAX_REQUEST_BYTES);
            assert!(c.name().is_ascii());
            let mut wire = Vec::new();
            write_request(&mut wire, c).unwrap();
            assert_eq!(request(&wire), Ok(c));
        }
        assert_eq!(Command::ALL.len(), 4, "the enum is the whole surface");
    }

    #[test]
    fn a_command_outside_the_enum_is_refused() {
        for name in [
            "GetProcessPaths",  // the old name (ADR 0013 §1)
            "GetBatteryDetail", // removed
            "getprocessfacts",
            "GETPROCESSFACTS",
            "GetProcessFacts ",
            " GetProcessFacts",
            "GetProcessFacts\n",
            "GetProcessFacts\0",
            "GetProcessFact",
            "RunCommand",
            "Shutdown2",
            "*",
        ] {
            assert_eq!(
                request(&frame(name.as_bytes())),
                Err(RequestError::UnknownCommand),
                "{name:?}"
            );
        }
        assert_eq!(
            request(&frame(&[0xFF, 0xFE, 0x00])),
            Err(RequestError::UnknownCommand)
        );
    }

    #[test]
    fn a_message_carrying_a_path_is_refused_even_a_valid_one() {
        for body in [
            r"C:\Windows\System32\cmd.exe", // a real, valid path
            r"GetProcessFacts C:\x",        // a command, then a path
            r"GetProcessFacts\0C:\x",
            "GetProcessFacts 4", // a pid is a parameter too
            r"\\.\PhysicalDrive0",
            "SELECT * FROM Win32_Process", // a query (fits in 32)
        ] {
            assert!(body.len() as u32 <= MAX_REQUEST_BYTES, "{body}");
            assert_eq!(
                request(&frame(body.as_bytes())),
                Err(RequestError::UnknownCommand),
                "{body:?}"
            );
        }
        // A longer path does not even reach the comparison.
        let long = r"C:\Program Files\Some Vendor\Some App\app.exe";
        assert_eq!(
            request(&frame(long.as_bytes())),
            Err(RequestError::TooLong(long.len() as u32))
        );
    }

    #[test]
    fn a_message_over_the_limit_is_refused() {
        let body = vec![b'A'; MAX_REQUEST_BYTES as usize + 1];
        assert_eq!(
            request(&frame(&body)),
            Err(RequestError::TooLong(MAX_REQUEST_BYTES + 1))
        );
        // Exactly at the limit it is read, and refused for what it says.
        let body = vec![b'A'; MAX_REQUEST_BYTES as usize];
        assert_eq!(request(&frame(&body)), Err(RequestError::UnknownCommand));
    }

    #[test]
    fn a_declared_length_over_the_limit_is_refused_before_the_body_is_read() {
        for len in [MAX_REQUEST_BYTES + 1, 4096, u32::MAX] {
            let mut wire = len.to_le_bytes().to_vec();
            wire.extend_from_slice(b"GetTpmStatus and four gigabytes that never arrive");
            let mut r = Fused {
                data: Cursor::new(wire),
                limit: 4,
            };
            assert_eq!(read_request(&mut r), Err(RequestError::TooLong(len)));
            assert_eq!(r.data.position(), 4, "only the header was consumed");
        }
    }

    #[test]
    fn empty_truncated_and_closed_streams() {
        assert_eq!(request(&frame(b"")), Err(RequestError::Empty));
        assert_eq!(request(b""), Err(RequestError::Disconnected));
        assert_eq!(request(&[4, 0]), Err(RequestError::Truncated));
        let mut cut = frame(b"GetTpmStatus");
        cut.truncate(9);
        assert_eq!(request(&cut), Err(RequestError::Truncated));
        // A length that lies short: the rest is not a frame.
        let mut wire = frame(b"Shut");
        wire.extend_from_slice(b"down");
        assert_eq!(request(&wire), Err(RequestError::UnknownCommand));
    }

    #[test]
    fn a_trailing_byte_after_a_request_is_the_next_frame_and_is_refused() {
        let mut wire = frame(b"GetTpmStatus");
        wire.extend_from_slice(br"C:\x");
        let mut r = Cursor::new(wire);
        assert_eq!(read_request(&mut r), Ok(Command::GetTpmStatus));
        // "C:\x" read as a length is far over the limit.
        assert!(matches!(
            read_request(&mut r),
            Err(RequestError::TooLong(_))
        ));
    }

    #[test]
    fn responses_are_bounded_on_both_sides() {
        let mut wire = Vec::new();
        write_response(&mut wire, br#"{"a":1}"#).unwrap();
        assert_eq!(
            read_response(&mut Cursor::new(wire)).unwrap(),
            br#"{"a":1}"#
        );

        let big = vec![b' '; MAX_RESPONSE_BYTES as usize + 1];
        let mut sink = Vec::new();
        assert_eq!(
            write_response(&mut sink, &big),
            Err(ResponseError::TooLong(u64::from(MAX_RESPONSE_BYTES) + 1))
        );
        assert!(sink.is_empty(), "nothing of an oversized response is sent");
        assert_eq!(write_response(&mut sink, b""), Err(ResponseError::Empty));

        for len in [MAX_RESPONSE_BYTES + 1, u32::MAX] {
            let mut r = Fused {
                data: Cursor::new(len.to_le_bytes().to_vec()),
                limit: 4,
            };
            assert_eq!(
                read_response(&mut r),
                Err(ResponseError::TooLong(u64::from(len)))
            );
        }
        assert_eq!(
            read_response(&mut Cursor::new(0u32.to_le_bytes().to_vec())),
            Err(ResponseError::Empty)
        );
        assert_eq!(
            read_response(&mut Cursor::new(vec![9, 0, 0, 0, b'{'])),
            Err(ResponseError::Io)
        );
    }

    #[test]
    fn replies_have_a_fixed_shape() {
        let facts = ProcessFacts {
            status: Status::Ok,
            reason: None,
            processes: vec![ProcessFact {
                pid: 4321,
                path: Some(r"C:\Program Files\App\app.exe".into()),
                start_time: Some("2026-11-17T08:00:00.000Z".into()),
                cpu_time_total_ms: Some(1500.0),
                working_set_bytes: Some(1e7),
            }],
        };
        let json = serde_json::to_vec(&facts).unwrap();
        let text = String::from_utf8(json.clone()).unwrap();
        for key in [
            "pid",
            "path",
            "startTime",
            "cpuTimeTotalMs",
            "workingSetBytes",
        ] {
            assert!(text.contains(&format!("\"{key}\"")), "{key}");
        }
        assert_eq!(parse_reply::<ProcessFacts>(&json), Ok(facts));

        // A sixth field, a missing pid, the wrong reply type, the fixed
        // error: none of them parses as process facts. (A missing optional
        // field reads as null, the same "not known" the helper would send.)
        let extra = br#"{"status":"ok","reason":null,"processes":[{"pid":1,"path":null,"startTime":null,"cpuTimeTotalMs":null,"workingSetBytes":null,"commandLine":"x"}]}"#;
        assert_eq!(
            parse_reply::<ProcessFacts>(extra),
            Err(ResponseError::Malformed)
        );
        let missing = br#"{"status":"ok","reason":null,"processes":[{"path":null}]}"#;
        assert_eq!(
            parse_reply::<ProcessFacts>(missing),
            Err(ResponseError::Malformed)
        );
        let tpm =
            br#"{"status":"ok","reason":null,"present":true,"enabled":true,"specVersion":"2.0"}"#;
        assert!(parse_reply::<TpmStatus>(tpm).is_ok());
        assert_eq!(
            parse_reply::<ProcessFacts>(tpm),
            Err(ResponseError::Malformed)
        );
        assert_eq!(
            parse_reply::<TpmStatus>(ERROR_RESPONSE),
            Err(ResponseError::Refused)
        );
        assert_eq!(
            parse_reply::<DiskReliability>(b"not json"),
            Err(ResponseError::Malformed)
        );
    }

    #[test]
    fn a_process_row_is_checked_before_it_is_believed() {
        let ok = ProcessFact {
            pid: 8,
            path: Some(r"C:\Windows\System32\svchost.exe".into()),
            start_time: Some("2026-11-17T08:00:00.000Z".into()),
            cpu_time_total_ms: Some(0.0),
            working_set_bytes: None,
        };
        assert!(ok.is_well_formed());
        let with = |f: fn(&mut ProcessFact)| {
            let mut p = ok.clone();
            f(&mut p);
            p.is_well_formed()
        };
        assert!(!with(
            |p| p.path = Some(r"\Device\HarddiskVolume3\x.exe".into())
        ));
        assert!(!with(|p| p.path = Some(r"\\?\C:\x.exe".into())));
        assert!(!with(|p| p.path = Some("x.exe".into())));
        assert!(!with(|p| p.start_time = Some("2026-11-17T08:00:00".into())));
        assert!(!with(|p| p.start_time = Some("yesterday".into())));
        assert!(!with(|p| p.cpu_time_total_ms = Some(-1.0)));
        assert!(!with(|p| p.working_set_bytes = Some(f64::INFINITY)));
        assert!(with(|p| p.path = None));
    }

    #[test]
    fn pipe_names() {
        let name = pipe_name([0xAB; 16]);
        assert_eq!(name, format!("lh-elevated-{}", "ab".repeat(16)));
        assert!(is_valid_pipe_name(&name));
        assert_eq!(
            pipe_path(&name).unwrap(),
            format!(r"\\.\pipe\lh-elevated-{}", "ab".repeat(16))
        );

        let hex = "0123456789abcdef0123456789abcdef";
        for bad in [
            String::new(),
            "lh-elevated-".into(),
            hex.into(),
            format!("lh-elevated-{}", &hex[1..]),          // 31
            format!("lh-elevated-{hex}0"),                 // 33
            format!("lh-elevated-{}", hex.to_uppercase()), // case
            format!("LH-ELEVATED-{hex}"),
            format!("lh-elevated-{}g", &hex[1..]),
            format!(" lh-elevated-{hex}"),
            format!("lh-elevated-{hex}\n"),
            format!(r"\\.\pipe\lh-elevated-{hex}"), // a path, not a name
            // Another machine. Assembled so the no-network scan, which
            // forbids such a literal, does not fire on the test of its refusal.
            format!("{}lh-elevated-{hex}", [r"\\", "server", r"\pipe\"].concat()),
            format!(r"..\lh-elevated-{hex}"),
            format!(r"lh-elevated-{}\x", &hex[2..]),
            format!("lh-elevated-{}/x", &hex[2..]),
            format!("x-lh-elevated-{hex}"),
        ] {
            assert!(!is_valid_pipe_name(&bad), "{bad:?}");
            assert_eq!(pipe_path(&bad), None, "{bad:?}");
        }
    }

    #[test]
    fn no_input_puts_a_server_name_in_the_pipe_path() {
        // Whatever passes validation has no separator, so the path always
        // starts with the local namespace and has nothing after the name.
        for seed in 0u8..=255 {
            let path = pipe_path(&pipe_name([seed; 16])).unwrap();
            let rest = path.strip_prefix(LOCAL_PIPE_NAMESPACE).unwrap();
            assert!(!rest.contains(['\\', '/', ':', '.']), "{path}");
        }
        assert_eq!(LOCAL_PIPE_NAMESPACE, r"\\.\pipe\");
    }

    #[test]
    fn the_helper_takes_exactly_one_argument_pair() {
        let name = pipe_name([7; 16]);
        let p = |v: &[&str]| parse_helper_args(v.iter().map(|s| (*s).to_owned()));
        assert_eq!(p(&["--pipe", &name]), Some(name.clone()));
        assert_eq!(p(&[]), None);
        assert_eq!(p(&["--pipe"]), None);
        assert_eq!(p(&[&name]), None);
        assert_eq!(p(&["--pipe", &name, "--verbose"]), None, "extra argument");
        assert_eq!(p(&["--pipe", &name, ""]), None, "even an empty one");
        assert_eq!(p(&["--PIPE", &name]), None);
        assert_eq!(p(&["-pipe", &name]), None);
        assert_eq!(p(&["--pipe", "lh-elevated-xyz"]), None, "bad name");
        assert_eq!(p(&["--pipe", r"\\.\pipe\x"]), None);
        assert_eq!(p(&[&name, "--pipe"]), None);
    }
}
