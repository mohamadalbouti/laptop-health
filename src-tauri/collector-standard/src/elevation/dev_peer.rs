//! DEVELOPMENT BUILDS ONLY (ADR 0002-b, ADR 0013 §4). The peer check for
//! unsigned debug binaries. This whole module is compiled only under
//! `cfg(debug_assertions)` (see `elevation/mod.rs`).
//!
//! Its leak into a release build would make the elevated helper accept any
//! client with the right file name in the right folder: the worst hole the
//! project could have. Three layers keep it out:
//! 1. this module exists only under `cfg(debug_assertions)`;
//! 2. `collector-elevated/tests/release.rs` runs on a release build and
//!    proves an unsigned client is refused;
//! 3. CI builds `lh-elevated.exe` in both profiles and checks the BINARIES
//!    for `MARKER` (tools/check-dev-fallback.ts): present in debug (the
//!    guard guards itself), absent from release in UTF-8 and UTF-16.
//!
//! The rule: the peer's image is in the helper's own folder, under a name
//! from a fixed list, and its SHA-256 is computed now and recorded. It
//! means something only because an elevated helper refuses to run from a
//! folder a standard user can write to (ADR 0013 §6): then only an
//! administrator can have put a file next to it.

#![forbid(unsafe_code)]

use super::peer::{Accepted, Reject};

/// Unique text carried by every refusal of this module. CI looks for it in
/// the built binaries; do not reuse it anywhere else, and keep it a plain
/// ASCII literal (the CI check reads it from this line).
pub const MARKER: &str = "LH-DEV-PEER-FALLBACK-1f6c2a9e";

/// File names the helper accepts as a client in a debug build.
pub const CLIENT_NAMES: [&str; 2] = ["lh-unlock.exe", "lh-collect.exe"];
/// The file name a client accepts as the helper in a debug build.
pub const HELPER_NAMES: [&str; 1] = ["lh-elevated.exe"];

const NOT_SAME_FOLDER: &str =
    "LH-DEV-PEER-FALLBACK-1f6c2a9e: debug peer check: the peer is not in this program's folder";
const NOT_A_KNOWN_NAME: &str =
    "LH-DEV-PEER-FALLBACK-1f6c2a9e: debug peer check: the peer's file name is not on the list";
const NO_HASH: &str =
    "LH-DEV-PEER-FALLBACK-1f6c2a9e: debug peer check: the peer's file could not be hashed";

/// `C:\a\b.exe` -> (`C:\a`, `b.exe`).
fn split(path: &str) -> Option<(&str, &str)> {
    let i = path.rfind('\\')?;
    Some((&path[..i], &path[i + 1..]))
}

/// The debug judgment. `hash` reads the peer's file (BCryptHash SHA-256);
/// it is called only after the folder and the name passed.
pub fn judge(
    own_image: &str,
    peer_image: &str,
    names: &[&str],
    hash: impl FnOnce(&str) -> Option<[u8; 32]>,
) -> Result<Accepted, Reject> {
    debug_assert!(NOT_SAME_FOLDER.starts_with(MARKER));
    let (Some((own_dir, _)), Some((peer_dir, peer_name))) = (split(own_image), split(peer_image))
    else {
        return Err(Reject::Dev(NOT_SAME_FOLDER));
    };
    // A drive-root image ("C:\x.exe" -> "C:") never compares equal: the
    // helper is never installed at a drive root.
    if !super::peer::same_path(own_dir, peer_dir) {
        return Err(Reject::Dev(NOT_SAME_FOLDER));
    }
    if !names.iter().any(|n| n.eq_ignore_ascii_case(peer_name)) {
        return Err(Reject::Dev(NOT_A_KNOWN_NAME));
    }
    match hash(peer_image) {
        Some(file_sha256) => Ok(Accepted::Dev { file_sha256 }),
        None => Err(Reject::Dev(NO_HASH)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIR: &str = r"C:\src\laptop-health\src-tauri\target\debug";

    fn j(peer: &str, names: &[&str]) -> Result<Accepted, Reject> {
        judge(&format!(r"{DIR}\lh-elevated.exe"), peer, names, |_| {
            Some([9; 32])
        })
    }

    #[test]
    fn a_listed_name_next_to_the_helper_is_accepted_with_its_hash() {
        assert_eq!(
            j(&format!(r"{DIR}\lh-unlock.exe"), &CLIENT_NAMES),
            Ok(Accepted::Dev {
                file_sha256: [9; 32]
            })
        );
        assert!(
            j(
                &format!(r"{}\LH-COLLECT.EXE", DIR.to_uppercase()),
                &CLIENT_NAMES
            )
            .is_ok()
        );
    }

    #[test]
    fn anything_else_is_refused_with_the_marker() {
        for (peer, names) in [
            // The integration test binary lives in target\debug\deps.
            (
                format!(r"{DIR}\deps\elevated-abc123.exe"),
                &CLIENT_NAMES[..],
            ),
            (format!(r"{DIR}\deps\lh-unlock.exe"), &CLIENT_NAMES[..]),
            (format!(r"{DIR}\evil.exe"), &CLIENT_NAMES[..]),
            (format!(r"{DIR}\lh-unlock.exe.exe"), &CLIENT_NAMES[..]),
            (
                r"C:\Users\x\Downloads\lh-unlock.exe".to_owned(),
                &CLIENT_NAMES[..],
            ),
            (format!(r"{DIR}2\lh-unlock.exe"), &CLIENT_NAMES[..]),
            (format!(r"{DIR}\lh-unlock.exe"), &HELPER_NAMES[..]),
            ("lh-unlock.exe".to_owned(), &CLIENT_NAMES[..]),
        ] {
            let r = j(&peer, names);
            match r {
                Err(Reject::Dev(why)) => assert!(why.starts_with(MARKER), "{why}"),
                other => panic!("{peer}: {other:?}"),
            }
        }
    }

    #[test]
    fn an_unreadable_file_is_refused() {
        let r = judge(
            &format!(r"{DIR}\lh-elevated.exe"),
            &format!(r"{DIR}\lh-unlock.exe"),
            &CLIENT_NAMES,
            |_| None,
        );
        assert_eq!(r, Err(Reject::Dev(NO_HASH)));
    }

    #[test]
    fn the_hash_is_not_read_for_a_refused_peer() {
        let r = judge(
            &format!(r"{DIR}\lh-elevated.exe"),
            r"C:\elsewhere\lh-unlock.exe",
            &CLIENT_NAMES,
            |_| panic!("hashed a file that was already refused"),
        );
        assert!(r.is_err());
    }

    #[test]
    fn every_refusal_text_carries_the_marker() {
        for t in [NOT_SAME_FOLDER, NOT_A_KNOWN_NAME, NO_HASH] {
            assert!(t.starts_with(MARKER));
        }
    }
}
