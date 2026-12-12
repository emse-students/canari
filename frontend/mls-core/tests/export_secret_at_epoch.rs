/// `export_secret_at_epoch` answers the secret AND the epoch it ran at from one group state: the
/// call key id is derived from that epoch, so it must be the epoch of THESE bytes.
use mls_core::MlsManager;

fn make_device(user_id: &str) -> MlsManager {
    MlsManager::load_or_create(user_id, "dev1", None)
        .unwrap_or_else(|e| panic!("could not create device '{user_id}': {e}"))
}

#[test]
fn the_epoch_returned_is_the_one_the_secret_was_exported_at() {
    let mut alice = make_device("alice");
    let mut bob = make_device("bob");
    let carol = make_device("carol");
    let gid = "g-export-epoch";
    alice.create_group(gid.to_string()).expect("create_group");

    let kp_bob = bob.generate_key_package().expect("kp bob");
    let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp_bob]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge add bob");
    let tree = alice.export_ratchet_tree_for(gid).expect("tree");
    bob.process_welcome(welcome.as_deref().unwrap(), Some(&tree))
        .expect("bob joins");

    let ctx = b"call|alice";
    let (at_e, epoch_e) = alice
        .export_secret_at_epoch(gid, "mls-webrtc-media-group-v1", ctx, 32)
        .expect("export at E");
    assert_eq!(epoch_e, alice.get_epoch(gid).expect("epoch"));
    // The plain export is the same bytes.
    assert_eq!(
        at_e,
        alice
            .export_secret(gid, "mls-webrtc-media-group-v1", ctx, 32)
            .expect("plain export")
    );
    // Bob, at the same epoch, derives the same bytes and reports the same epoch.
    let (bob_e, bob_epoch) = bob
        .export_secret_at_epoch(gid, "mls-webrtc-media-group-v1", ctx, 32)
        .expect("bob export");
    assert_eq!((bob_e, bob_epoch), (at_e.clone(), epoch_e));

    // A commit moves the epoch: the same label and context now give DIFFERENT bytes at epoch E+1,
    // and the epoch reported moved with them.
    let kp_carol = carol.generate_key_package().expect("kp carol");
    alice
        .add_members_bulk(gid, &[&kp_carol])
        .expect("add carol");
    alice
        .merge_pending_commit_for(gid)
        .expect("merge add carol");
    let (at_e1, epoch_e1) = alice
        .export_secret_at_epoch(gid, "mls-webrtc-media-group-v1", ctx, 32)
        .expect("export at E+1");
    assert_eq!(epoch_e1, epoch_e + 1);
    assert_ne!(at_e1, at_e);
}

/// THE REMOVAL PROPERTY the call key rollover relies on: a member removed by a commit, after it
/// processed ITS OWN removal, cannot export the secret of the epoch the commit created - an error,
/// never the key of epoch E (which would make the remover's rollover a no-op for the evicted device)
/// and never the E+1 bytes. Forward secrecy for the one who was cut out.
#[test]
fn a_removed_member_cannot_export_the_next_epoch_secret() {
    let mut alice = make_device("alice");
    let mut bob = make_device("bob");
    let gid = "g-export-removed";
    alice.create_group(gid.to_string()).expect("create_group");

    let kp_bob = bob.generate_key_package().expect("kp bob");
    let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp_bob]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge add bob");
    let tree = alice.export_ratchet_tree_for(gid).expect("tree");
    bob.process_welcome(welcome.as_deref().unwrap(), Some(&tree))
        .expect("bob joins");

    let ctx = b"call|alice";
    let (bob_at_e, epoch_e) = bob
        .export_secret_at_epoch(gid, "mls-webrtc-media-group-v1", ctx, 32)
        .expect("bob exports at E while a member");

    // alice removes bob; both sides process the commit.
    let (commit, _base) = alice
        .remove_members_for_devices(gid, &["bob:dev1"])
        .expect("remove bob");
    alice.merge_pending_commit_for(gid).expect("merge remove");
    bob.process_incoming_message(gid, &commit)
        .expect("bob applies the commit that removes him");

    // The remaining member's secret at E+1 differs from the one bob held at E, and moved the epoch.
    let (alice_e1, epoch_e1) = alice
        .export_secret_at_epoch(gid, "mls-webrtc-media-group-v1", ctx, 32)
        .expect("alice exports at E+1");
    assert_eq!(epoch_e1, epoch_e + 1);
    assert_ne!(alice_e1, bob_at_e);

    // The removed member: an error, never a secret (neither the E key nor the E+1 one).
    let attempt = bob.export_secret_at_epoch(gid, "mls-webrtc-media-group-v1", ctx, 32);
    match attempt {
        Err(_) => {}
        Ok((secret, epoch)) => panic!(
            "a removed member exported a secret (epoch {epoch}, equal to E key: {}, equal to E+1 key: {})",
            secret == bob_at_e,
            secret == alice_e1
        ),
    }
}
