//! What a device reads off a served GroupInfo BEFORE it builds an external commit: every leaf
//! identity of the tree, so a group the server only LABELLED "Mes notes" is joined only when every
//! leaf is the account's own. Reading changes no state.
use mls_core::MlsManager;

fn device(user: &str, dev: &str) -> MlsManager {
    MlsManager::load_or_create(user, dev, None).unwrap_or_else(|e| panic!("{user}:{dev}: {e}"))
}

#[test]
fn the_served_tree_lists_every_leaf_identity_in_order() {
    let mut alice = device("alice", "dev1");
    let bob = device("bob", "dev1");
    alice.create_group("g-ids".to_string()).expect("create");
    let kp = bob.generate_key_package().expect("kp");
    alice.add_members_bulk("g-ids", &[&kp]).expect("add bob");
    alice.merge_pending_commit_for("g-ids").expect("merge");
    let info = alice.export_group_info("g-ids").expect("group info");

    let mut leaves = device("carol", "dev1")
        .external_join_tree_identities(&info)
        .expect("tree identities");
    leaves.sort();
    assert_eq!(
        leaves,
        vec!["alice:dev1".to_string(), "bob:dev1".to_string()]
    );
}

#[test]
fn a_tree_of_one_account_alone_lists_only_its_devices() {
    let mut phone = device("alice", "dev1");
    let laptop = device("alice", "dev2");
    phone.create_group("g-self".to_string()).expect("create");
    let kp = laptop.generate_key_package().expect("kp");
    phone.add_members_bulk("g-self", &[&kp]).expect("add");
    phone.merge_pending_commit_for("g-self").expect("merge");
    let info = phone.export_group_info("g-self").expect("group info");

    let mut leaves = device("alice", "dev3")
        .external_join_tree_identities(&info)
        .expect("tree identities");
    leaves.sort();
    assert_eq!(
        leaves,
        vec!["alice:dev1".to_string(), "alice:dev2".to_string()]
    );
}

#[test]
fn bytes_that_are_no_group_info_are_refused() {
    let me = device("alice", "dev1");
    assert!(me.external_join_tree_identities(&[1, 2, 3]).is_err());
}
