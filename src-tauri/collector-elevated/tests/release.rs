//! Layer 2 of keeping the development fallback out of releases (ADR 0013
//! §4): on the real, unsigned binaries of THIS build, the judgment the
//! helper applies to a client.
//!
//! - release build (`cargo test --release`, run in CI): lh-unlock.exe,
//!   unsigned, in the helper's own folder, under a listed name, is
//!   REFUSED as unsigned. Exactly the client a debug build accepts.
//! - debug build: the same peer is accepted by the development check, so
//!   the release assertion is known to test the case that matters.

#![cfg(windows)]
#![forbid(unsafe_code)]

use lh_collector::elevation::peer::{Accepted, PeerFacts, Reject};
use lh_collector::elevation::verify::{self, Side};
use lh_collector::ffi;

fn helper_judging_lh_unlock() -> Result<Accepted, Reject> {
    let helper = env!("CARGO_BIN_EXE_lh-elevated");
    let unlock = env!("CARGO_BIN_EXE_lh-unlock");
    let peer = PeerFacts {
        pid: 0,
        image: Some(unlock.to_owned()),
        signer: ffi::signer::embedded_signer(unlock),
    };
    verify::judge(Side::Helper, helper, &peer)
}

#[cfg(not(debug_assertions))]
#[test]
fn release_refuses_an_unsigned_client_next_to_the_helper() {
    match helper_judging_lh_unlock() {
        Err(Reject::Unsigned { .. }) => {}
        other => panic!("release accepted or misjudged an unsigned client: {other:?}"),
    }
}

#[cfg(debug_assertions)]
#[test]
fn debug_accepts_the_same_client_through_the_development_check() {
    assert!(matches!(
        helper_judging_lh_unlock(),
        Ok(Accepted::Dev { .. })
    ));
}
