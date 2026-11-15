//! APIs: GetPackagePathByFullName,
//! PackageManager::FindPackageByUserSecurityIdPackageFullName (the
//! FindPackageForUser overload, current user), Package::SignatureKind,
//! Package::Status, PackageStatus::VerifyIsOK.
//!
//! Package facts for a packaged process (ADR 0012 §4). The identity comes
//! from the process (`process::Opened::package_full_name`), never from a
//! path containing `WindowsApps`. Read-only: the package manager is only
//! asked about a package by its exact full name; nothing is installed,
//! removed, registered or staged. It answers from the local package
//! repository: no network.

use crate::parse::from_wide;
use std::collections::BTreeMap;
use windows::Management::Deployment::PackageManager;
use windows::Win32::Storage::Packaging::Appx::GetPackagePathByFullName;
use windows::core::{HSTRING, PWSTR};

/// What the system says about one package, raw.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawPackage {
    /// PackageSignatureKind as its number (0 None .. 4 System).
    pub signature_kind: i32,
    /// PackageStatus.VerifyIsOK().
    pub status_ok: bool,
    /// The package's install folder; `None` if it could not be read.
    pub install_path: Option<String>,
}

/// One package manager and a cache by full name: a scan sees the same
/// package in many processes.
pub struct Lookup {
    manager: Option<PackageManager>,
    cache: BTreeMap<String, Option<RawPackage>>,
}

impl Default for Lookup {
    fn default() -> Self {
        Self::new()
    }
}

impl Lookup {
    /// COM must be initialized on this thread.
    pub fn new() -> Self {
        Self {
            manager: PackageManager::new().ok(),
            cache: BTreeMap::new(),
        }
    }

    /// `None`: the package is not registered for the current user, or the
    /// lookup failed. Never a guess.
    pub fn find(&mut self, full_name: &str) -> Option<RawPackage> {
        if let Some(hit) = self.cache.get(full_name) {
            return hit.clone();
        }
        let found = self.manager.as_ref().and_then(|m| query(m, full_name));
        self.cache.insert(full_name.to_owned(), found.clone());
        found
    }
}

fn query(manager: &PackageManager, full_name: &str) -> Option<RawPackage> {
    if full_name.is_empty() || full_name.contains(char::from(0)) {
        return None;
    }
    let name = HSTRING::from(full_name);
    // An empty user SID means the current user.
    let package = manager
        .FindPackageByUserSecurityIdPackageFullName(&HSTRING::new(), &name)
        .ok()?;
    let signature_kind = package.SignatureKind().ok()?.0;
    let status_ok = package.Status().ok()?.VerifyIsOK().ok()?;
    Some(RawPackage {
        signature_kind,
        status_ok,
        install_path: install_path(&name),
    })
}

fn install_path(full_name: &HSTRING) -> Option<String> {
    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    // SAFETY: `buf` holds `len` u16s; the API writes at most that many,
    // NUL included, and the name is a valid NUL-terminated string.
    let rc =
        unsafe { GetPackagePathByFullName(full_name, &mut len, Some(PWSTR(buf.as_mut_ptr()))) };
    (rc.0 == 0)
        .then(|| from_wide(&buf))
        .filter(|p| !p.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unknown_package_is_none_and_cached() {
        let _com = crate::ffi::com::init();
        let mut l = Lookup::new();
        let name = "NoSuch.Package_1.0.0.0_x64__0000000000000";
        assert_eq!(l.find(name), None);
        assert_eq!(l.find(name), None);
        assert_eq!(l.cache.len(), 1);
        assert_eq!(l.find(""), None);
    }
}
