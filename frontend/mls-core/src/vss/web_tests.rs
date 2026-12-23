//! A PC is one more device that READS AND WORKS and never governs
//! (`docs/wiki/protocols/vss-referent-pc.md`, slice 0): wire type 12 `add-own-web-device`, and the rule
//! that every chain entry a `web` device signs is void. Nothing creates a type-12 entry outside these
//! tests yet.
//!
//! The scenario is also written to `tests/fixtures/vss-web-device-vectors.txt`, read by the server's copy of
//! the rules; rewrite it only with `cargo test --lib vss::web_tests::write -- --ignored`.

use super::chain::{Chain, ChainAction, DeviceCard, Exclusions, PLATFORM_WEB, StrongAction};
use super::codec::{Bytes32, labelled, put_lp, put_u32};
use super::keys::VssKeys;
use super::tests::{DISPOSITIF, FORM, World, card, keys, remove};
use super::vectors::{chain_lines, hex, unhex};
use super::{Verdict, VoidReason, VssError};

const FILE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-web-device-vectors.txt"
);

fn pc_card(account: &str, keys: &VssKeys) -> DeviceCard {
    DeviceCard::new(&DISPOSITIF, account, keys, PLATFORM_WEB)
}

fn add_pc(w: &mut World, phone: &VssKeys, account: &str) -> VssKeys {
    let pc = keys();
    w.act(
        phone,
        ChainAction::AddOwnWebDevice {
            device: pc_card(account, &pc),
        },
    );
    pc
}

/// Three confirmed referents, root, ana and bob, each with a phone and a PC; bob has an open proposal.
struct Who {
    root: VssKeys,
    ana: VssKeys,
    bob: VssKeys,
    root_pc: VssKeys,
    ana_pc: VssKeys,
    bob_pc: VssKeys,
    proposal: Bytes32,
}

fn scene() -> (World, Who) {
    let root = keys();
    let mut w = World::new(&root);
    let (ana, bob) = (w.add(&root, "ana"), w.add(&root, "bob"));
    w.confirm(&root, "ana");
    w.confirm(&root, "bob");
    let root_pc = add_pc(&mut w, &root, "root");
    let ana_pc = add_pc(&mut w, &ana, "ana");
    let bob_pc = add_pc(&mut w, &bob, "bob");
    let proposal = w.act(&bob, ChainAction::Propose(remove(&["ana"])));
    let who = Who {
        root,
        ana,
        bob,
        root_pc,
        ana_pc,
        bob_pc,
        proposal,
    };
    (w, who)
}

/// One act of EVERY entry type of the chain (genesis, 2 to 12), each paired with a PC that signs it and
/// the phone of the same account that would get it applied.
fn every_type(s: &Who) -> Vec<(u8, &VssKeys, &VssKeys, ChainAction)> {
    let newcomer = keys();
    let spare = keys();
    let web_spare = keys();
    vec![
        (
            1,
            &s.root_pc,
            &s.root,
            ChainAction::Genesis {
                name: "again".into(),
                demonstration: true,
                creator: "admin".into(),
                root: "root".into(),
                device: card("root", &keys()),
            },
        ),
        (
            2,
            &s.root_pc,
            &s.root,
            ChainAction::AddReferent {
                account: "cleo".into(),
                device: card("cleo", &newcomer),
            },
        ),
        (
            3,
            &s.root_pc,
            &s.root,
            ChainAction::ConfirmReferent {
                account: "ana".into(),
            },
        ),
        (
            4,
            &s.ana_pc,
            &s.ana,
            ChainAction::AddOwnDevice {
                device: card("ana", &spare),
            },
        ),
        (
            5,
            &s.ana_pc,
            &s.ana,
            ChainAction::RemoveOwnDevice { id: s.ana_pc.id() },
        ),
        (6, &s.ana_pc, &s.ana, ChainAction::Leave),
        (
            7,
            &s.ana_pc,
            &s.ana,
            ChainAction::PublishForm { hash: FORM },
        ),
        (8, &s.ana_pc, &s.ana, ChainAction::Propose(remove(&["bob"]))),
        (
            9,
            &s.root_pc,
            &s.root,
            ChainAction::Approve {
                proposal: s.proposal,
            },
        ),
        (
            10,
            &s.bob_pc,
            &s.bob,
            ChainAction::WithdrawProposal {
                proposal: s.proposal,
            },
        ),
        (
            11,
            &s.root_pc,
            &s.root,
            ChainAction::Strong(remove(&["ana"])),
        ),
        (
            12,
            &s.root_pc,
            &s.root,
            ChainAction::AddOwnWebDevice {
                device: pc_card("root", &web_spare),
            },
        ),
    ]
}

/// What a chain says of its people and what each owes, to compare before and after an entry.
fn standing(chain: &Chain) -> String {
    let owed: Vec<String> = chain
        .owed(chain.length(), &Exclusions::default())
        .iter()
        .map(|r| hex(&r.id))
        .collect();
    format!(
        "{:?} {:?} {owed:?}",
        chain.referents(),
        chain.open_proposals()
    )
}

#[test]
fn a_web_device_signs_nothing_in_the_chain() {
    let (mut w, s) = scene();
    let acts = every_type(&s);
    assert_eq!(
        acts.iter().map(|(t, ..)| *t).collect::<Vec<_>>(),
        (1..=12).collect::<Vec<u8>>(),
        "every entry type of the chain, genesis and 2 to 12"
    );
    let mut entries = Vec::new();
    for (wire_type, pc, phone, action) in acts {
        assert_eq!(action.wire_type(), wire_type);
        // The control: the same act, signed by the phone of that account, stands (genesis never does,
        // it is only ever the first entry).
        if wire_type != 1 {
            w.chain
                .write(phone, &action)
                .unwrap_or_else(|e| panic!("type {wire_type} by a phone should stand: {e:?}"));
        }
        let before = standing(&w.chain);
        let entry = w.chain.sign_entry(pc, &action);
        let verdict = w.chain.push(&entry).unwrap();
        assert!(
            matches!(verdict, Verdict::Void(_)),
            "type {wire_type} signed by a web device must be void, got {verdict:?}"
        );
        assert_eq!(
            standing(&w.chain),
            before,
            "type {wire_type} changed the chain"
        );
        entries.push(entry);
    }
    // The journal names the verdicts: nothing a PC signed took effect.
    let voided = w
        .chain
        .verdicts()
        .iter()
        .filter(|v| **v != Verdict::Applied);
    assert_eq!(voided.count(), 12);
}

#[test]
fn a_pc_enters_by_type_12_and_by_no_other_road() {
    let root = keys();
    let mut w = World::new(&root);
    w.add(&root, "ana");
    let pc = keys();
    // The only road.
    w.act(
        &root,
        ChainAction::AddOwnWebDevice {
            device: pc_card("root", &pc),
        },
    );
    assert!(w.chain.in_post(&pc.id()));
    assert!(w.is_owed(&pc, &[]), "a PC is a reader like any device");
    let web = |account: &str| pc_card(account, &keys());
    // Type 4, add-referent and a strong add-device carrying a web card.
    assert_eq!(
        w.refused(
            &root,
            ChainAction::AddOwnDevice {
                device: web("root")
            }
        ),
        VoidReason::Device
    );
    assert_eq!(
        w.refused(
            &root,
            ChainAction::AddReferent {
                account: "cleo".into(),
                device: web("cleo")
            }
        ),
        VoidReason::Device
    );
    let strong_add = StrongAction::AddDevice {
        account: "ana".into(),
        device: web("ana"),
    };
    assert_eq!(
        w.refused(&root, ChainAction::Strong(strong_add.clone())),
        VoidReason::Device
    );
    // The same through a proposal and its approval: the approval is void.
    let mut w2 = World::new(&root);
    let ana_keys = w2.add(&root, "ana");
    let bob_keys = w2.add(&root, "bob");
    w2.confirm(&root, "ana");
    w2.confirm(&root, "bob");
    let proposal = w2.act(&ana_keys, ChainAction::Propose(strong_add));
    assert_eq!(
        w2.refused(&bob_keys, ChainAction::Approve { proposal }),
        VoidReason::Device
    );
    // A genesis carrying a web card.
    assert_eq!(
        Chain::write_genesis(
            DISPOSITIF,
            "T",
            true,
            "admin",
            "root",
            &keys(),
            PLATFORM_WEB
        ),
        Err(VssError::WouldBeVoid(VoidReason::Device))
    );
    // And type 12 admits nothing but a PC, for the signer's own account, once.
    let phone_card = card("root", &keys());
    assert_eq!(
        w.refused(&root, ChainAction::AddOwnWebDevice { device: phone_card }),
        VoidReason::Device
    );
    assert_eq!(
        w.refused(&root, ChainAction::AddOwnWebDevice { device: web("ana") }),
        VoidReason::Device,
        "the card consented to another account"
    );
    assert_eq!(
        w.refused(
            &root,
            ChainAction::AddOwnWebDevice {
                device: pc_card("root", &pc)
            }
        ),
        VoidReason::Device,
        "an id is never reused"
    );
}

#[test]
fn a_pc_is_no_spare_phone_and_can_be_removed_by_one() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let pc = add_pc(&mut w, &ana, "ana");
    // The only phone cannot go while a PC remains: the PC cannot govern, so nothing would be left to.
    assert_eq!(
        w.refused(&ana, ChainAction::RemoveOwnDevice { id: ana.id() }),
        VoidReason::Subject
    );
    // A second phone makes the first removable.
    let second = keys();
    w.act(
        &ana,
        ChainAction::AddOwnDevice {
            device: card("ana", &second),
        },
    );
    // The PC itself goes by an ordinary removal from a phone.
    w.act(&ana, ChainAction::RemoveOwnDevice { id: pc.id() });
    assert!(!w.chain.in_post(&pc.id()));
    assert!(!w.is_owed(&pc, &[]));
}

#[test]
fn a_core_that_does_not_know_a_type_stops_at_it_and_keeps_nothing() {
    // What every core released before type 12 does with it is what this core does with a type nobody
    // knows: `UpdateRequired` BEFORE any state changes, so an old phone stops at the PC's admission and
    // seals nothing to it. (The real thing, against the released tag, is in the decision page.)
    let (w, s) = scene();
    let before = (standing(&w.chain), w.chain.length());
    for unknown in [0u8, 13, 14, 255] {
        let mut entry = labelled_head(&w.chain, &s.root);
        entry.push(unknown);
        put_lp(&mut entry, &[]);
        let signature = s.root.sign(&entry);
        entry.extend_from_slice(&signature);
        let mut replay = w.chain.clone();
        assert_eq!(replay.push(&entry), Err(VssError::UpdateRequired));
        assert_eq!(
            (standing(&replay), replay.length()),
            before,
            "an entry of an unknown type kept something"
        );
    }
}

/// The start of an entry for the chain's next place, up to the type byte.
fn labelled_head(chain: &Chain, author: &VssKeys) -> Vec<u8> {
    let mut entry = labelled(super::chain::CHAIN_LABEL);
    entry.extend_from_slice(chain.dispositif());
    put_u32(&mut entry, chain.length());
    entry.extend_from_slice(&chain.head().hash);
    entry.extend_from_slice(&author.id());
    entry
}

/// The entries of the scenario the shared file holds: a PC admitted, every type signed by a PC, and
/// every other road a PC card might take.
fn scenario() -> World {
    let (mut w, s) = scene();
    let acts = every_type(&s);
    for (_, pc, _, action) in &acts {
        let entry = w.chain.sign_entry(pc, action);
        assert!(matches!(w.chain.push(&entry).unwrap(), Verdict::Void(_)));
        w.entries.push(entry);
    }
    let web = pc_card("root", &keys());
    for (author, action) in [
        (
            &s.root,
            ChainAction::AddOwnDevice {
                device: web.clone(),
            },
        ),
        (
            &s.root,
            ChainAction::AddReferent {
                account: "cleo".into(),
                device: pc_card("cleo", &keys()),
            },
        ),
        (
            &s.root,
            ChainAction::Strong(StrongAction::AddDevice {
                account: "ana".into(),
                device: pc_card("ana", &keys()),
            }),
        ),
        (
            &s.root,
            ChainAction::AddOwnWebDevice {
                device: card("root", &keys()),
            },
        ),
        (
            &s.root,
            ChainAction::AddOwnWebDevice {
                device: pc_card("ana", &keys()),
            },
        ),
    ] {
        let entry = w.chain.sign_entry(author, &action);
        assert!(matches!(w.chain.push(&entry).unwrap(), Verdict::Void(_)));
        w.entries.push(entry);
    }
    // The same through a proposal (which stands) and its approval (which is void).
    let proposal = w.act(
        &s.root,
        ChainAction::Propose(StrongAction::AddDevice {
            account: "bob".into(),
            device: pc_card("bob", &keys()),
        }),
    );
    let entry = w
        .chain
        .sign_entry(&s.ana, &ChainAction::Approve { proposal });
    assert_eq!(
        w.chain.push(&entry).unwrap(),
        Verdict::Void(VoidReason::Device)
    );
    w.entries.push(entry);
    // The phone of a referent still governs after all that.
    w.act(&s.root, ChainAction::Strong(remove(&["ana"])));
    w
}

/// The lines the file holds besides the chain: the platform byte every copy of the rules must share, a
/// genesis carrying a web card (the server judges it alone, it opens no chain), and the devices of
/// `root` still in post by kind.
fn extra_lines(chain: &Chain) -> String {
    let web = keys();
    let genesis = Chain::empty(DISPOSITIF).sign_entry(
        &web,
        &ChainAction::Genesis {
            name: "T".into(),
            demonstration: true,
            creator: "admin".into(),
            root: "root".into(),
            device: pc_card("root", &web),
        },
    );
    let root = chain
        .referents()
        .into_iter()
        .find(|r| r.account == "root")
        .unwrap();
    let pcs = root.devices.iter().filter(|d| is_web(d)).count();
    format!(
        "const platform_web {PLATFORM_WEB}\ngenesis void:Device {}\nactive root {} {pcs}\n",
        hex(&genesis),
        root.devices.len() - pcs
    )
}

fn is_web(card: &DeviceCard) -> bool {
    card.platform == PLATFORM_WEB
}

/// A PC was admitted and a phone's own removal still reads: the verdicts the file holds are the rules'.
#[test]
fn the_shared_web_device_vectors_still_get_their_verdicts() {
    let text = std::fs::read_to_string(FILE).unwrap().replace("\r\n", "\n");
    let entries: Vec<Vec<u8>> = text
        .lines()
        .filter(|l| l.starts_with("chain "))
        .map(|l| unhex(l.split(' ').nth(2).unwrap()))
        .collect();
    let (again, chain) = chain_lines(&entries);
    let (base, extra) = text.split_at(text.find("const ").unwrap());
    assert_eq!(again, base, "a rule changed without a new label");
    // The platform byte is one number in three places (here, the server, the frontend wording): the file
    // carries it, and each copy asserts its own against it.
    assert!(extra.contains(&format!("const platform_web {PLATFORM_WEB}\n")));
    // A genesis carrying a web card opens nothing: void, whoever judges it.
    let genesis = extra
        .lines()
        .find_map(|l| l.strip_prefix("genesis void:Device "))
        .map(unhex)
        .unwrap();
    assert_eq!(
        Chain::empty(DISPOSITIF).push(&genesis).unwrap(),
        Verdict::Void(VoidReason::Device)
    );
    // The phones and the PCs in post count apart (the server's lifetime caps count them apart too).
    let root = chain
        .referents()
        .into_iter()
        .find(|r| r.account == "root")
        .unwrap();
    let pcs = root.devices.iter().filter(|d| is_web(d)).count();
    assert_eq!(
        extra
            .lines()
            .find(|l| l.starts_with("active root "))
            .unwrap(),
        format!("active root {} {pcs}", root.devices.len() - pcs)
    );
    assert!(
        text.lines()
            .any(|l| l.starts_with("chain applied ") && is_type_12(l)),
        "the file holds an admitted type 12"
    );
    assert_eq!(
        text.lines()
            .filter(|l| l.starts_with("chain void:"))
            .count(),
        18
    );
    assert!(chain.referents().iter().all(|r| r.account != "ana"));
}

fn is_type_12(line: &str) -> bool {
    let entry = unhex(line.split(' ').nth(2).unwrap());
    let body = &entry[..entry.len() - 64];
    // label (len-prefixed) + dispositif + u32 + hash + author, then the type.
    let at = labelled(super::chain::CHAIN_LABEL).len() + 16 + 4 + 32 + 32;
    body[at] == 12
}

#[test]
#[ignore = "rewrites the shared web device vectors"]
fn write() {
    let w = scenario();
    let (mut text, chain) = chain_lines(&w.entries);
    text.push_str(&extra_lines(&chain));
    std::fs::write(FILE, text).unwrap();
}
