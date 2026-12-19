//! The referents' notes: owed to the referents the main log is owed to, never the depositor, and
//! rekeyed as soon as somebody is no longer owed (`docs/wiki/protocols/vss-notes.md`).

use super::VssError;
use super::dossier::Dossier;
use super::keys::VssKeys;
use super::notes::Notes;
use super::tests::{Case, World, keys, remove};
use super::{Verdict, VoidReason};

/// A notes log and the bytes it was replayed from.
struct Desk {
    notes: Notes,
    entries: Vec<Vec<u8>>,
}

impl Desk {
    fn new(w: &World, c: &Case) -> Self {
        Self {
            notes: Notes::empty(&w.chain, &c.dossier),
            entries: Vec::new(),
        }
    }

    fn push(&mut self, w: &World, c: &Case, entry: Vec<u8>) -> Verdict {
        let verdict = self.notes.push(&w.chain, &c.dossier, &entry).unwrap();
        self.entries.push(entry);
        verdict
    }

    fn note(&mut self, w: &World, c: &Case, author: &VssKeys, text: &[u8]) {
        let entry = self.notes.write_note(&w.chain, &c.dossier, author, text);
        assert_eq!(self.push(w, c, entry.unwrap()), Verdict::Applied);
    }

    fn reads(&self, reader: &VssKeys) -> Vec<Option<Vec<u8>>> {
        self.notes
            .texts()
            .iter()
            .map(|t| self.notes.read_text(t, reader).ok().map(|b| b.to_vec()))
            .collect()
    }
}

fn some(text: &[u8]) -> Option<Vec<u8>> {
    Some(text.to_vec())
}

#[test]
fn notes_are_read_by_the_referents_and_never_by_the_depositor() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let c = Case::open(&w, &[]);
    let mut d = Desk::new(&w, &c);
    assert!(!d.notes.is_open());
    d.note(&w, &c, &ana, b"first");
    d.note(&w, &c, &root, b"second");
    assert_eq!(d.reads(&root), [some(b"first"), some(b"second")]);
    assert_eq!(d.reads(&ana), [some(b"first"), some(b"second")]);
    assert_eq!(d.reads(&c.me.keys), [None, None]);
    assert!(!d.notes.readers().contains(&c.me.keys.id()));
    // The depositor's key writes nothing here, opened or not.
    assert_eq!(
        d.notes.write_note(&w.chain, &c.dossier, &c.me.keys, b"x"),
        Err(VssError::Refused)
    );
    let fresh = Notes::empty(&w.chain, &c.dossier);
    assert_eq!(
        fresh.write_note(&w.chain, &c.dossier, &c.me.keys, b"x"),
        Err(VssError::WouldBeVoid(VoidReason::Author))
    );
    // Another phone replays the same log to the same state.
    let again = Notes::replay(&w.chain, &c.dossier, &d.entries).unwrap();
    assert_eq!(again.readers(), d.notes.readers());
}

#[test]
fn an_exclusion_or_a_removal_rekeys_the_notes_before_anything_more_is_written() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let bob = w.add(&root, "bob");
    let mut c = Case::open(&w, &[]);
    let mut d = Desk::new(&w, &c);
    d.note(&w, &c, &root, b"about ana");

    c.exclude(&w, "ana");
    assert!(d.notes.needs_rekey(&w.chain, &c.dossier));
    assert_eq!(
        d.notes.write_note(&w.chain, &c.dossier, &root, b"x"),
        Err(VssError::RekeyFirst)
    );
    let rekey = d.notes.write_rekey(&w.chain, &c.dossier, &bob).unwrap();
    assert_eq!(d.push(&w, &c, rekey), Verdict::Applied);
    d.note(&w, &c, &bob, b"after");
    assert_eq!(d.reads(&ana)[1], None);
    assert_eq!(d.reads(&root)[1], some(b"after"));

    w.strong(&root, remove(&["bob"]));
    assert!(d.notes.needs_rekey(&w.chain, &c.dossier));
    let rekey = d.notes.write_rekey(&w.chain, &c.dossier, &root).unwrap();
    assert_eq!(d.push(&w, &c, rekey), Verdict::Applied);
    d.note(&w, &c, &root, b"alone");
    assert_eq!(d.reads(&bob)[2], None);
}

#[test]
fn somebody_kept_from_the_dossier_cannot_open_its_notes() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let c = Case::open(&w, &["ana"]);
    let d = Desk::new(&w, &c);
    assert_eq!(
        d.notes.write_note(&w.chain, &c.dossier, &ana, b"x"),
        Err(VssError::WouldBeVoid(VoidReason::Author))
    );
}

#[test]
fn a_note_never_goes_back_on_the_main_log_nor_runs_ahead_of_it() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let mut c = Case::open(&w, &[]);
    let before: Dossier = c.dossier.clone();
    c.say(&w, &ana, b"talk");
    let mut d = Desk::new(&w, &c);
    d.note(&w, &c, &root, b"one");

    // Written by a phone that had not read the last message: it quotes an older main head.
    assert_eq!(
        d.notes.write_note(&w.chain, &before, &ana, b"stale"),
        Err(VssError::WouldBeVoid(VoidReason::Head))
    );
    // Quoting a main log longer than the judge holds: it must read the main log first.
    c.say(&w, &root, b"more");
    let ahead = d
        .notes
        .write_note(&w.chain, &c.dossier, &ana, b"ahead")
        .unwrap();
    assert_eq!(
        d.notes.clone().push(&w.chain, &before, &ahead),
        Err(VssError::ChainBehind)
    );
}

#[test]
fn a_main_entry_is_no_note_and_a_note_no_main_entry() {
    let root = keys();
    let w = World::new(&root);
    let mut c = Case::open(&w, &[]);
    let mut d = Desk::new(&w, &c);
    d.note(&w, &c, &root, b"note");
    assert_eq!(
        d.notes.clone().push(&w.chain, &c.dossier, &c.entries[0]),
        Err(VssError::UpdateRequired)
    );
    assert_eq!(
        c.dossier.clone().push(&w.chain, &d.entries[0]),
        Err(VssError::UpdateRequired)
    );
    c.say(&w, &root, b"talk");
}

#[test]
fn a_newcomer_is_handed_the_past_notes() {
    let root = keys();
    let mut w = World::new(&root);
    let c = Case::open(&w, &[]);
    let mut d = Desk::new(&w, &c);
    d.note(&w, &c, &root, b"before cleo");
    let cleo = w.add(&root, "cleo");
    assert!(!d.notes.needs_rekey(&w.chain, &c.dossier));
    assert_eq!(
        d.notes.owed_admissions(&w.chain, &c.dossier, &root.id()),
        [cleo.id()]
    );
    let admit = d
        .notes
        .write_admit(&w.chain, &c.dossier, &root, &cleo.id())
        .unwrap();
    assert_eq!(d.push(&w, &c, admit), Verdict::Applied);
    assert_eq!(d.reads(&cleo), [some(b"before cleo")]);
    assert!(
        d.notes
            .owed_admissions(&w.chain, &c.dossier, &root.id())
            .is_empty()
    );
}

#[test]
fn notes_are_opened_once() {
    let root = keys();
    let w = World::new(&root);
    let c = Case::open(&w, &[]);
    let mut d = Desk::new(&w, &c);
    d.note(&w, &c, &root, b"opened");
    let log = d.notes.log_seeing(&c.dossier);
    let (secret, key) = log
        .new_key(&w.chain, None, &c.dossier.excluded().clone())
        .unwrap();
    let action = super::dossier::DossierAction::OpenNotes { key };
    let again = log.sign_entry(&w.chain, &root, 1, &action, Some((&secret, b"x")));
    assert_eq!(
        d.notes.clone().push(&w.chain, &c.dossier, &again.unwrap()),
        Ok(Verdict::Void(VoidReason::Subject))
    );
}
