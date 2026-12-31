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
