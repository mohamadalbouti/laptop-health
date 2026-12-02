//! The texts Rust shows itself, in native boxes before or without a window:
//! the refusal when the app is started elevated, from any folder (ADR 0018
//! §2), and a failed start (ADR 0022: WebView2 missing, or other). They come
//! from src/locales, embedded at build time, in both languages at once:
//! the saved language is not read before this check.

#![forbid(unsafe_code)]

const EN: &str = include_str!("../../src/locales/en.json");
const AR: &str = include_str!("../../src/locales/ar.json");

pub struct Text {
    pub title: String,
    pub body: String,
}

fn lookup(json: &str, path: &[&str]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let mut cur = &v;
    for k in path {
        cur = cur.get(k)?;
    }
    cur.as_str().map(str::to_owned)
}

/// The start check (ADR 0018 §1): refuse when elevated, and when the
/// token's elevation cannot be read.
pub fn must_refuse(elevation: Option<bool>) -> bool {
    elevation != Some(false)
}

/// `ui.native.<name>_title` and `ui.native.<name>_body`, both languages.
fn native(name: &str) -> Text {
    let get = |json, part: &str| {
        lookup(json, &["ui", "native", &format!("{name}_{part}")]).unwrap_or_default()
    };
    let (en_t, ar_t) = (get(EN, "title"), get(AR, "title"));
    let (en_b, ar_b) = (get(EN, "body"), get(AR, "body"));
    Text {
        title: format!("{en_t} / {ar_t}"),
        body: format!("{en_b}\n\n{ar_b}"),
    }
}

pub fn elevated_refusal() -> Text {
    native("elevated_refused")
}

/// The box after Tauri failed to start (ADR 0022).
pub fn start_failure(webview2_installed: bool) -> Text {
    native(if webview2_installed {
        "start_failed"
    } else {
        "webview2_missing"
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_readable_standard_token_may_start() {
        assert!(!super::must_refuse(Some(false)));
        assert!(super::must_refuse(Some(true)));
        assert!(super::must_refuse(None));
    }

    #[test]
    fn both_languages_have_every_native_text() {
        for t in [
            super::elevated_refusal(),
            super::start_failure(true),
            super::start_failure(false),
        ] {
            for part in t.title.split(" / ").chain(t.body.split("\n\n")) {
                assert!(!part.trim().is_empty(), "{:?} / {:?}", t.title, t.body);
            }
        }
    }

    #[test]
    fn a_missing_runtime_gets_its_own_text() {
        let missing = super::start_failure(false);
        assert!(missing.body.contains("WebView2"), "{}", missing.body);
        assert_ne!(missing.title, super::start_failure(true).title);
    }
}
