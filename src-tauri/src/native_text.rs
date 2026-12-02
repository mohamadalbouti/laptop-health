//! The one user-facing text Rust shows itself: the refusal box when the
//! app is started elevated, from any folder (ADR 0018 §2). It comes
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

const TITLE: [&str; 3] = ["ui", "native", "elevated_refused_title"];
const BODY: [&str; 3] = ["ui", "native", "elevated_refused_body"];

/// The start check (ADR 0018 §1): refuse when elevated, and when the
/// token's elevation cannot be read.
pub fn must_refuse(elevation: Option<bool>) -> bool {
    elevation != Some(false)
}

pub fn elevated_refusal() -> Text {
    let get = |json, path: &[&str]| lookup(json, path).unwrap_or_default();
    let (en_t, ar_t) = (get(EN, &TITLE), get(AR, &TITLE));
    let (en_b, ar_b) = (get(EN, &BODY), get(AR, &BODY));
    Text {
        title: format!("{en_t} / {ar_t}"),
        body: format!("{en_b}\n\n{ar_b}"),
    }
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
    fn both_languages_have_the_refusal_text() {
        let t = super::elevated_refusal();
        for part in t.title.split(" / ").chain(t.body.split("\n\n")) {
            assert!(!part.trim().is_empty(), "{:?} / {:?}", t.title, t.body);
        }
    }
}
