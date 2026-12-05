//! THE PUSH PATHS' LOAD HOLDS NO KEY PACKAGE, READS EVERYTHING ELSE, AND CANNOT BE WRITTEN.
//!
//! Measured on the bench iPhone 12 on 2026-12-01 (`1.8.4-alpha.8`): a 31 593 KiB `mls.bin` whose
//! keystore was mostly one-time key packages (11 600 of them, minted by key-package rounds whose
//! publication the server refused) got the iOS notification extension killed at its 65 MB jetsam
//! limit in the `decrypt` stage of every push - the state was held as the Swift buffer, a Rust
//! copy, the plaintext and the keystore at once. `MlsManager::load_for_push` borrows the sealed
//! bytes and drops every `KeyPackage` entry as it is read: a push never consumes one (only a
//! Welcome does, and the push paths process none).
//!
//! These are the three properties that make that safe: a message still decrypts and a commit still
//! applies through the view; the view really holds no key package; and the view REFUSES to be
//! saved, because its bytes would erase the pool this device published.
use mls_core::MlsManager;

const KEY: [u8; 32] = [42u8; 32];

/// A pair of devices sharing one group, Bob holding `pool` one-time key packages besides the
/// one Alice consumed - Bob's sealed state is what the extension would read.
fn bob_in_a_group_with_a_pool(tag: &str, pool: usize) -> (MlsManager, MlsManager, String) {
    let mut alice = MlsManager::load_or_create(&format!("{tag}-alice"), "dev-a", None).unwrap();
    let mut bob = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-b", None).unwrap();
    let gid = format!("{tag}-group");
    alice.create_group(gid.clone()).unwrap();
    let kp = bob.generate_key_package().unwrap();
    let (_commit, welcome, _added, _skipped) = alice.add_members_bulk(&gid, &[&kp]).unwrap();
    alice.merge_pending_commit_for(&gid).unwrap();
    let tree = alice.export_ratchet_tree_for(&gid).unwrap();
    bob.process_welcome(&welcome.unwrap(), Some(&tree)).unwrap();
    bob.generate_key_packages(pool).unwrap();
    (alice, bob, gid)
}

#[test]
fn the_view_reads_a_message_and_holds_no_key_package() {
    let (mut alice, bob, gid) = bob_in_a_group_with_a_pool("pushview-read", 40);
    assert_eq!(
        bob.key_package_keys().unwrap().len(),
        40,
        "the fixture's pool is in the whole state"
    );
    let sealed = bob.save_encrypted_with_key(&KEY).unwrap();

    let ciphertext = alice.send_message(&gid, b"hello from alice").unwrap();

    let mut view = MlsManager::load_for_push("pushview-read-bob", "dev-b", &sealed, &KEY).unwrap();
    assert!(
        view.key_package_keys().unwrap().is_empty(),
        "the push view must drop every KeyPackage entry while reading"
    );
    let plain = view
        .process_incoming_message(&gid, &ciphertext)
        .expect("a message decrypts through the view")
        .expect("an application message");
    assert_eq!(plain, b"hello from alice");

    // The whole load of the same bytes still holds the pool: the filter is scoped to the view.
    let whole =
        MlsManager::load_with_key("pushview-read-bob", "dev-b", Some(sealed), &KEY).unwrap();
    assert_eq!(
        whole.key_package_keys().unwrap().len(),
        40,
        "an ordinary load after a push view keeps every key package"
    );
}

#[test]
fn the_view_applies_a_commit_it_was_handed() {
    let (mut alice, bob, gid) = bob_in_a_group_with_a_pool("pushview-commit", 5);
    let sealed = bob.save_encrypted_with_key(&KEY).unwrap();

    // Alice moves the group one epoch ahead of Bob's stored state, then writes in the new epoch:
    // the push catch-up's shape (`decrypt_push_message_with_commits_with_key`).
    let carol = MlsManager::load_or_create("pushview-commit-carol", "dev-c", None).unwrap();
    let carol_kp = carol.generate_key_package().unwrap();
    let (commit, _welcome, _added, _skipped) = alice.add_members_bulk(&gid, &[&carol_kp]).unwrap();
    alice.merge_pending_commit_for(&gid).unwrap();
    let ciphertext = alice.send_message(&gid, b"after the commit").unwrap();

    let mut view =
        MlsManager::load_for_push("pushview-commit-bob", "dev-b", &sealed, &KEY).unwrap();
    view.process_incoming_message(&gid, &commit)
        .expect("a commit applies through the view");
    let plain = view
        .process_incoming_message(&gid, &ciphertext)
        .expect("the next epoch's message decrypts")
        .expect("an application message");
    assert_eq!(plain, b"after the commit");
}

#[test]
fn the_view_refuses_to_be_written() {
    let (_alice, bob, _gid) = bob_in_a_group_with_a_pool("pushview-write", 3);
    let sealed = bob.save_encrypted_with_key(&KEY).unwrap();
    let view = MlsManager::load_for_push("pushview-write-bob", "dev-b", &sealed, &KEY).unwrap();

    let refused = view
        .save_encrypted_with_key(&KEY)
        .expect_err("a view without its key packages must never be persisted");
    assert!(
        matches!(refused, mls_core::MlsError::PartialStateNotWritable(_)),
        "the refusal is typed, got {refused:?}"
    );
    assert!(
        view.save_state().is_err(),
        "the plain save is refused the same way"
    );
}
