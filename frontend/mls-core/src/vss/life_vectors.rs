//! The vectors of the life cycle, shared with the server's copy of the rules
//! (`apps/social-service/src/vss/vss-vectors.spec.ts`). A file of their own, since the first one is
//! never rewritten; the scenario below WROTE it and is never run by the suite, since its keys are
//! random: `cargo test --lib vss::life_vectors::write -- --ignored`.

use std::fmt::Write as _;

use super::codec::Bytes32;
use super::dossier::{CaseState, Dossier, DossierAction};
use super::keys::VssKeys;
use super::tests::{Case, World, keys};
use super::vectors::{chain_lines, hex, outcome, unhex};

const FILE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-life-vectors.txt"
);

/// `state:by:years:erase:consent`, the words both sides compare after every entry.
fn summary(dossier: &Dossier) -> String {
    let (name, by, years) = match dossier.case_state() {
        CaseState::Received => ("received", "-".to_string(), 0),
        CaseState::Taken(by) => ("taken", by.clone(), 0),
        CaseState::Closed { by, years } => ("closed", by.clone(), *years),
        CaseState::Withdrawn => ("withdrawn", "-".to_string(), 0),
    };
    format!(
        "{name}:{by}:{years}:{}:{}",
        u8::from(dossier.erase_pending()),
        u8::from(dossier.consent_open())
    )
}

/// The lines a replay of `chain_entries` and the dossier's log gives: each entry with its verdict, then the
/// state it leaves.
fn describe(chain_entries: &[Vec<u8>], id: &[u8], entries: &[Vec<u8>]) -> String {
    let (mut out, chain) = chain_lines(chain_entries);
    writeln!(out, "dossier {}", hex(id)).unwrap();
    let id: Bytes32 = id.try_into().unwrap();
    let mut dossier = Dossier::empty(&chain, id);
    for entry in entries {
        let verdict = outcome(dossier.push(&chain, entry));
        writeln!(out, "entry {verdict} {}", hex(entry)).unwrap();
        writeln!(out, "case {}", summary(&dossier)).unwrap();
    }
    out
}

#[test]
fn the_life_vectors_still_get_their_verdicts() {
    let text = std::fs::read_to_string(FILE).unwrap().replace("\r\n", "\n");
    let (mut chain, mut id, mut entries) = (Vec::new(), Vec::new(), Vec::new());
    for line in text.lines() {
        let words: Vec<&str> = line.split(' ').collect();
        match words[0] {
            "chain" => chain.push(unhex(words[2])),
            "dossier" => id = unhex(words[1]),
            "entry" => entries.push(unhex(words[2])),
            _ => {}
        }
    }
    assert_eq!(describe(&chain, &id, &entries), text);
    assert!(entries.len() > 20);
}

/// Sends an entry no honest app would, and keeps it in the log.
fn send(w: &World, c: &mut Case, author: &VssKeys, action: &DossierAction, text: Option<&[u8]>) {
    let key = c.dossier.open_key(0, author).ok();
    let sealed = text.map(|t| (key.as_ref().expect("a reader"), t));
    let entry = c
        .dossier
        .sign_entry(&w.chain, author, 0, action, sealed)
        .unwrap();
    c.push(w, entry);
}

#[test]
#[ignore = "rewrites the shared life cycle vectors"]
fn write() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let mut c = Case::open(&w, &[]);
    let me = c.me.clone();
    let depositor = &me.keys;
    let (take, reopen) = (DossierAction::TakeCharge, DossierAction::Reopen);
    let close = |years| DossierAction::Close { years };
    let extend = |years| DossierAction::ExtendRetention { years };
    let consent = |granted| DossierAction::Consent { granted };

    send(&w, &mut c, &ana, &take, None);
    send(&w, &mut c, depositor, &take, None);
    send(&w, &mut c, &ana, &take, None);
    send(&w, &mut c, &root, &take, None);
    send(&w, &mut c, &ana, &close(5), None);
    // In a closed dossier, what only the other side may write: void by authority, on both sides.
    send(&w, &mut c, depositor, &close(6), None);
    send(&w, &mut c, depositor, &reopen, None);
    send(&w, &mut c, depositor, &extend(7), None);
    send(&w, &mut c, &ana, &DossierAction::EraseRequest, None);
    send(
        &w,
        &mut c,
        depositor,
        &DossierAction::ExportRecord,
        Some(b"his"),
    );
    send(&w, &mut c, &ana, &close(0), None);
    send(&w, &mut c, &ana, &close(31), None);
    send(&w, &mut c, &ana, &close(5), None);
    send(&w, &mut c, depositor, &DossierAction::Withdraw, None);
    send(&w, &mut c, &ana, &extend(4), None);
    send(&w, &mut c, depositor, &extend(9), None);
    send(&w, &mut c, &ana, &extend(10), None);
    send(&w, &mut c, &root, &reopen, None);
    send(&w, &mut c, &root, &reopen, None);
    send(&w, &mut c, depositor, &DossierAction::Withdraw, None);
    send(&w, &mut c, &ana, &take, None);
    send(&w, &mut c, &ana, &DossierAction::Withdraw, None);
    send(&w, &mut c, depositor, &DossierAction::EraseRequest, None);
    send(&w, &mut c, depositor, &DossierAction::EraseRequest, None);
    send(&w, &mut c, &ana, &DossierAction::EraseCancel, None);
    send(&w, &mut c, depositor, &DossierAction::EraseCancel, None);
    send(&w, &mut c, depositor, &DossierAction::EraseCancel, None);
    send(
        &w,
        &mut c,
        &ana,
        &DossierAction::ExportRecord,
        Some(b"none"),
    );
    send(&w, &mut c, depositor, &consent(false), Some(b"none"));
    send(&w, &mut c, &ana, &consent(true), Some(b"not hers"));
    send(&w, &mut c, depositor, &consent(true), Some(b"the report"));
    send(&w, &mut c, depositor, &consent(true), Some(b"again"));
    send(
        &w,
        &mut c,
        depositor,
        &DossierAction::ExportRecord,
        Some(b"his"),
    );
    send(
        &w,
        &mut c,
        &ana,
        &DossierAction::ExportRecord,
        Some(b"the report"),
    );
    send(
        &w,
        &mut c,
        &ana,
        &DossierAction::ExportRecord,
        Some(b"twice"),
    );
    send(&w, &mut c, &ana, &take, Some(b"a text where there is none"));
    send(&w, &mut c, depositor, &consent(true), None);

    let text = describe(&w.entries, c.dossier.id(), &c.entries);
    for expected in [
        "taken:ana:0",
        "closed:ana:5",
        "closed:ana:10",
        "withdrawn:-:0:0:0",
        "withdrawn:-:0:1:0",
        "withdrawn:-:0:0:1",
        "void:Authority",
        "void:Subject",
        "void:Payload",
    ] {
        assert!(text.contains(expected), "{expected}");
    }
    std::fs::write(FILE, text).unwrap();
}

/// What the server's life cycle test receives (`apps/social-service/src/vss/vss-life.integration.spec.ts`):
/// a scheme whose document says how long an erase waits, one dossier, and only entries that STAND. `chain`
/// lines name the account, `document` the text the next `chain` publishes, `open` the report, `referent`
/// and `depositor` (locator, token) an entry, `exclude` the depositor keeping ana out (account, locator, token,
/// entry), `remove` the root's removal of ana from the chain (applied by the server's test on its own), and
/// `expect` what the server keeps after it: `<state> <years> <erase week set> <destroy week set>`.
const STORY: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-life-story.txt"
);

#[test]
#[ignore = "rewrites the story the server's life cycle test receives"]
fn write_story() {
    use super::chain::ChainAction;
    use super::codec::sha256;
    let document = r#"{"questions":[],"retentionYears":6,"eraseDelayDays":21}"#;
    let root = keys();
    let mut w = World::new(&root);
    let mut lines = vec![format!("chain root {}", hex(&w.entries[0]))];
    let ana = w.add(&root, "ana");
    lines.push(format!("chain root {}", hex(w.entries.last().unwrap())));
    w.act(
        &ana,
        ChainAction::PublishForm {
            hash: sha256(document.as_bytes()),
        },
    );
    lines.push(format!("document {document}"));
    lines.push(format!("chain ana {}", hex(w.entries.last().unwrap())));
    let mut c = Case::open_under(&w, sha256(document.as_bytes()), &[]);
    lines.push(format!(
        "open {} {}",
        hex(c.dossier.id()),
        hex(&c.entries[0])
    ));
    lines.push("expect received - - -".into());
    // The scheme republishes its form AFTER the report was filed, with other numbers: the dossier keeps
    // the numbers of the form it was filed under (6 years, 21 days), never these.
    let later = r#"{"questions":[],"retentionYears":1,"eraseDelayDays":1}"#;
    w.act(
        &ana,
        ChainAction::PublishForm {
            hash: sha256(later.as_bytes()),
        },
    );
    lines.push(format!("document {later}"));
    lines.push(format!("chain ana {}", hex(w.entries.last().unwrap())));
    let (locator, token) = (hex(&c.me.locator), hex(c.me.access_token.as_slice()));
    let me = c.me.clone();
    let mut step = |c: &mut Case, who: &str, entry: Vec<u8>, expect: &str| {
        // An entry the SERVER must refuse (a closure shorter than the filed form's retention): it is
        // signed but never stands, so the log goes on without it.
        if expect.is_empty() {
            lines.push(format!("short-close {who} {}", hex(&entry)));
            return;
        }
        c.stands(&w, Ok(entry.clone()));
        lines.push(match who {
            "depositor" => format!("depositor {locator} {token} {}", hex(&entry)),
            account => format!("referent {account} {}", hex(&entry)),
        });
        lines.push(format!("expect {expect}"));
    };
    let e = c.dossier.write_take_charge(&w.chain, &ana).unwrap();
    step(&mut c, "ana", e, "taken - - -");
    let short = c
        .dossier
        .sign_entry(&w.chain, &ana, 0, &DossierAction::Close { years: 5 }, None)
        .unwrap();
    step(&mut c, "ana", short, "");
    let e = c.dossier.write_close(&w.chain, &ana, 6).unwrap();
    step(&mut c, "ana", e, "closed 6 - set");
    let e = c
        .dossier
        .write_extend_retention(&w.chain, &root, 8)
        .unwrap();
    step(&mut c, "root", e, "closed 8 - set");
    let e = c.dossier.write_erase_request(&w.chain, &me.keys).unwrap();
    step(&mut c, "depositor", e, "closed 8 set set");
    let e = c.dossier.write_erase_cancel(&w.chain, &me.keys).unwrap();
    step(&mut c, "depositor", e, "closed 8 - set");
    let e = c.dossier.write_reopen(&w.chain, &root).unwrap();
    step(&mut c, "root", e, "taken - - -");
    let e = c.dossier.write_withdraw(&w.chain, &me.keys).unwrap();
    step(&mut c, "depositor", e, "withdrawn - - -");
    let e = c
        .dossier
        .write_consent(&w.chain, &me.keys, true, b"the report")
        .unwrap();
    step(&mut c, "depositor", e, "withdrawn - - -");
    let e = c
        .dossier
        .write_export_record(&w.chain, &ana, b"the report")
        .unwrap();
    step(&mut c, "ana", e, "withdrawn - - -");
    let e = c.dossier.write_erase_request(&w.chain, &me.keys).unwrap();
    step(&mut c, "depositor", e, "withdrawn - set -");
    // The depositor keeps ana out: the server must tell her device, by a notice, to forget the dossier.
    c.exclude(&w, "ana");
    lines.push(format!(
        "exclude ana {} {} {}",
        hex(&c.me.locator),
        hex(c.me.access_token.as_slice()),
        hex(c.entries.last().unwrap())
    ));
    // The root removes ana from the chain. Written but NOT applied here, so the entries below still
    // follow the chain the server holds; the server's test sends it on its own.
    let removal = w
        .chain
        .write(&root, &ChainAction::Strong(super::tests::remove(&["ana"])))
        .unwrap();
    lines.push(format!("remove root {}", hex(&removal)));
    // A form the server must refuse at publication: its numbers cannot be read (zero years).
    let bad = r#"{"questions":[],"retentionYears":0,"eraseDelayDays":1}"#;
    w.act(
        &ana,
        ChainAction::PublishForm {
            hash: sha256(bad.as_bytes()),
        },
    );
    lines.push(format!(
        "bad-form ana {} {bad}",
        hex(w.entries.last().unwrap())
    ));
    std::fs::write(STORY, lines.join("\n") + "\n").unwrap();
}
