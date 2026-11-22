//! APIs: BCryptHash (BCRYPT_SHA256_ALG_HANDLE), BCryptGenRandom
//! (BCRYPT_USE_SYSTEM_PREFERRED_RNG).
//!
//! The system's own SHA-256 and RNG: no crate (ADR 0013 §8).

use windows::Win32::Security::Cryptography::{
    BCRYPT_SHA256_ALG_HANDLE, BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom, BCryptHash,
};

/// Largest file `sha256_file` reads. The images it hashes are a few MiB.
pub const MAX_HASHED_FILE: u64 = 256 * 1024 * 1024;

pub fn sha256(data: &[u8]) -> Option<[u8; 32]> {
    let mut out = [0u8; 32];
    // SAFETY: the pseudo-handle needs no open; input and output are slices
    // whose lengths the wrapper passes.
    let st = unsafe { BCryptHash(BCRYPT_SHA256_ALG_HANDLE, None, data, &mut out) };
    st.is_ok().then_some(out)
}

/// SHA-256 of a local file's contents. Remote paths are refused before
/// any open (ADR 0012 §0).
pub fn sha256_file(path: &str) -> Option<[u8; 32]> {
    if !super::sys::is_local_file_path(path) {
        return None;
    }
    let len = std::fs::metadata(path).ok()?.len();
    if len > MAX_HASHED_FILE {
        return None;
    }
    sha256(&std::fs::read(path).ok()?)
}

/// 16 bytes from the system RNG.
pub fn random16() -> Option<[u8; 16]> {
    let mut out = [0u8; 16];
    // SAFETY: no algorithm handle with the system-preferred flag; the
    // wrapper passes the slice length.
    let st = unsafe { BCryptGenRandom(None, &mut out, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
    st.is_ok().then_some(out)
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_known_answers() {
        assert_eq!(
            hex(&sha256(b"").unwrap()),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hex(&sha256(b"abc").unwrap()),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn a_file_hashes_like_its_bytes_and_remote_is_refused() {
        let dir = std::env::temp_dir().join(format!("lh-hash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("x.bin");
        std::fs::write(&f, b"abc").unwrap();
        assert_eq!(sha256_file(&f.to_string_lossy()), sha256(b"abc"));
        assert_eq!(sha256_file(r"\\localhost\c$\Windows\win.ini"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn random_draws_differ() {
        let (a, b) = (random16().unwrap(), random16().unwrap());
        assert_ne!(a, b);
        assert_ne!(a, [0; 16]);
    }
}
