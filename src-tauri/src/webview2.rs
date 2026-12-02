//! Is the WebView2 Runtime installed? (Store policy 10.4.1, ADR 0022.)
//!
//! Asked only after Tauri failed to start, to choose the message: a missing
//! runtime gets its own explanation, anything else a general one. It is not
//! a gate before start: a wrong "absent" here must never stop an app that
//! would have worked.
//!
//! Microsoft's documented check: the `pv` value of the runtime's EdgeUpdate
//! client key, machine-wide (32-bit view) or per user. Missing, empty or
//! 0.0.0.0 means not installed.

#![forbid(unsafe_code)]

use lh_collector::ffi::registry::{self, Root};

const MACHINE: &str =
    r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const USER: &str = r"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

/// A `pv` value that names an installed runtime.
pub fn is_version(pv: Option<&str>) -> bool {
    pv.map(str::trim)
        .is_some_and(|v| !v.is_empty() && v != "0.0.0.0")
}

pub fn installed() -> bool {
    [(Root::LocalMachine, MACHINE), (Root::CurrentUser, USER)]
        .into_iter()
        .any(|(root, path)| {
            registry::open(root, path)
                .ok()
                .and_then(|k| k.get("pv"))
                .is_some_and(|v| is_version(v.as_str()))
        })
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_real_version_counts() {
        assert!(super::is_version(Some("158.0.4370.45")));
        for v in [None, Some(""), Some("  "), Some("0.0.0.0")] {
            assert!(!super::is_version(v), "{v:?}");
        }
    }

    /// Every machine that builds or tests this app runs WebView2.
    #[test]
    fn this_machine_has_it() {
        assert!(super::installed());
    }
}
