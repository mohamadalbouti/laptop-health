//! Who is on the other end of the pipe (ADR 0013 §4), judged on facts the
//! caller gathered. Pure: the facts are injected, so every refusal is
//! tested without a second process.
//!
//! Both sides use the same judgment:
//! - the helper on its client, after GetNamedPipeClientProcessId;
//! - the client on its helper, after it has checked that the pipe server
//!   is the very process it launched (`check_launched`).
//!
//! Release rule, without exception: both images carry a valid embedded
//! Authenticode signature (WinVerifyTrust = 0, no network) and the SHA-256
//! thumbprints of their signer certificates are equal. Unsigned is a
//! refusal. The development fallback (`dev_peer`) exists in debug builds
//! only and is consulted only when this function says `Unsigned`.

#![forbid(unsafe_code)]

/// The signer of one image, as `ffi::signer` read it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SignerFacts {
    /// Raw WinVerifyTrust result on the embedded signature; `None` = the
    /// check could not run.
    pub trust_result: Option<i32>,
    /// SHA-256 of the signer's leaf certificate.
    pub thumbprint: Option<[u8; 32]>,
}

impl SignerFacts {
    fn is_trusted(&self) -> bool {
        self.trust_result == Some(0)
    }
}

/// What the caller learned about the process on the other end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PeerFacts {
    pub pid: u32,
    /// Win32 image path from QueryFullProcessImageNameW on a handle that
    /// is still open (so the pid cannot have been reused).
    pub image: Option<String>,
    pub signer: SignerFacts,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reject {
    /// The pipe did not say who the peer is.
    NoPeerPid,
    /// The peer process could not be opened (PROCESS_QUERY_LIMITED_INFORMATION).
    NotOpened,
    NoImagePath,
    /// Client side: the pipe server is not the process this client launched.
    NotLaunchedProcess {
        launched: u32,
        server: u32,
    },
    /// Client side: the launched process runs another image than the one launched.
    NotLaunchedImage,
    /// One side, or both, has no valid embedded signature. The only
    /// refusal a debug build may reconsider (`dev_peer`).
    Unsigned {
        own: Option<i32>,
        peer: Option<i32>,
    },
    /// Signed, but the signer certificate could not be read.
    NoThumbprint,
    /// Both signed, by different certificates. Never reconsidered.
    SignerMismatch,
    /// Helper side: the client's image is not one of the known clients in
    /// the helper's own folder. Checked before the client's file is opened.
    NotBeside,
    /// Refused by the development fallback (debug builds only).
    Dev(&'static str),
}

impl std::fmt::Display for Reject {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Reject::NoPeerPid => write!(f, "the pipe did not name its peer process"),
            Reject::NotOpened => write!(f, "the peer process could not be opened"),
            Reject::NoImagePath => write!(f, "the peer's image path could not be read"),
            Reject::NotLaunchedProcess { launched, server } => write!(
                f,
                "the pipe server is process {server}, not the launched helper {launched}"
            ),
            Reject::NotLaunchedImage => {
                write!(f, "the launched process does not run the launched image")
            }
            Reject::Unsigned { own, peer } => write!(
                f,
                "no valid signature (own: {}, peer: {})",
                hr(*own),
                hr(*peer)
            ),
            Reject::NoThumbprint => write!(f, "the signer certificate could not be read"),
            Reject::SignerMismatch => write!(f, "the peer is signed by another certificate"),
            Reject::NotBeside => write!(
                f,
                "the client is not a known program in the helper's folder"
            ),
            Reject::Dev(why) => write!(f, "{why}"),
        }
    }
}

fn hr(v: Option<i32>) -> String {
    v.map_or_else(
        || "not checked".to_owned(),
        |h| format!("{:#010x}", h as u32),
    )
}

/// What an accepted peer was accepted on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Accepted {
    /// The release rule: same signer certificate.
    Signed { thumbprint: [u8; 32] },
    /// The development fallback: the peer's file hash, recorded.
    Dev { file_sha256: [u8; 32] },
}

/// The release judgment. Nothing here depends on the build.
pub fn judge_signed(own: &SignerFacts, peer: &SignerFacts) -> Result<Accepted, Reject> {
    if !own.is_trusted() || !peer.is_trusted() {
        return Err(Reject::Unsigned {
            own: own.trust_result,
            peer: peer.trust_result,
        });
    }
    match (own.thumbprint, peer.thumbprint) {
        (Some(a), Some(b)) if a == b => Ok(Accepted::Signed { thumbprint: a }),
        (Some(_), Some(_)) => Err(Reject::SignerMismatch),
        _ => Err(Reject::NoThumbprint),
    }
}

/// Paths compare case-insensitively in ASCII only. Anything that is not a
/// Win32 drive or UNC path never matches.
///
/// Full Unicode case mapping (`to_uppercase`) is not what NTFS does: it
/// turns U+FB01 into "FI", so `C:\Program <U+FB01>les` (a folder any
/// user may create) would equal `C:\Program Files` (ADR 0021 §4). A non-ASCII path
/// that differs only in case is refused: the safe side.
pub fn same_path(a: &str, b: &str) -> bool {
    let ok = |p: &str| crate::parse::win32_path(p).as_deref() == Some(p);
    ok(a) && ok(b) && a.eq_ignore_ascii_case(b)
}

/// File names the helper accepts as its client, in every build: the app
/// and the two command-line clients. They are installed beside the helper.
pub const CLIENT_NAMES: [&str; 3] = ["laptop-health.exe", "lh-collect.exe", "lh-unlock.exe"];

/// Helper side, BEFORE the client's file is opened (ADR 0002: the client's
/// executable path is checked; ADR 0013 §1: the helper parses no file an
/// attacker chose). The client must run an image in the helper's own
/// folder, which `check_location` proved only an administrator can
/// change, under one of `names`. So the elevated helper only ever runs
/// WinVerifyTrust on files an administrator put there.
pub fn check_beside(own_image: &str, peer_image: &str, names: &[&str]) -> Result<(), Reject> {
    let split = |p: &str| {
        p.rfind('\\')
            .map(|i| (p[..i].to_owned(), p[i + 1..].to_owned()))
    };
    let (Some((own_dir, _)), Some((peer_dir, peer_name))) = (split(own_image), split(peer_image))
    else {
        return Err(Reject::NotBeside);
    };
    if !same_path(&own_dir, &peer_dir) || !names.iter().any(|n| n.eq_ignore_ascii_case(&peer_name))
    {
        return Err(Reject::NotBeside);
    }
    Ok(())
}

/// Client side, before the signature judgment: the pipe server is the
/// process the client launched (its handle is still in the client's hand,
/// so the pid is not reused), and that process runs the image launched.
pub fn check_launched(
    launched_pid: u32,
    launched_image: &str,
    server: &PeerFacts,
) -> Result<(), Reject> {
    if server.pid != launched_pid {
        return Err(Reject::NotLaunchedProcess {
            launched: launched_pid,
            server: server.pid,
        });
    }
    match &server.image {
        None => Err(Reject::NoImagePath),
        Some(img) if same_path(img, launched_image) => Ok(()),
        Some(_) => Err(Reject::NotLaunchedImage),
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn the_helper_only_judges_known_clients_in_its_own_folder() {
        let own = r"C:\Program Files\SpecFit\lh-elevated.exe";
        let ok = |p: &str| super::check_beside(own, p, &super::CLIENT_NAMES);
        assert_eq!(ok(r"C:\Program Files\SpecFit\laptop-health.exe"), Ok(()));
        assert_eq!(ok(r"c:\program files\specfit\LH-COLLECT.EXE"), Ok(()));
        assert_eq!(ok(r"C:\Program Files\SpecFit\lh-unlock.exe"), Ok(()));
        for bad in [
            r"C:\Users\x\Downloads\laptop-health.exe",
            r"C:\Program Files\SpecFit\sub\laptop-health.exe",
            r"C:\Program Files\SpecFit\cmd.exe",
            r"C:\Program Files\SpecFit\laptop-health.exe.evil",
            r"C:\Program Files\SpecFit\..\SpecFit\laptop-health.exe",
            r"\server\share\SpecFit\laptop-health.exe",
            r"laptop-health.exe",
            "",
        ] {
            assert_eq!(ok(bad), Err(super::Reject::NotBeside), "{bad}");
        }
    }

    use super::*;

    const NOSIG: i32 = 0x800B_0100_u32 as i32; // TRUST_E_NOSIGNATURE
    const BAD_DIGEST: i32 = 0x8009_6010_u32 as i32; // TRUST_E_BAD_DIGEST

    fn signed(t: u8) -> SignerFacts {
        SignerFacts {
            trust_result: Some(0),
            thumbprint: Some([t; 32]),
        }
    }

    #[test]
    fn same_signer_is_accepted() {
        assert_eq!(
            judge_signed(&signed(1), &signed(1)),
            Ok(Accepted::Signed {
                thumbprint: [1; 32]
            })
        );
    }

    #[test]
    fn an_unsigned_peer_is_refused() {
        let unsigned = SignerFacts {
            trust_result: Some(NOSIG),
            thumbprint: None,
        };
        assert_eq!(
            judge_signed(&signed(1), &unsigned),
            Err(Reject::Unsigned {
                own: Some(0),
                peer: Some(NOSIG)
            })
        );
        // A thumbprint without a valid signature counts for nothing.
        let tampered = SignerFacts {
            trust_result: Some(BAD_DIGEST),
            thumbprint: Some([1; 32]),
        };
        assert!(matches!(
            judge_signed(&signed(1), &tampered),
            Err(Reject::Unsigned { .. })
        ));
        // Not checked at all is not signed.
        assert!(matches!(
            judge_signed(&signed(1), &SignerFacts::default()),
            Err(Reject::Unsigned { .. })
        ));
    }

    #[test]
    fn an_unsigned_self_accepts_no_one() {
        // A build that is not signed has nothing to compare against: even a
        // correctly signed peer is refused by the release rule.
        assert!(matches!(
            judge_signed(&SignerFacts::default(), &signed(1)),
            Err(Reject::Unsigned { own: None, .. })
        ));
    }

    #[test]
    fn another_signer_is_refused_and_is_not_unsigned() {
        assert_eq!(
            judge_signed(&signed(1), &signed(2)),
            Err(Reject::SignerMismatch)
        );
        let blind = SignerFacts {
            trust_result: Some(0),
            thumbprint: None,
        };
        assert_eq!(judge_signed(&signed(1), &blind), Err(Reject::NoThumbprint));
        assert_eq!(judge_signed(&blind, &signed(1)), Err(Reject::NoThumbprint));
    }

    #[test]
    fn the_client_refuses_a_server_it_did_not_launch() {
        let helper = r"C:\Program Files\LH\lh-elevated.exe";
        let server = |pid, image: Option<&str>| PeerFacts {
            pid,
            image: image.map(str::to_owned),
            signer: signed(1),
        };
        assert_eq!(
            check_launched(100, helper, &server(100, Some(helper))),
            Ok(())
        );
        assert_eq!(
            check_launched(
                100,
                helper,
                &server(100, Some(r"c:\program files\lh\LH-ELEVATED.EXE"))
            ),
            Ok(()),
            "Windows paths are case-insensitive"
        );
        // A squatter that created the pipe first: another pid.
        assert_eq!(
            check_launched(100, helper, &server(666, Some(helper))),
            Err(Reject::NotLaunchedProcess {
                launched: 100,
                server: 666
            })
        );
        // The right pid running something else.
        assert_eq!(
            check_launched(
                100,
                helper,
                &server(100, Some(r"C:\Users\x\Downloads\lh-elevated.exe"))
            ),
            Err(Reject::NotLaunchedImage)
        );
        assert_eq!(
            check_launched(100, helper, &server(100, None)),
            Err(Reject::NoImagePath)
        );
        // Not Win32 paths: never equal, even to themselves.
        assert!(!same_path(r"\Device\X\a.exe", r"\Device\X\a.exe"));
        assert!(!same_path("a.exe", "a.exe"));
        // ASCII case is folded; Unicode case mapping is not.
        assert!(same_path(
            r"C:\Program Files\SpecFit",
            r"c:\PROGRAM FILES\specfit"
        ));
        assert!(!same_path(
            "C:\\Program \u{FB01}les\\SpecFit",
            r"C:\Program Files\SpecFit"
        ));
        assert!(!same_path("C:\\Stra\u{DF}e", r"C:\STRASSE"));
    }

    #[test]
    fn refusals_say_why() {
        let r = Reject::Unsigned {
            own: Some(0),
            peer: Some(NOSIG),
        };
        assert_eq!(
            r.to_string(),
            "no valid signature (own: 0x00000000, peer: 0x800b0100)"
        );
    }
}
