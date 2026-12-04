//! A LAST-RESORT PACKAGE IS REPLACED AT HALF ITS LIFETIME, NOT AT ITS END (2026-12-03).
//!
//! The delivery service serves the row a device last published until that device publishes again,
//! which it does only on a connection. A package republished until it elapsed therefore died on the
//! server before its device replaced it, and stayed dead for as long as the device was away -
//! measured on production 2026-12-03: three current-build rows elapsed while their devices were
//! away, and 109 of the 541 devices that published that week republished a package with under 14
//! days to live. `existing_last_resort_key_package` now offers a held package only while half its
//! lifetime remains, so a published row outlives 42 days of absence.
use mls_core::MlsManager;
use mls_core::state::{LAST_RESORT_REPUBLISH_MIN_REMAINING, life_left_to_republish};

const DAY: u64 = 60 * 60 * 24;

fn device(user: &str) -> MlsManager {
    MlsManager::load_or_create(user, "rotation-test", None).expect("create the device")
}

/// The instant `days` before a package's own `not_after`. THE TESTS READ NO WALL CLOCK: openmls
/// stamps a package with the system time at mint and offers no way to pass one, so every instant
/// asked about is derived from the minted package's own lifetime instead.
fn days_before_end(not_after: u64, days: u64) -> u64 {
    not_after - days * DAY
}

#[test]
fn the_threshold_is_half_the_lifetime_and_its_boundary_is_exact() {
    assert_eq!(LAST_RESORT_REPUBLISH_MIN_REMAINING, (1, 2));
    let (before, after) = (1_000, 1_000 + 84 * DAY);
    let half = before + 42 * DAY;
    assert!(life_left_to_republish(before, after, before));
    assert!(
        life_left_to_republish(before, after, half),
        "exactly half left is still enough"
    );
    assert!(
        !life_left_to_republish(before, after, half + 1),
        "one second past half is a remint"
    );
    assert!(!life_left_to_republish(before, after, after));
    assert!(
        !life_left_to_republish(before, after, after + DAY),
        "an elapsed package never qualifies"
    );
}

#[test]
fn a_held_package_is_republished_before_half_its_life_and_reminted_after() {
    let m = device("alice-rotation");
    let minted = m.generate_last_resort_key_package().expect("a fallback");

    // 44 days before its end it has more than half its 84-day life left.
    let early = m
        .existing_last_resort_key_package(days_before_end(minted.not_after, 44))
        .expect("ask")
        .expect("more than half its life is left: the held package is republished");
    assert_eq!(
        early.public, minted.public,
        "republished, not reminted - reuse is what the extension means"
    );
    assert_eq!(early.not_after, minted.not_after);

    assert!(
        m.existing_last_resort_key_package(days_before_end(minted.not_after, 40))
            .expect("ask")
            .is_none(),
        "past half its lifetime the device must mint: a package republished now would die on the \
         server before a device away for six weeks could replace it"
    );
}

#[test]
fn a_package_too_old_to_republish_is_still_kept_for_the_peers_that_hold_it() {
    let m = device("alice-kept");
    let minted = m.generate_last_resort_key_package().expect("a fallback");
    let past_half = days_before_end(minted.not_after, 40);

    // Past half its life the round mints a new one, but the old one may already have been served:
    // a Welcome built on it must still open. Only its own lifetime deletes it.
    assert!(
        m.existing_last_resort_key_package(past_half)
            .expect("ask")
            .is_none()
    );
    assert_eq!(
        m.prune_key_packages_expired_at(past_half).expect("prune"),
        0,
        "a package no longer republished is still valid, and nothing may delete it yet"
    );
    assert_eq!(
        m.key_package_census_at(past_half)
            .expect("census")
            .last_resort,
        1
    );
}
