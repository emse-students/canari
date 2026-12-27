/// The ratchet tree a foreground Add hands the delivery service WITH its commit.
///
/// A Welcome is stored in the same transaction as the commit that admits its target, so the tree
/// that travels beside it must be known BEFORE the commit is merged - the merge is what happens
/// only after the server accepted. The stage already returns the external-join base (a GroupInfo)
/// for the epoch the commit creates, and OpenMLS puts the ratchet-tree extension in it. The client
/// reads the tree out of that base (`groupInfoRatchetTree.ts`), so what this file pins is the claim
/// that read rests on: **the tree in a staged commit's base is, byte for byte, the tree
/// `export_ratchet_tree_for` returns once that commit is merged** - for an Add and for the one-commit
/// replace of a device, in a group of one leaf and of several.
///
/// Set `PRINT_BASE_TREE_FIXTURE=1` and `--nocapture` to print the vector the TypeScript parser test
/// (`groupInfoRatchetTree.test.ts`) is pinned against.
use mls_core::MlsManager;
use openmls::prelude::tls_codec::{Deserialize as _, Serialize as _};
use openmls::prelude::*;

fn make_device(user_id: &str, device_id: &str) -> MlsManager {
    MlsManager::load_or_create(user_id, device_id, None)
        .unwrap_or_else(|e| panic!("could not create device '{user_id}:{device_id}': {e}"))
}

/// The ratchet-tree extension of a served base, as the TLS bytes a Welcome's tree is sent as.
fn tree_in_base(base: &[u8]) -> Vec<u8> {
    let info = match MlsMessageIn::tls_deserialize(&mut &base[..])
        .expect("the base is an MLS message")
        .extract()
    {
        MlsMessageBodyIn::GroupInfo(gi) => gi,
        _ => panic!("the base is not a GroupInfo"),
    };
    info.extensions()
        .ratchet_tree()
        .expect("the base carries the ratchet-tree extension")
        .ratchet_tree()
        .tls_serialize_detached()
        .expect("serialise the tree")
}

fn print_fixture(label: &str, base: &[u8], tree: &[u8]) {
    if std::env::var("PRINT_BASE_TREE_FIXTURE").is_ok() {
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        eprintln!("FIXTURE {label} base={} tree={}", hex(base), hex(tree));
    }
}

#[test]
fn an_add_base_holds_the_tree_the_merge_exports() {
    let mut alice = make_device("alice", "dev1");
    let mut bob = make_device("bob", "dev1");
    let mut carol = make_device("carol", "dev1");
    let gid = "g-base-tree-add";
    alice.create_group(gid.to_string()).expect("create_group");

    // A group of ONE leaf, then of two: the tree is read from a different shape each time.
    for (joiner, identity, label) in [
        (&mut bob, "bob:dev1", "add-1"),
        (&mut carol, "carol:dev1", "add-2"),
    ] {
        let kp = joiner.generate_key_package().expect("kp");
        let ((_commit, welcome, added, _skipped), base) = alice
            .add_members_bulk_with_base(gid, &[&kp], &[identity])
            .expect("stage the add");
        assert_eq!(added, vec![0]);
        let staged_tree = tree_in_base(&base);
        alice.merge_pending_commit_for(gid).expect("merge");
        let merged_tree = alice.export_ratchet_tree_for(gid).expect("tree");
        assert_eq!(
            staged_tree, merged_tree,
            "{label}: the tree in the staged base differs from the merged export"
        );
        print_fixture(label, &base, &staged_tree);
        joiner
            .process_welcome(welcome.as_deref().unwrap(), Some(&staged_tree))
            .expect("the staged-base tree opens the Welcome");
    }
}

#[test]
fn a_replace_base_holds_the_tree_the_merge_exports() {
    let mut alice = make_device("alice", "dev1");
    let mut bob = make_device("bob", "dev1");
    let gid = "g-base-tree-replace";
    alice.create_group(gid.to_string()).expect("create_group");
    let kp = bob.generate_key_package().expect("kp");
    let ((_c, welcome, _a, _s), _base) = alice
        .add_members_bulk_with_base(gid, &[&kp], &["bob:dev1"])
        .expect("stage the add");
    alice.merge_pending_commit_for(gid).expect("merge");
    let rt = alice.export_ratchet_tree_for(gid).expect("tree");
    bob.process_welcome(welcome.as_deref().unwrap(), Some(&rt))
        .expect("bob joins");

    // bob asks again with a fresh KeyPackage under the key his leaf carries: one commit replaces it.
    let kp_again = bob.generate_key_package().expect("kp again");
    let (_commit, replace_welcome, base) = alice
        .replace_device_with_base(gid, "bob:dev1", &kp_again)
        .expect("stage the replace");
    let staged_tree = tree_in_base(&base);
    alice.merge_pending_commit_for(gid).expect("merge replace");
    let merged_tree = alice.export_ratchet_tree_for(gid).expect("tree");
    assert_eq!(
        staged_tree, merged_tree,
        "replace: the tree in the staged base differs from the merged export"
    );
    print_fixture("replace", &base, &staged_tree);
    assert!(!replace_welcome.is_empty(), "the replace stages a Welcome");
}
