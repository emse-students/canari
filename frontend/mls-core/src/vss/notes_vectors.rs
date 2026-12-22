//! The vectors of the notes logs, shared with the server's copy of the rules
//! (`apps/social-service/src/vss/vss-vectors.spec.ts`). A file of their own, since the first one is
//! never rewritten; the scenario below WROTE it and is never run by the suite, since its keys are
//! random: `cargo test --lib vss::notes_vectors::write -- --ignored`.

use std::fmt::Write as _;

use super::chain::ChainAction;
use super::codec::{Bytes32, sha256};
use super::dossier::{Dossier, DossierAction};
use super::keys::VssKeys;
use super::notes::Notes;
use super::tests::{Case, World, keys, names};
use super::vectors::{chain_lines, hex, outcome, unhex};
use super::{Verdict, VoidReason};

const FILE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-notes-vectors.txt"
);

/// One dossier: its id, its main log, its notes.
type Logged = (Vec<u8>, Vec<Vec<u8>>, Vec<Vec<u8>>);

/// The lines a replay of `chain_entries` and `dossiers` gives: every notes entry is judged against the
/// chain and the dossier's whole main log, then the readers of the notes' last key.
fn describe(chain_entries: &[Vec<u8>], dossiers: &[Logged]) -> String {
    let (mut out, chain) = chain_lines(chain_entries);
    for (id, main_entries, notes_entries) in dossiers {
        writeln!(out, "dossier {}", hex(id)).unwrap();
        let id: Bytes32 = id.as_slice().try_into().unwrap();
        let mut main = Dossier::empty(&chain, id);
        for entry in main_entries {
            writeln!(
                out,
                "entry {} {}",
                outcome(main.push(&chain, entry)),
                hex(entry)
            )
            .unwrap();
        }
        let mut notes = Notes::empty(&chain, &main);
        for entry in notes_entries {
            let verdict = outcome(notes.push(&chain, &main, entry));
            writeln!(out, "notes {verdict} {}", hex(entry)).unwrap();
        }
        let readers: Vec<String> = notes.readers().iter().map(|id| hex(id)).collect();
        writeln!(out, "readers [{}]", readers.join(",")).unwrap();
    }
    out
}

#[test]
fn the_notes_vectors_still_get_their_verdicts() {
    let text = std::fs::read_to_string(FILE).unwrap().replace("\r\n", "\n");
    let (mut chain, mut dossiers) = (Vec::new(), Vec::<Logged>::new());
    for line in text.lines() {
        let words: Vec<&str> = line.split(' ').collect();
        match words[0] {
            "chain" => chain.push(unhex(words[2])),
            "dossier" => dossiers.push((unhex(words[1]), vec![], vec![])),
            "entry" => dossiers.last_mut().unwrap().1.push(unhex(words[2])),
            "notes" => dossiers.last_mut().unwrap().2.push(unhex(words[2])),
            _ => {}
        }
    }
    assert_eq!(describe(&chain, &dossiers), text);
    assert_eq!(dossiers.len(), 2);
}

/// Signs a note no honest app would send: under `generation`, sealed with `key_of`'s key of it.
fn forged(
    notes: &Notes,
    w: &World,
    main: &Dossier,
    author: &VssKeys,
    key_of: &VssKeys,
    generation: u32,
) -> Vec<u8> {
    let log = notes.log_seeing(main);
    let key = log.open_key(generation, key_of).unwrap();
    log.sign_entry(
        &w.chain,
        author,
        generation,
        &DossierAction::Message,
        Some((&key, b"forged")),
    )
    .unwrap()
}

/// A notes log being written, and every entry sent to it, standing or not.
struct Sent {
    notes: Notes,
    entries: Vec<Vec<u8>>,
}

impl Sent {
    fn send(&mut self, w: &World, c: &Case, entry: Vec<u8>, expect: Verdict) {
        assert_eq!(self.notes.push(&w.chain, &c.dossier, &entry), Ok(expect));
        self.entries.push(entry);
    }
}

#[test]
#[ignore = "rewrites the shared notes vectors"]
fn write() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let bob = w.add(&root, "bob");
    let mut c = Case::open(&w, &[]);
    let mut s = Sent {
        notes: Notes::empty(&w.chain, &c.dossier),
        entries: Vec::new(),
    };
    let ok = Verdict::Applied;
    let void = Verdict::Void;

    let note = s.notes.write_note(&w.chain, &c.dossier, &root, b"opened");
    s.send(&w, &c, note.unwrap(), ok);
    let by_depositor = forged(&s.notes, &w, &c.dossier, &c.me.keys, &root, 0);
    s.send(&w, &c, by_depositor, void(VoidReason::Author));
    let note = s.notes.write_note(&w.chain, &c.dossier, &ana, b"by ana");
    s.send(&w, &c, note.unwrap(), ok);

    let before = c.dossier.clone();
    c.exclude(&w, "ana");
    // Sealed while ana, now excluded, still holds the key.
    let stale = forged(&s.notes, &w, &c.dossier, &root, &root, 0);
    s.send(&w, &c, stale, void(VoidReason::Readers));
    let rekey = s.notes.write_rekey(&w.chain, &c.dossier, &bob);
    s.send(&w, &c, rekey.unwrap(), ok);
    let by_ana = forged(&s.notes, &w, &c.dossier, &ana, &ana, 0);
    s.send(&w, &c, by_ana, void(VoidReason::Author));
    let note = s.notes.write_note(&w.chain, &c.dossier, &root, b"after");
    s.send(&w, &c, note.unwrap(), ok);
    // Quoting the main log before the exclusion, after a note quoted it after.
    let behind = forged(&s.notes, &w, &before, &root, &root, 1);
    s.send(&w, &c, behind, void(VoidReason::Head));

    let cleo = w.add(&root, "cleo");
    let admit = s.notes.write_admit(&w.chain, &c.dossier, &root, &cleo.id());
    s.send(&w, &c, admit.unwrap(), ok);
    let first = (c.dossier.id().to_vec(), c.entries.clone(), s.entries);

    // A dossier kept from ana: neither she nor a stranger opens its notes.
    let kept = Case::open(&w, &["ana"]);
    let mut unopened = Notes::empty(&w.chain, &kept.dossier);
    let mut opens = Vec::new();
    for author in [&ana, &keys()] {
        let log = unopened.log_seeing(&kept.dossier);
        let (secret, key) = log.new_key(&w.chain, None, &names(&["ana"])).unwrap();
        let action = DossierAction::OpenNotes { key };
        let entry = log.sign_entry(&w.chain, author, 0, &action, Some((&secret, b"x")));
        let entry = entry.unwrap();
        let verdict = unopened.push(&w.chain, &kept.dossier, &entry);
        assert_eq!(verdict, Ok(Verdict::Void(VoidReason::Author)));
        opens.push(entry);
    }
    // A main entry is no note.
    opens.push(kept.entries[0].clone());
    let second = (kept.dossier.id().to_vec(), kept.entries.clone(), opens);

    let text = describe(&w.entries, &[first, second]);
    assert!(text.contains("notes void:Author"));
    assert!(text.contains("notes error:update-required"));
    std::fs::write(FILE, text).unwrap();
}

/// What each app sends for the server's notes test (`apps/social-service/src/vss/vss-notes.integration.spec.ts`):
/// `chain` lines name the account, `open` the report, `depositor` the code and its entry, `note` the
/// referent and an entry that stands, `stale` one written before the last exclusion and sent after.
const STORY: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-notes-story.txt"
);

#[test]
#[ignore = "rewrites the story the server's notes test receives"]
fn write_story() {
    let root = keys();
    let mut w = World::new(&root);
    let mut lines = vec![format!("chain root {}", hex(&w.entries[0]))];
    let ana = w.add(&root, "ana");
    lines.push(format!("chain root {}", hex(w.entries.last().unwrap())));
    let bob = w.add(&root, "bob");
    lines.push(format!("chain root {}", hex(w.entries.last().unwrap())));
    // A deposit is judged against a form the scheme published: the story publishes one.
    let document = "{\"questions\":[]}";
    let form = sha256(document.as_bytes());
    lines.push(format!("document {document}"));
    w.act(&ana, ChainAction::PublishForm { hash: form });
    lines.push(format!("chain ana {}", hex(w.entries.last().unwrap())));
    let mut c = Case::open_under(&w, form, &[]);
    lines.push(format!(
        "open {} {}",
        hex(c.dossier.id()),
        hex(&c.entries[0])
    ));

    let mut notes = Notes::empty(&w.chain, &c.dossier);
    let note = |notes: &mut Notes, c: &Case, who: (&str, &VssKeys), entry: Vec<u8>| {
        assert_eq!(
            notes.push(&w.chain, &c.dossier, &entry),
            Ok(Verdict::Applied)
        );
        format!("note {} {}", who.0, hex(&entry))
    };
    let entry = notes
        .write_note(&w.chain, &c.dossier, &ana, b"opened by ana")
        .unwrap();
    lines.push(note(&mut notes, &c, ("ana", &ana), entry));
    let stale = notes
        .write_note(&w.chain, &c.dossier, &root, b"before the exclusion")
        .unwrap();

    c.exclude(&w, "ana");
    let code = [hex(&c.me.locator), hex(c.me.access_token.as_slice())];
    let excluded = hex(c.entries.last().unwrap());
    lines.push(format!("depositor {} {} {excluded}", code[0], code[1]));
    lines.push(format!("stale root {}", hex(&stale)));
    let entry = notes.write_rekey(&w.chain, &c.dossier, &bob).unwrap();
    lines.push(note(&mut notes, &c, ("bob", &bob), entry));
    let entry = notes
        .write_note(&w.chain, &c.dossier, &root, b"after")
        .unwrap();
    lines.push(note(&mut notes, &c, ("root", &root), entry));
    std::fs::write(STORY, lines.join("\n") + "\n").unwrap();
}
