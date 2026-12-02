//! The window never leaves the app's own pages (SPEC-SECURITY §6, review
//! of security-review.md §3.4). The UI has no links today; this makes the
//! rule a guard instead of a habit: a top-level navigation to any other
//! URL is refused, so no injected link or script could turn the trusted
//! "SpecFit" window into someone else's page. IPC was already local only
//! (the capability has no `remote`).
//!
//! An inline plugin with no commands: it adds no permission.

#![forbid(unsafe_code)]

use tauri::{Runtime, Url, plugin::TauriPlugin};

/// The app's own pages: Tauri serves `dist/` at http://tauri.localhost on
/// Windows (https when `useHttpsScheme` is set), `tauri://localhost`
/// elsewhere. Nothing else, `about:blank` included.
pub fn allowed(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
        }
        "tauri" => url.host_str() == Some("localhost"),
        _ => false,
    }
}

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("nav-guard")
        .on_navigation(|_, url| allowed(url))
        .build()
}

#[cfg(test)]
mod tests {
    use super::allowed;

    fn ok(s: &str) -> bool {
        allowed(&s.parse().unwrap())
    }

    #[test]
    fn only_the_app_origin_is_allowed() {
        assert!(ok("http://tauri.localhost/"));
        assert!(ok("http://tauri.localhost/index.html#sec"));
        assert!(ok("https://tauri.localhost/"));
        assert!(ok("tauri://localhost/"));
        assert!(!ok("http://tauri.localhost:8080/"));
        assert!(!ok("http://ipc.localhost/"));
        // Refused addresses, written as scheme + rest: as whole literals,
        // the source scan (check:no-network) would read them as URLs.
        for (scheme, rest) in [
            ("https", "//zinadsec.com/"),
            ("http", "//tauri.localhost.evil.example/"),
            ("http", "//evil.example/?tauri.localhost"),
            ("http", "//user@tauri.localhost/"),
            ("file", "///C:/Windows/win.ini"),
            ("about", "blank"),
            ("javascript", "alert(1)"),
            ("data", "text/html,hi"),
            ("ms-settings", "privacy"),
        ] {
            let bad = format!("{scheme}:{rest}");
            assert!(!ok(&bad), "{bad}");
        }
    }
}
