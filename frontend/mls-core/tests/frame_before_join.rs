//! A past-epoch application frame sealed BEFORE this device joined is no loss (no past for a new
//! member), and the layer says so at INFO from the join epoch it kept in its state - never a guess.
//! A frame this device WAS entitled to stays a WARN loss. Levels are read from a per-thread logger.

use std::sync::{Mutex, OnceLock};
use std::thread::ThreadId;

use ciborium::{de::from_reader, ser::into_writer};
use log::{Level, LevelFilter, Log, Metadata, Record};
use mls_core::{MlsManager, PersistedState};

struct Capture(Mutex<Vec<(ThreadId, Level, String)>>);

impl Log for Capture {
    fn enabled(&self, _: &Metadata) -> bool {
        true
    }
    fn log(&self, record: &Record) {
        self.0.lock().unwrap().push((
            std::thread::current().id(),
            record.level(),
            format!("{}", record.args()),
        ));
    }
    fn flush(&self) {}
}

fn capture() -> &'static Capture {
    static CAPTURE: OnceLock<&'static Capture> = OnceLock::new();
    CAPTURE.get_or_init(|| {
        let c: &'static Capture = Box::leak(Box::new(Capture(Mutex::new(Vec::new()))));
        log::set_logger(c).expect("one logger");
        log::set_max_level(LevelFilter::Trace);
        c
    })
}

/// Lines THIS thread logged at exactly `level` that mention a past-epoch frame.
fn past_epoch_lines(level: Level) -> Vec<String> {
    let me = std::thread::current().id();
    capture()
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(t, l, m)| {
            *t == me && *l == level && m.starts_with("Past-epoch application frame")
        })
        .map(|(_, _, m)| m.clone())
        .collect()
}

fn device(user: &str) -> MlsManager {
    MlsManager::load_or_create(user, "dev1", None).expect("device")
}

#[test]
fn a_frame_sealed_before_the_join_is_info_and_a_frame_after_it_is_warn() {
    capture();
    let gid = "g-frame-before-join";
    let mut alice = device("alice");
    let mut bob = device("bob");
    alice.create_group(gid.into()).expect("create");
    // Sealed at epoch 0, before bob exists in the group.
    let before_bob = alice.send_message(gid, b"before bob").expect("encrypt");
    let kp = bob.generate_key_package().unwrap();
    let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge");
    let rt = alice.export_ratchet_tree_for(gid).unwrap();
    bob.process_welcome(welcome.as_deref().unwrap(), Some(&rt))
        .expect("join");
    // Sealed at bob's join epoch, then pushed out of the two-epoch past window by three commits.
    let after_join = alice.send_message(gid, b"after join").expect("encrypt");
    for newcomer in ["carol", "dave", "erin"] {
        let joiner = device(newcomer);
        let kp = joiner.generate_key_package().unwrap();
        let (commit, _, _, _) = alice.add_members_bulk(gid, &[&kp]).expect("add");
        alice.merge_pending_commit_for(gid).expect("merge");
        bob.process_incoming_message(gid, &commit).expect("apply");
    }

    assert!(bob.frame_predates_join(gid, 0));
    assert!(!bob.frame_predates_join(gid, 1));

    bob.process_incoming_message(gid, &before_bob)
        .expect_err("still reported to the caller as unreadable");
    assert_eq!(
        past_epoch_lines(Level::Info).len(),
        1,
        "one INFO, the reason"
    );
    assert!(
        past_epoch_lines(Level::Warn).is_empty(),
        "{:?}",
        past_epoch_lines(Level::Warn)
    );

    bob.process_incoming_message(gid, &after_join)
        .expect_err("unreadable");
    assert_eq!(
        past_epoch_lines(Level::Warn).len(),
        1,
        "an entitled frame stays a loss"
    );
}

#[test]
fn the_join_epoch_survives_a_save_and_a_heal_keeps_the_first() {
    let gid = "g-join-epoch-persist";
    let mut alice = device("alice");
    let mut bob = device("bob");
    alice.create_group(gid.into()).expect("create");
    let kp = bob.generate_key_package().unwrap();
    let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge");
    let rt = alice.export_ratchet_tree_for(gid).unwrap();
    bob.process_welcome(welcome.as_deref().unwrap(), Some(&rt))
        .expect("join");

    let bytes = bob.save_state().unwrap();
    let state: PersistedState = from_reader(bytes.as_slice()).unwrap();
    assert_eq!(state.joined_epochs.get(gid), Some(&1));
    let mut again = Vec::new();
    into_writer(&state, &mut again).unwrap();
    let reloaded = MlsManager::load_or_create("bob", "dev1", Some(again)).expect("reload");
    assert!(reloaded.frame_predates_join(gid, 0));
    assert!(!reloaded.frame_predates_join(gid, 1));

    // A state written before the field: no record, so never "provably before".
    let mut old = state;
    old.joined_epochs.clear();
    let mut legacy = Vec::new();
    into_writer(&old, &mut legacy).unwrap();
    let legacy = MlsManager::load_or_create("bob", "dev1", Some(legacy)).expect("reload");
    assert!(
        !legacy.frame_predates_join(gid, 0),
        "unknown is not provably before"
    );
}

fn persisted(m: &MlsManager) -> PersistedState {
    from_reader(m.save_state().unwrap().as_slice()).unwrap()
}

fn reload(user: &str, state: &PersistedState) -> MlsManager {
    let mut bytes = Vec::new();
    into_writer(state, &mut bytes).unwrap();
    MlsManager::load_or_create(user, "dev1", Some(bytes)).expect("reload")
}

/// A creator holds its group from epoch 0, so a heal of it can never be taken for a first join.
#[test]
fn a_creators_group_records_epoch_zero_and_never_demotes() {
    let gid = "g-creator-epoch";
    let mut alice = device("alice");
    alice.create_group(gid.into()).expect("create");
    assert_eq!(persisted(&alice).joined_epochs.get(gid), Some(&0));
    assert!(!alice.frame_predates_join(gid, 0));
}

/// A group held with no record (an older build, or held before the field) is UNKNOWN, and a heal
/// (forget then re-Welcome) must NOT write the heal's epoch as the first join: the frames lost
/// between the fork and the heal stay losses.
#[test]
fn healing_a_group_with_no_record_does_not_invent_a_first_join() {
    let gid = "g-heal-unrecorded";
    let mut alice = device("alice");
    let mut bob = device("bob");
    alice.create_group(gid.into()).expect("create");
    let kp = bob.generate_key_package().unwrap();
    let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge");
    let rt = alice.export_ratchet_tree_for(gid).unwrap();
    bob.process_welcome(welcome.as_deref().unwrap(), Some(&rt))
        .expect("join");

    // An older build rewrote the state and dropped the field.
    let mut state = persisted(&bob);
    state.joined_epochs.clear();
    let mut bob = reload("bob", &state);
    assert_eq!(persisted(&bob).joined_epochs.get(gid), Some(&u64::MAX));

    // Alice moves on; bob forks and heals by a fresh Welcome at a later epoch.
    let kp2 = bob.generate_key_package().unwrap();
    let carol = device("carol");
    let kpc = carol.generate_key_package().unwrap();
    alice.add_members_bulk(gid, &[&kpc]).expect("add carol");
    alice.merge_pending_commit_for(gid).expect("merge");
    alice
        .remove_members_for_devices(gid, &["bob:dev1"])
        .expect("remove bob");
    alice.merge_pending_commit_for(gid).expect("merge");
    let (_, welcome2, _, _) = alice.add_members_bulk(gid, &[&kp2]).expect("re-add bob");
    alice.merge_pending_commit_for(gid).expect("merge");
    let rt2 = alice.export_ratchet_tree_for(gid).unwrap();
    bob.forget_group(gid, 0);
    bob.process_welcome(welcome2.as_deref().unwrap(), Some(&rt2))
        .expect("healed");
    assert_eq!(persisted(&bob).joined_epochs.get(gid), Some(&u64::MAX));
    assert!(
        !bob.frame_predates_join(gid, 1),
        "a pre-heal frame is a loss, not a pre-join frame"
    );
}

/// An external join records its epoch only once the server took it: a refused join leaves nothing.
#[test]
fn an_external_join_records_at_the_merge_and_a_refusal_leaves_nothing() {
    let gid = "g-ext-join-epoch";
    let mut alice = device("alice");
    alice.create_group(gid.into()).expect("create");
    let info = alice.export_group_info(gid).expect("info");

    let mut refused = device("bob");
    refused.join_by_external_commit(&info).expect("stage");
    assert!(
        !persisted(&refused).joined_epochs.contains_key(gid),
        "nothing before the merge"
    );
    refused.clear_pending_commit_for(gid).expect("refused");
    assert!(
        !persisted(&refused).joined_epochs.contains_key(gid),
        "a refusal leaves no record"
    );

    let mut taken = device("carol");
    taken.join_by_external_commit(&info).expect("stage");
    taken.merge_pending_commit_for(gid).expect("merge");
    let epoch = taken.get_epoch(gid).unwrap();
    assert_eq!(persisted(&taken).joined_epochs.get(gid), Some(&epoch));
    assert!(taken.frame_predates_join(gid, epoch - 1));
}

/// `forget_group` with no minimum epoch still leaves a key, so an older build that rewrites the state
/// and drops `joined_epochs` cannot lose the UNKNOWN mark: the load loop over the forgotten groups
/// writes it back, and the later heal never invents a first join.
#[test]
fn a_forgotten_group_keeps_its_unknown_mark_across_an_older_build_rewrite() {
    let gid = "g-forgotten-unknown";
    let mut alice = device("alice");
    let mut bob = device("bob");
    alice.create_group(gid.into()).expect("create");
    let kp = bob.generate_key_package().unwrap();
    let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge");
    let rt = alice.export_ratchet_tree_for(gid).unwrap();
    bob.process_welcome(welcome.as_deref().unwrap(), Some(&rt))
        .expect("join");

    bob.forget_group(gid, 0);
    let mut state = persisted(&bob);
    assert!(
        state.forgotten_group_min_epochs.contains_key(gid),
        "a key even at 0"
    );
    state.joined_epochs.clear(); // the older build's rewrite
    let bob = reload("bob", &state);
    assert_eq!(persisted(&bob).joined_epochs.get(gid), Some(&u64::MAX));
}

/// An orphan group recovered from storage by `create_group` was held in an earlier session: its first
/// join is UNKNOWN, never recorded as a creation.
#[test]
fn an_orphan_recovered_from_storage_is_marked_unknown() {
    let gid = "g-orphan-unknown";
    let mut alice = device("alice");
    alice.create_group(gid.into()).expect("create");
    let mut state = persisted(&alice);
    state.group_ids.clear(); // storage keeps the group, the manager does not load it
    state.joined_epochs.clear();
    let mut alice = reload("alice", &state);
    assert!(alice.get_known_groups().is_empty());
    let err = alice
        .create_group(gid.into())
        .expect_err("GroupAlreadyExists");
    assert!(format!("{err:?}").contains("GroupAlreadyExists"), "{err:?}");
    assert_eq!(persisted(&alice).joined_epochs.get(gid), Some(&u64::MAX));
}
