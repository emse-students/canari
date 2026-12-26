//! A BUNDLE A WELCOME CONSUMED MUST LEAVE THE PERSISTED STATE, WHICHEVER GUARD ANSWERS THE WELCOME.
//!
//! openmls deletes a one-time private bundle inside `StagedWelcome::build_from_welcome` (the
//! bundle is the proof the Welcome was addressed to this device, and it is single use). The
//! deletion happens in the storage provider, BEFORE `process_welcome` can fail or answer. A Welcome
//! refused after that point (`GroupAlreadyExists`: a parallel or duplicate Welcome for a group the
//! device already holds) returned without invalidating the CBOR snapshot, so `save_state` handed
//! back the cached snapshot that still held the consumed bundle: the deletion never reached
//! `mls.bin` until some unrelated mutation, and a reload brought a dead private bundle back for its
//! 84-day lifetime.
//!
//! The only deletion rule that needs no server is this one: a bundle whose KeyPackage a Welcome we
//! processed was built on can never serve again. This asserts it reaches the persisted state.
use mls_core::MlsManager;

fn device(user: &str) -> MlsManager {
    MlsManager::load_or_create(user, "dev1", None).expect("create the device")
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("a clock after 1970")
        .as_secs()
}

#[test]
fn a_welcome_refused_after_consuming_its_bundle_still_persists_the_consumption() {
    let mut alice = device("alice-consumed");
    let mut bob = device("bob-consumed");
    let gid = "g-consumed-1";
    alice.create_group(gid.to_string()).expect("create_group");

    let kp1 = bob.generate_key_package().expect("kp1");
    let kp2 = bob.generate_key_package().expect("kp2");

    let (_, w1, _, _) = alice.add_members_bulk(gid, &[&kp1]).expect("add v1");
    alice.merge_pending_commit_for(gid).expect("confirm v1");
    let w1 = w1.expect("welcome v1");
    let rt1 = alice.export_ratchet_tree_for(gid).expect("tree v1");

    alice
        .remove_members_for_devices(gid, &["bob-consumed:dev1"])
        .expect("remove");
    alice.merge_pending_commit_for(gid).expect("confirm remove");
    let (_, w2, _, _) = alice.add_members_bulk(gid, &[&kp2]).expect("add v2");
    alice.merge_pending_commit_for(gid).expect("confirm v2");
    let w2 = w2.expect("welcome v2");
    let rt2 = alice.export_ratchet_tree_for(gid).expect("tree v2");

    bob.process_welcome(&w1, Some(&rt1)).expect("join on v1");
    // The snapshot is clean from here on: only a mutation can dirty it again.
    bob.save_state().expect("settle the snapshot");
    assert_eq!(
        bob.key_package_census_at(now()).unwrap().one_time,
        1,
        "kp2 is still held"
    );

    // The parallel Welcome: the group is already active, so the join is refused - after openmls
    // consumed kp2's bundle.
    let refused = bob.process_welcome(&w2, Some(&rt2));
    assert!(
        refused.is_err(),
        "the parallel welcome joins nothing: {refused:?}"
    );
    assert!(
        !bob.key_package_has_private(&kp2).unwrap(),
        "openmls consumed the bundle in memory"
    );

    let snapshot = bob.save_state().expect("save after the refused welcome");
    let reloaded =
        MlsManager::load_or_create("bob-consumed", "dev1", Some(snapshot)).expect("reload");
    assert!(
        !reloaded.key_package_has_private(&kp2).unwrap(),
        "the consumed bundle came back from the persisted state"
    );
    assert_eq!(reloaded.key_package_census_at(now()).unwrap().one_time, 0);
}

/// The refusal that matters most: `build_from_welcome` itself fails AFTER openmls consumed the
/// bundle (here the GroupInfo AEAD check, the Welcome's last field, with one flipped byte).
#[test]
fn a_welcome_that_fails_inside_build_from_welcome_still_persists_the_consumption() {
    let mut alice = device("alice-corrupt");
    let mut bob = device("bob-corrupt");
    let gid = "g-consumed-2";
    alice.create_group(gid.to_string()).expect("create_group");
    let kp = bob.generate_key_package().expect("kp");
    let (_, w, _, _) = alice.add_members_bulk(gid, &[&kp]).expect("add");
    alice.merge_pending_commit_for(gid).expect("confirm");
    let mut w = w.expect("welcome");
    let rt = alice.export_ratchet_tree_for(gid).expect("tree");
    *w.last_mut().expect("bytes") ^= 0x01;

    bob.save_state().expect("settle the snapshot");
    assert_eq!(bob.key_package_census_at(now()).unwrap().one_time, 1);
    let refused = bob.process_welcome(&w, Some(&rt));
    assert!(
        refused.is_err(),
        "a corrupted welcome joins nothing: {refused:?}"
    );
    assert!(
        !bob.key_package_has_private(&kp).unwrap(),
        "openmls consumed the bundle before refusing"
    );

    let snapshot = bob.save_state().expect("save after the refused welcome");
    let reloaded =
        MlsManager::load_or_create("bob-corrupt", "dev1", Some(snapshot)).expect("reload");
    assert!(
        !reloaded.key_package_has_private(&kp).unwrap(),
        "the consumed bundle came back from the persisted state"
    );
}
