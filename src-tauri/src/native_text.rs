//! The texts Rust shows itself, in native boxes before or without a window:
//! the refusal when the app is started elevated, from any folder (ADR 0018
//! §2), and a failed start (ADR 0022: WebView2 missing, or other). They come
//! from src/locales, embedded at build time, in ONE language: Arabic when
//! Windows itself is shown in Arabic, English otherwise. The saved language
//! is not read before this check, and a native box has one text direction,
//! so two languages in it are not readable (found on the real box,
//! 2026-12-03).

#![forbid(unsafe_code)]

const EN: &str = include_str!("../../src/locales/en.json");
const AR: &str = include_str!("../../src/locales/ar.json");

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Lang {
    En,
    Ar,
}

impl Lang {
    /// From a Windows LANGID: the low 10 bits are the primary language,
    /// 0x01 is Arabic in every country.
    pub fn of(langid: u16) -> Self {
        if langid & 0x3FF == 0x01 {
            Lang::Ar
        } else {
            Lang::En
        }
    }
}

pub struct Text {
    pub title: String,
    pub body: String,
    pub rtl: bool,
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

/// `ui.native.<name>_title` and `ui.native.<name>_body`.
fn native(lang: Lang, name: &str) -> Text {
    let json = match lang {
        Lang::En => EN,
        Lang::Ar => AR,
    };
    let get =
        |part: &str| lookup(json, &["ui", "native", &format!("{name}_{part}")]).unwrap_or_default();
    Text {
        title: get("title"),
        body: get("body"),
        rtl: lang == Lang::Ar,
    }
}

pub fn elevated_refusal(lang: Lang) -> Text {
    native(lang, "elevated_refused")
}

/// The box after Tauri failed to start (ADR 0022).
pub fn start_failure(lang: Lang, webview2_installed: bool) -> Text {
    native(
        lang,
        if webview2_installed {
            "start_failed"
        } else {
            "webview2_missing"
        },
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_readable_standard_token_may_start() {
        assert!(!super::must_refuse(Some(false)));
        assert!(super::must_refuse(Some(true)));
        assert!(super::must_refuse(None));
    }

    use super::Lang;

    #[test]
    fn windows_in_any_arabic_gets_arabic_and_the_rest_english() {
        // ar-SA, ar-SY, ar-AE, and the neutral "ar".
        for id in [0x0401, 0x2801, 0x3801, 0x0001] {
            assert_eq!(Lang::of(id), Lang::Ar, "{id:#x}");
        }
        // en-US, nb-NO, fa-IR, he-IL, and "no answer".
        for id in [0x0409, 0x0414, 0x0429, 0x040D, 0] {
            assert_eq!(Lang::of(id), Lang::En, "{id:#x}");
        }
    }

    /// One language per box, complete, with its direction, and no word of
    /// Unlock: the Store edition has none (ADR 0019 §2).
    #[test]
    fn every_native_text_is_complete_in_one_language() {
        let arabic = |s: &str| s.chars().any(|c| ('\u{600}'..='\u{6FF}').contains(&c));
        for lang in [Lang::En, Lang::Ar] {
            for t in [
                super::elevated_refusal(lang),
                super::start_failure(lang, true),
                super::start_failure(lang, false),
            ] {
                assert!(!t.title.trim().is_empty() && !t.body.trim().is_empty());
                assert_eq!(arabic(&t.body), lang == Lang::Ar, "{}", t.body);
                assert_eq!(t.rtl, lang == Lang::Ar);
                assert!(!t.body.contains("Unlock"), "{}", t.body);
            }
        }
    }

    #[test]
    fn a_missing_runtime_gets_its_own_text() {
        for lang in [Lang::En, Lang::Ar] {
            let missing = super::start_failure(lang, false);
            assert!(missing.body.contains("WebView2"), "{}", missing.body);
            assert_ne!(missing.title, super::start_failure(lang, true).title);
        }
    }
}
