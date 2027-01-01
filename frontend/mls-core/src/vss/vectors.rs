//! The vectors shared with the server's copy of the rules (`apps/social-service/src/vss/`).
//!
//! One file, read by both: each entry with the verdict it must get. A rule changed on one side only
//! fails that side's test. The scenario below WROTE the file and is never run by the suite, since its
//! keys are random; rewrite the file only with a new label:
//! `cargo test --lib vss::vectors::write -- --ignored`.

use std::collections::BTreeSet;
use std::fmt::Write as _;

use super::chain::{Chain, ChainAction, DeviceCard};
use super::codec::Bytes32;
use super::dossier::{Access, Dossier, DossierAction, History, dossier_id, rotation_bytes};
use super::keys::{DEAD_POINTS, KeyPlace, SealingKey, VssKeys, is_dead};
use super::tests::{
    Case, DISPOSITIF, FORM, World, card, code, keeping, keys, keys_from, lax_signature, names,
    nobodys_card, phone_for, reader, remove, succeed,
};
use super::work::solve;
use super::{Verdict, VssError};

const FILE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-vectors.txt"
);
const DEAD_KEYS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-dead-keys.txt"
);
const EXCLUSIONS: [&[&str]; 5] = [
    &[],
    &["eve"],
    &["bob", "eve"],
    &["honest"],
    &["ana", "bob", "eve", "root"],
];

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(super) fn unhex(text: &str) -> Vec<u8> {
    (0..text.len() / 2)
        .map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap())
        .collect()
}

pub(super) fn outcome(result: Result<Verdict, VssError>) -> String {
    match result {
        Ok(Verdict::Applied) => "applied".into(),
        Ok(Verdict::Void(reason)) => format!("void:{reason:?}"),
        Err(e) => format!("error:{}", e.code()),
    }
}

/// The `dispositif` and `chain` lines of a replay of `chain_entries`, and the chain they give.
pub(super) fn chain_lines(chain_entries: &[Vec<u8>]) -> (String, Chain) {
    let mut out = format!("dispositif {}\n", hex(&DISPOSITIF));
    let mut chain = Chain::replay(DISPOSITIF, &chain_entries[..1]).unwrap();
    writeln!(out, "chain applied {}", hex(&chain_entries[0])).unwrap();
    for entry in &chain_entries[1..] {
        writeln!(out, "chain {} {}", outcome(chain.push(entry)), hex(entry)).unwrap();
    }
    (out, chain)
}

/// The lines a replay of `chain` and `dossiers` gives.
fn describe(chain_entries: &[Vec<u8>], dossiers: &[(Vec<u8>, Vec<Vec<u8>>)]) -> String {
    let (mut out, chain) = chain_lines(chain_entries);
    for length in 1..=chain.length() {
        for excluded in EXCLUSIONS {
            let owed = chain.owed(length, &names(excluded));
            let ids: Vec<String> = owed.iter().map(|r| hex(&r.id)).collect();
            let root = chain.root_at(length).unwrap();
            writeln!(
                out,
                "owed {length} {root} [{}] [{}]",
                excluded.join(","),
                ids.join(",")
            )
            .unwrap();
        }
    }
    for (id, entries) in dossiers {
        writeln!(out, "dossier {}", hex(id)).unwrap();
        let id = id.as_slice().try_into().unwrap();
        let mut dossier = Dossier::empty(&chain, id);
        for entry in entries {
            let verdict = outcome(dossier.push(&chain, entry));
            writeln!(out, "entry {verdict} {}", hex(entry)).unwrap();
        }
        let Some(depositor) = dossier.depositor() else {
            continue;
        };
        let readers: Vec<String> = dossier.readers().iter().map(|id| hex(id)).collect();
        writeln!(
            out,
            "state {} {} [{}]",
            hex(depositor),
            hex(&dossier.access().unwrap().locator),
            readers.join(",")
        )
        .unwrap();
    }
    let challenge = [5u8; 40];
    let nonce = solve(&challenge, 12, 0, u64::MAX).unwrap();
    writeln!(out, "work {} 12 {nonce}", hex(&challenge)).unwrap();
    out
}

/// Reads a file of vectors, and checks that its entries still get the same verdicts.
fn replays(file: &str) -> (usize, usize) {
    let text = std::fs::read_to_string(file).unwrap().replace("\r\n", "\n");
    let (mut chain, mut dossiers) = (Vec::new(), Vec::<(Vec<u8>, Vec<Vec<u8>>)>::new());
    for line in text.lines() {
        let words: Vec<&str> = line.split(' ').collect();
        match words[0] {
            "chain" => chain.push(unhex(words[2])),
            "dossier" => dossiers.push((unhex(words[1]), vec![])),
            "entry" => dossiers.last_mut().unwrap().1.push(unhex(words[2])),
            _ => {}
        }
    }
    let again = describe(&chain, &dossiers);
    for (now, was) in again.lines().zip(text.lines()) {
        assert_eq!(now, was);
    }
    assert_eq!(again.len(), text.len());
    (chain.len(), dossiers.len())
}

#[test]
fn the_shared_vectors_still_get_their_verdicts() {
    let (chain, dossiers) = replays(FILE);
    assert!(chain > 30 && dossiers == 5);
    assert_eq!(replays(DEAD_KEYS), (3 + 2 * DEAD_POINTS.len(), 2));
}

/// Every key nothing can be sealed to, brought by a referent, by a new report and by a new code: a file of
/// its own, since the first one is never rewritten.
#[test]
#[ignore = "rewrites the shared vectors"]
fn write_dead_keys() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let dead = dead_keys();
    for key in &dead {
        let new = keys();
        let message = DeviceCard::consent_bytes(&DISPOSITIF, "bob", &new.id(), key, 1);
        let device = DeviceCard {
            id: new.id(),
            seal_key: Box::new(*key),
            platform: 1,
            consent: new.sign(&message),
        };
        let account = "bob".into();
        send_void(&mut w, &ana, &ChainAction::AddReferent { account, device });
    }

    let me = code();
    let id = dossier_id(&me.keys.id());
    let empty = Dossier::empty(&w.chain, id);
    let (secret, key) = empty
        .new_key(&w.chain, Some(&reader(&me.keys)), &names(&[]))
        .unwrap();
    let action = DossierAction::Open {
        seal_key: Box::new(dead[0]),
        access: Access {
            locator: me.locator,
            token_hash: me.token_hash(),
        },
        form: FORM,
        excluded: names(&[]),
        key,
    };
    let text = Some((&secret, &b"never"[..]));
    let refused = empty.sign_entry(&w.chain, &me.keys, 0, &action, text);

    let mut case = Case::open(&w, &[]);
    let (mine, newer) = (case.me.clone(), code());
    let id_new = newer.keys.id();
    let made = case
        .dossier
        .new_key(&w.chain, Some(&reader(&newer.keys)), &names(&[]));
    let consent = rotation_bytes(&DISPOSITIF, case.dossier.id(), &id_new, &dead[1]);
    let rotate = DossierAction::RotateDepositor {
        id: id_new,
        seal_key: Box::new(dead[1]),
        access: Access {
            locator: newer.locator,
            token_hash: newer.token_hash(),
        },
        accepted: newer.keys.sign(&consent),
        key: made.unwrap().1,
        history: History {
            seals: vec![],
            missing: vec![0],
        },
    };
    send(&w, &mut case, &mine.keys, 1, &rotate);
    let dossiers = [
        (id.to_vec(), vec![refused.unwrap()]),
        (case.dossier.id().to_vec(), case.entries),
    ];
    std::fs::write(DEAD_KEYS, describe(&w.entries, &dossiers)).unwrap();
}

/// Sealing keys nothing may be sealed to: every small-order X25519 point in the X25519 half of a real
/// key, with and without the top bit, and one ML-KEM half out of range.
fn dead_keys() -> Vec<SealingKey> {
    let with_point = |point: [u8; 32]| {
        let mut key = keys().sealing_public();
        key[1184..].copy_from_slice(&point);
        key
    };
    let mut dead: Vec<SealingKey> = DEAD_POINTS
        .iter()
        .map(|point| unhex(point).try_into().unwrap())
        .flat_map(|point: [u8; 32]| {
            let mut other = point;
            other[31] |= 0x80;
            [with_point(point), with_point(other)]
        })
        .collect();
    let mut out_of_range = keys().sealing_public();
    out_of_range[..3].copy_from_slice(&[0xff; 3]);
    dead.push(out_of_range);
    dead
}

#[test]
fn a_dead_key_is_one_nothing_may_be_sealed_to() {
    let dead = dead_keys();
    assert_eq!(dead.len(), 2 * DEAD_POINTS.len() + 1);
    assert!(dead.iter().all(is_dead));
    assert!(!is_dead(&keys().sealing_public()));
    let place = KeyPlace {
        log_label: b"test",
        dossier: &[0; 32],
        generation: 0,
    };
    let key = super::keys::random().unwrap().into();
    // The ML-KEM half is refused by the encapsulation itself; a dead X25519 half only by `is_dead`.
    assert!(place.seal(&[1; 32], dead.last().unwrap(), &key).is_err());
}

#[test]
fn a_search_for_work_can_be_sliced() {
    let challenge = b"challenge";
    let whole = solve(challenge, 10, 0, u64::MAX).unwrap();
    assert_eq!(solve(challenge, 10, 0, whole), None);
    assert_eq!(solve(challenge, 10, whole, 1), Some(whole));
}

/// Sends what no honest device would, and keeps it in the log.
fn send_void(w: &mut World, author: &VssKeys, action: &ChainAction) {
    let entry = w.chain.sign_entry(author, action);
    assert_ne!(w.chain.push(&entry), Ok(Verdict::Applied), "{action:?}");
    w.entries.push(entry);
}

fn send(w: &World, c: &mut Case, author: &VssKeys, generation: u32, action: &DossierAction) {
    let entry = c
        .dossier
        .sign_entry(&w.chain, author, generation, action, None);
    c.push(w, entry.unwrap());
}

#[test]
#[ignore = "rewrites the shared vectors"]
fn write() {
    let strong = ChainAction::Strong;
    let add = |account: &str, device: DeviceCard| ChainAction::AddReferent {
        account: account.into(),
        device,
    };
    let seed = super::keys::random().unwrap();
    let root = keys_from(seed);
    let mut w = World::new(&root);
    let (ana, bob) = (w.add(&root, "ana"), w.add(&root, "bob"));
    let eve = w.add(&root, "eve");
    let friend = w.add(&eve, "friend");
    let friend2 = w.add(&friend, "friend2");
    w.add(&bob, "honest");
    w.act(&ana, ChainAction::PublishForm { hash: FORM });
    let mut first = Case::open(&w, &["eve"]);
    let mut second = Case::open(&w, &[]);
    first.say(&w, &ana, b"hello");

    // What each rule refuses.
    let stranger = keys();
    for (author, action) in [
        (&stranger, ChainAction::Leave),
        (&root, ChainAction::Leave),
        (&root, strong(remove(&["root"]))),
        (&root, strong(remove(&["ana", "ana"]))),
        (&root, strong(remove(&["nobody"]))),
        (&root, strong(remove(&[]))),
        (&root, strong(succeed("root"))),
        (&root, strong(succeed("nobody"))),
        (&ana, strong(remove(&["bob"]))),
        (&ana, ChainAction::RemoveOwnDevice { id: ana.id() }),
        (&ana, ChainAction::RemoveOwnDevice { id: bob.id() }),
        (&ana, ChainAction::RemoveOwnDevice { id: [1; 32] }),
        (&ana, add("bob", card("bob", &stranger))),
        (&ana, add("cleo", card("dan", &stranger))),
        (&ana, add("cleo", card("cleo", &bob))),
        (&ana, add("Cleo", card("Cleo", &stranger))),
        (&ana, add("cleo", nobodys_card())),
        (
            &ana,
            ChainAction::ConfirmReferent {
                account: "friend".into(),
            },
        ),
        (
            &root,
            ChainAction::ConfirmReferent {
                account: "nobody".into(),
            },
        ),
        (&friend, ChainAction::Propose(remove(&["ana"]))),
        (&ana, ChainAction::Approve { proposal: [1; 32] }),
        (&ana, ChainAction::WithdrawProposal { proposal: [1; 32] }),
        (
            &root,
            ChainAction::Genesis {
                name: "again".into(),
                demonstration: true,
                creator: "admin".into(),
                root: "root".into(),
                device: card("root", &stranger),
            },
        ),
    ] {
        send_void(&mut w, author, &action);
    }
    let mut bent = w.chain.sign_entry(&root, &ChainAction::Leave);
    *bent.last_mut().unwrap() ^= 1;
    w.chain.push(&bent).unwrap();
    w.entries.push(bent);
    // Signed so that only a lax verifier takes it.
    let mut lax = w
        .chain
        .sign_entry(&root, &ChainAction::PublishForm { hash: [1; 32] });
    let body = lax.len() - 64;
    let signature = lax_signature(&seed, &lax[..body]);
    lax[body..].copy_from_slice(&signature);
    w.chain.push(&lax).unwrap();
    w.entries.push(lax);

    // A phone added by two, a proposal used once, one withdrawn, one overtaken.
    let phone = keys();
    let overtaken = w.act(&bob, ChainAction::Propose(succeed("bob")));
    let proposal = w.act(&ana, ChainAction::Propose(phone_for("honest", &phone)));
    send_void(&mut w, &ana, &ChainAction::Approve { proposal });
    send_void(&mut w, &friend, &ChainAction::Approve { proposal });
    w.act(&eve, ChainAction::Approve { proposal });
    send_void(&mut w, &eve, &ChainAction::Approve { proposal });
    send_void(
        &mut w,
        &eve,
        &ChainAction::Approve {
            proposal: overtaken,
        },
    );
    let withdrawn = w.act(&ana, ChainAction::Propose(remove(&["bob"])));
    w.act(
        &ana,
        ChainAction::WithdrawProposal {
            proposal: withdrawn,
        },
    );
    send_void(
        &mut w,
        &bob,
        &ChainAction::Approve {
            proposal: withdrawn,
        },
    );
    second.admit(&w, &root, &phone);
    second.say(&w, &phone, b"from the new phone");

    // Departures, a return, a succession, a planted phone.
    w.confirm(&root, "friend");
    w.confirm(&root, "root");
    w.act(&bob, ChainAction::Leave);
    send_void(&mut w, &ana, &add("bob", card("bob", &bob)));
    let back = w.add(&ana, "bob");
    send_void(&mut w, &back, &ChainAction::Propose(remove(&["ana"])));
    let stale = second.message_under(&w.chain, &root, 0);
    second.push(&w, stale);
    second.rekey(&w, &root);
    second.admit(&w, &root, &phone);
    second.exclude(&w, "honest");
    w.strong(&root, succeed("eve"));
    let planted = keys();
    w.strong(&eve, phone_for("ana", &planted));
    // What the planted phone adds is no better, even once an honest root confirms Ana.
    let device = card("ana", &keys());
    w.act(&planted, ChainAction::AddOwnDevice { device });
    w.strong(&eve, succeed("root"));
    w.confirm(&root, "ana");
    w.strong(&root, succeed("eve"));
    w.confirm(&eve, "root");
    let own = keys();
    let device = card("ana", &own);
    w.act(&ana, ChainAction::AddOwnDevice { device });
    w.act(&own, ChainAction::RemoveOwnDevice { id: ana.id() });
    w.confirm(&eve, "friend2");
    let before = w.chain.clone();
    w.strong(&eve, remove(&["friend", "root"]));

    // A dossier under the new root, with every entry type and what is refused.
    let mut third = Case::open(&w, &["friend2"]);
    let me = third.me.clone();
    third.say(&w, &me.keys, b"a word");
    let fault = |generation| DossierAction::SealFault { generation };
    send(&w, &mut third, &own, 0, &fault(0));
    send(&w, &mut third, &own, 0, &fault(1));
    send(&w, &mut third, &own, 1, &fault(0));
    send(&w, &mut third, &stranger, 0, &fault(0));
    send(&w, &mut third, &friend2, 0, &fault(0));
    let admit = |reader: &VssKeys, history| DossierAction::Admit {
        reader: reader.id(),
        history,
    };
    let hole = History {
        seals: vec![],
        missing: vec![0],
    };
    send(&w, &mut third, &own, 0, &admit(&eve, hole.clone()));
    send(&w, &mut third, &own, 0, &admit(&friend2, hole));
    for excluded in [&[][..], &["eve"]] {
        let made = third
            .dossier
            .new_key(&w.chain, Some(&reader(&me.keys)), &names(excluded));
        let key = made.unwrap().1;
        send(&w, &mut third, &own, 1, &DossierAction::Rekey { key });
    }
    let made = third.dossier.new_key(
        &w.chain,
        Some(&reader(&me.keys)),
        &names(&["eve", "friend2"]),
    );
    let key = made.unwrap().1;
    for (author, account) in [(&me.keys, "eve"), (&own, "honest"), (&me.keys, "friend2")] {
        let action = DossierAction::Exclude {
            account: account.into(),
            kept: BTreeSet::new(),
            key: key.clone(),
        };
        send(&w, &mut third, author, 1, &action);
    }
    let newer = code();
    let wrong = DossierAction::RotateDepositor {
        id: newer.keys.id(),
        seal_key: Box::new(newer.keys.sealing_public()),
        access: Access {
            locator: newer.locator,
            token_hash: newer.token_hash(),
        },
        accepted: newer.keys.sign(b"another dossier"),
        key,
        history: History {
            seals: vec![],
            missing: vec![0],
        },
    };
    send(&w, &mut third, &me.keys, 1, &wrong);
    send(&w, &mut third, &own, 0, &DossierAction::Message);
    let late = third
        .dossier
        .sign_entry(&before, &own, 0, &fault(0), None)
        .unwrap();
    third.push(&w, late);
    let entry = third.dossier.write_rotation(&w.chain, &me.keys, &newer);
    third.stands(&w, entry);
    send(&w, &mut third, &me.keys, 1, &fault(0));
    third.say(&w, &newer.keys, b"with the new code");

    let mut dossiers: Vec<_> = [first, second, third]
        .into_iter()
        .map(|c| (c.dossier.id().to_vec(), c.entries))
        .collect();
    dossiers.push(unread(&w));
    dossiers.push(kept(&w, &eve, &own));
    std::fs::write(FILE, describe(&w.entries, &dossiers)).unwrap();
}

/// The founder excluded, and the phones the depositor trusts all the same.
fn kept(w: &World, eve: &VssKeys, ana: &VssKeys) -> (Vec<u8>, Vec<Vec<u8>>) {
    let me = code();
    let out = keeping(&["root"], &[eve]);
    let (id, entry) = Dossier::write_open(&w.chain, &me, FORM, &out, b"kept").unwrap();
    let mut dossier = Dossier::replay(&w.chain, id, std::slice::from_ref(&entry)).unwrap();
    let mut entries = vec![entry];
    let after = keeping(&["friend2", "root"], &[eve, ana]);
    let made = dossier.new_key(&w.chain, Some(&reader(&me.keys)), &after);
    let key = made.unwrap().1;
    for (account, kept) in [
        ("friend2", [[1; 32]].into()),
        ("ana", [ana.id()].into()),
        ("friend2", [ana.id()].into()),
    ] {
        let action = DossierAction::Exclude {
            account: account.into(),
            kept,
            key: key.clone(),
        };
        let entry = dossier.sign_entry(&w.chain, &me.keys, 1, &action, None);
        let entry = entry.unwrap();
        dossier.push(&w.chain, &entry).unwrap();
        entries.push(entry);
    }
    assert_eq!(dossier.readers().len(), key.seals.len());

    // Ana excluded once her phone was kept: the exclusion wins. Then the same list out of order.
    let after = keeping(&["ana", "friend2", "root"], &[eve, ana]);
    let made = dossier.new_key(&w.chain, Some(&reader(&me.keys)), &after);
    let action = |account: &str, kept| DossierAction::Exclude {
        account: account.into(),
        kept,
        key: made.as_ref().unwrap().1.clone(),
    };
    let sorted = action("ana", [eve.id(), [0xff; 32]].into());
    let entry = dossier.sign_entry(&w.chain, &me.keys, 2, &sorted, None);
    let mut entry = entry.unwrap();
    let at = entry.windows(32).rposition(|w| *w == [0xff; 32]).unwrap() - 32;
    entry[at..at + 64].rotate_left(32);
    let body = entry.len() - 64;
    let signature = me.keys.sign(&entry[..body]);
    entry[body..].copy_from_slice(&signature);
    dossier.push(&w.chain, &entry).unwrap();
    entries.push(entry);
    let last = action("ana", BTreeSet::new());
    let entry = dossier.sign_entry(&w.chain, &me.keys, 2, &last, None);
    let entry = entry.unwrap();
    assert_eq!(dossier.push(&w.chain, &entry), Ok(Verdict::Applied));
    assert!(!dossier.readers().contains(&ana.id()));
    entries.push(entry);
    (id.to_vec(), entries)
}

/// A report nobody but its author could open: everybody is in post through the first root.
fn unread(w: &World) -> (Vec<u8>, Vec<Vec<u8>>) {
    let me = code();
    let id = dossier_id(&me.keys.id());
    let dossier = Dossier::empty(&w.chain, id);
    let excluded = names(&["root"]);
    let made = dossier.new_key(&w.chain, Some(&reader(&me.keys)), &excluded);
    let (secret, key) = made.unwrap();
    assert_eq!(key.seals.len(), 1);
    let action = DossierAction::Open {
        seal_key: Box::new(me.keys.sealing_public()),
        access: Access {
            locator: me.locator,
            token_hash: me.token_hash(),
        },
        form: FORM,
        excluded,
        key,
    };
    let text = Some((&secret, &b"unread"[..]));
    let entry = dossier.sign_entry(&w.chain, &me.keys, 0, &action, text);
    (id.to_vec(), vec![entry.unwrap()])
}

/// What each person's app sends, in order, for the server's own test to receive
/// (`apps/social-service/src/vss/vss.integration.spec.ts`): `chain` and `referent` lines name the
/// account, `depositor` lines the code's locator and token, `idle` and `spare` lines what that test sends itself, and `stage` lines where that test looks.
const STORY: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/vss-story.txt");

struct Story {
    world: World,
    lines: String,
    /// The form the scheme published: a deposit names one the server holds.
    form: Bytes32,
}

impl Story {
    fn tell(&mut self, words: &[&str]) {
        self.lines.push_str(&words.join(" "));
        self.lines.push('\n');
    }

    fn act(&mut self, who: (&str, &VssKeys), action: ChainAction) {
        self.world.act(who.1, action);
        let entry = hex(self.world.entries.last().unwrap());
        self.tell(&["chain", who.0, &entry]);
    }

    fn arrive(&mut self, by: (&str, &VssKeys), account: &str) -> VssKeys {
        let new = keys();
        let action = ChainAction::AddReferent {
            account: account.into(),
            device: card(account, &new),
        };
        self.act(by, action);
        new
    }

    fn open(&mut self, excluded: &[&str]) -> Case {
        let case = Case::open_under(&self.world, self.form, excluded);
        self.tell(&["open", &hex(case.dossier.id()), &hex(&case.entries[0])]);
        case
    }

    fn referent(&mut self, account: &str, case: &mut Case, entry: Result<Vec<u8>, VssError>) {
        case.stands(&self.world, entry);
        let (id, entry) = (hex(case.dossier.id()), hex(case.entries.last().unwrap()));
        self.tell(&["referent", account, &id, &entry]);
    }

    fn depositor(&mut self, case: &mut Case, entry: Result<Vec<u8>, VssError>) {
        let code = [hex(&case.me.locator), hex(case.me.access_token.as_slice())];
        case.stands(&self.world, entry);
        let entry = hex(case.entries.last().unwrap());
        self.tell(&["depositor", &code[0], &code[1], &entry]);
    }
}

#[test]
#[ignore = "rewrites the story the server's test receives"]
fn write_story() {
    let root = keys();
    let world = World::new(&root);
    let first = hex(&world.entries[0]);
    let mut s = Story {
        world,
        lines: format!("dispositif {}\n", hex(&DISPOSITIF)),
        form: FORM,
    };
    s.tell(&["chain", "root", &first]);
    let ana = s.arrive(("root", &root), "ana");
    let bob = s.arrive(("ana", &ana), "bob");
    let document = "{\"questions\":[]}";
    let hash = super::codec::sha256(document.as_bytes());
    s.tell(&["document", document]);
    s.form = hash;
    s.act(("ana", &ana), ChainAction::PublishForm { hash });

    let mut quiet = s.open(&["bob"]);
    let mut open = s.open(&[]);
    // Never applied: a key nobody needs, which the server refuses to keep.
    let entry = open.dossier.write_rekey(&s.world.chain, &root).unwrap();
    s.tell(&["idle", "root", &hex(open.dossier.id()), &hex(&entry)]);
    s.tell(&["stage", "filed"]);

    let entry = quiet.dossier.write_message(&s.world.chain, &ana, b"hello");
    s.referent("ana", &mut quiet, entry);
    let me = quiet.me.clone();
    let entry = quiet
        .dossier
        .write_message(&s.world.chain, &me.keys, b"thank you");
    s.depositor(&mut quiet, entry);
    let cleo = s.arrive(("root", &root), "cleo");
    let entry = open.dossier.write_admit(&s.world.chain, &bob, &cleo.id());
    s.referent("bob", &mut open, entry);
    s.tell(&["stage", "admitted"]);

    let me = open.me.clone();
    let entry = open
        .dossier
        .write_exclude(&s.world.chain, &me.keys, "cleo", &BTreeSet::new());
    s.depositor(&mut open, entry);
    s.act(("root", &root), ChainAction::Strong(remove(&["ana"])));
    s.tell(&["stage", "departed"]);

    let entry = quiet.dossier.write_rekey(&s.world.chain, &root);
    s.referent("root", &mut quiet, entry);
    let new = code();
    let entry = open.dossier.write_rotation(&s.world.chain, &me.keys, &new);
    s.depositor(&mut open, entry);
    open.me = std::rc::Rc::new(new);
    let me = open.me.clone();
    let entry = open
        .dossier
        .write_message(&s.world.chain, &me.keys, b"with the new code");
    s.depositor(&mut open, entry);
    let spare = Case::open_under(&s.world, s.form, &[]);
    s.tell(&["spare", &hex(&spare.entries[0])]);
    // Filed under a form the scheme never published: the server refuses it at deposit.
    let unpublished = Case::open(&s.world, &[]);
    s.tell(&["unpublished", &hex(&unpublished.entries[0])]);
    s.tell(&["stage", "rotated"]);
    std::fs::write(STORY, s.lines).unwrap();
}

/// A dispositif, its signed document and one report with its talk, for the depositor's screens
/// (`frontend/src/lib/vss/`): the chain grows after the report, so a prefix of it is an older state.
const DEPOSITOR: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-depositor.json"
);

#[test]
#[ignore = "rewrites the case the depositor's screens are tested on"]
fn write_depositor() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let bob = w.add(&ana, "bob");
    let document = serde_json::json!({
        "v": 1,
        "names": { "root": "Dominique Racine", "ana": "Ana Exemple", "bob": "Bob Exemple", "cleo": "Cleo Exemple" },
        "welcome": "Une **association** vous écoute.",
        "emergency": [
            { "name": "Police secours", "phone": "17" },
            { "name": "Arrêtons les violences", "url": "https://arretonslesviolences.gouv.fr", "note": "Jour et nuit." }
        ],
        "questions": [
            { "id": "q1", "type": "single_choice", "label": "Que voulez-vous faire ?", "required": true,
              "options": [
                { "id": "talk", "label": "En parler", "priceModifier": 0 },
                { "id": "act", "label": "Que l'on agisse", "priceModifier": 0 }
              ] },
            { "id": "q2", "type": "long_text", "label": "Que s'est-il passé ?", "required": true },
            { "id": "q3", "type": "short_text", "label": "Qui faut-il protéger ?", "required": false,
              "dependsOn": "q1", "dependsValue": "act" }
        ],
        "acknowledgement": "Merci. Nous vous répondons sous trois jours."
    })
    .to_string();
    let form = super::codec::sha256(document.as_bytes());
    w.act(&ana, ChainAction::PublishForm { hash: form });

    let code = super::keys::FollowUpCode::generate().unwrap();
    let me = code.derive().unwrap();
    let report =
        serde_json::json!({ "v": 1, "answers": { "q1": "talk", "q2": "Une blague de trop." } });
    let (id, entry) = Dossier::write_open(
        &w.chain,
        &me,
        form,
        &names(&[]),
        report.to_string().as_bytes(),
    )
    .unwrap();
    let mut case = Case {
        dossier: Dossier::replay(&w.chain, id, std::slice::from_ref(&entry)).unwrap(),
        entries: vec![entry],
        me: std::rc::Rc::new(me),
    };
    case.say(
        &w,
        &ana,
        br#"{"v":1,"text":"Bonjour, merci de votre confiance."}"#,
    );
    let cleo = w.add(&root, "cleo");
    case.admit(&w, &bob, &cleo);
    let mine = case.me.clone();
    case.say(&w, &mine.keys, br#"{"v":1,"text":"Merci a vous."}"#);

    let base64 = |entries: &[Vec<u8>]| -> Vec<String> {
        use base64::Engine as _;
        entries
            .iter()
            .map(|e| base64::engine::general_purpose::STANDARD.encode(e))
            .collect()
    };
    let out = serde_json::json!({
        "dispositif": hex(&DISPOSITIF),
        "document": document,
        "chain": base64(&w.entries),
        "code": code.to_text().as_str(),
        "entries": base64(&case.entries),
        "dossier": hex(&id),
    });
    std::fs::write(
        DEPOSITOR,
        serde_json::to_string_pretty(&out).unwrap() + "\n",
    )
    .unwrap();
}
