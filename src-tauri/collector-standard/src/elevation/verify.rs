//! Gathering the facts `peer` judges, through `ffi` (Windows only).
//!
//! One entry point per side, so the development fallback is consulted in
//! exactly one place, and only for `Reject::Unsigned`: a peer signed by
//! another certificate is never reconsidered.

use super::peer::{self, Accepted, PeerFacts, Reject};
use crate::ffi;

/// Which side is judging: decides the debug name list only.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// `lh-elevated` judging the client that connected.
    Helper,
    /// The client judging the helper it launched.
    Client,
}

/// This program's own image as a contract Win32 path.
pub fn own_image() -> Option<String> {
    let p = std::env::current_exe().ok()?;
    crate::parse::win32_path(p.to_str()?)
}

/// The folder of a Win32 image path (`C:\a\b.exe` -> `C:\a`).
pub fn folder_of(image: &str) -> Option<&str> {
    ffi::access::folder_of(image)
}

/// The peer, opened by pid with PROCESS_QUERY_LIMITED_INFORMATION. The
/// handle is returned with the facts and must be kept while they are
/// used: as long as it is open the pid cannot name another process.
///
/// `beside`: on the helper side, the helper's own image and the client
/// names; the client's place is checked BEFORE its file is opened
/// (`peer::check_beside`). The client side passes `None`: it checks the
/// helper with `peer::check_launched`.
pub fn open_peer(
    pid: u32,
    beside: Option<(&str, &[&str])>,
) -> Result<(ffi::process::Opened, PeerFacts), Reject> {
    let h = ffi::process::open(pid).map_err(|_| Reject::NotOpened)?;
    let image = h
        .image_path()
        .ok()
        .and_then(|p| crate::parse::win32_path(&p))
        .ok_or(Reject::NoImagePath)?;
    if let Some((own, names)) = beside {
        peer::check_beside(own, &image, names)?;
    }
    let signer = ffi::signer::embedded_signer(&image);
    let facts = PeerFacts {
        pid,
        image: Some(image),
        signer,
    };
    Ok((h, facts))
}

/// The judgment, with the debug fallback where it exists.
pub fn judge(side: Side, own_image: &str, peer: &PeerFacts) -> Result<Accepted, Reject> {
    let own = ffi::signer::embedded_signer(own_image);
    match peer::judge_signed(&own, &peer.signer) {
        #[cfg(debug_assertions)]
        Err(Reject::Unsigned { .. }) => {
            let names: &[&str] = match side {
                Side::Helper => &super::dev_peer::CLIENT_NAMES,
                Side::Client => &super::dev_peer::HELPER_NAMES,
            };
            let image = peer.image.as_deref().ok_or(Reject::NoImagePath)?;
            super::dev_peer::judge(own_image, image, names, ffi::hash::sha256_file)
        }
        other => {
            let _ = side;
            other
        }
    }
}

/// A short record of what the peer was accepted on.
pub fn describe(a: &Accepted) -> String {
    match a {
        Accepted::Signed { thumbprint } => {
            format!("signed, signer sha256 {}", ffi::hash::hex(thumbprint))
        }
        Accepted::Dev { file_sha256 } => {
            format!("debug build, file sha256 {}", ffi::hash::hex(file_sha256))
        }
    }
}
