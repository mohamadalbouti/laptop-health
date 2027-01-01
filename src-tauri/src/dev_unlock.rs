//! Unlock in a development build (ADR 0014 §D, the user's answer to §C.2).
//!
//! A debug build cannot run the real helper: the client refuses a helper
//! in a folder a standard user can write to (ADR 0013 §6), and that is
//! every `target\debug`. That guard stays as it is, and the app is NOT
//! added to the helper's development client list (`dev_peer::CLIENT_NAMES`).
//! Instead, Unlock in a debug build returns a synthetic snapshot with the
//! elevated fields (`fixtures/snapshots/synth-unlocked.json`), and the UI
//! labels it "development only". No UAC, no helper, nothing elevated.
//!
//! Kept out of release builds the way the development peer check is
//! (ADR 0013 §4): the module is compiled only with `debug_assertions`, and
//! CI scans the built `laptop-health.exe` of both profiles for `MARKER`:
//! present in debug, absent from release (tools/check-dev-fallback.ts).

#![cfg(debug_assertions)]
#![forbid(unsafe_code)]

/// Unique text carried by every development unlock reply. CI looks for it
/// in the built binaries; do not reuse it anywhere else, and keep it a
/// plain ASCII literal (the CI check reads it from this line).
pub const MARKER: &str = "LH-DEV-UNLOCK-FIXTURE-7b3d90c4";

/// Synthetic data, checked by `npm run check:fixtures` like every fixture.
const FIXTURE: &str = include_str!("../../fixtures/snapshots/synth-unlocked.json");

/// The fixture as the snapshot of the round. `None` only if the embedded
/// file is not JSON, which the test below rules out.
pub fn snapshot() -> Option<serde_json::Value> {
    serde_json::from_str(FIXTURE).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fixture_is_an_unlocked_snapshot_of_this_schema() {
        let s = snapshot().expect("fixture parses");
        assert_eq!(s["schemaVersion"], lh_collector::model::SCHEMA_VERSION);
        assert!(s.get("tpm").is_some() && s.get("disks").is_some(), "carries elevated fields");
    }
}
