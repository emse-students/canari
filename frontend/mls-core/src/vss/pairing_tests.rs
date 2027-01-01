//! The pairing gesture (`pairing.rs`): tests 2 and 6 of `docs/wiki/protocols/vss-referent-pc-slices.md`.

use super::VssError;
use super::chain::{Chain, ChainAction, DeviceCard, Head, PLATFORM_WEB};
use super::pairing::{
    Pairing, SECRET_BYTES, accept_anchor, address, choose_anchor, derive, open_anchor, pc_qr_text,
    read_pc_offer, seal_anchor, seal_with_nonce,
};
use super::tests::{DISPOSITIF, World, keys};

const S: [u8; SECRET_BYTES] = [5; SECRET_BYTES];

fn pc_card(account: &str, k: &super::keys::VssKeys) -> DeviceCard {
    DeviceCard::new(&DISPOSITIF, account, k, PLATFORM_WEB)
}

/// A team where `root`'s phone admitted a PC; returns the world, the PC keys.
fn paired() -> (World, super::keys::VssKeys) {
    let root = keys();
    let mut w = World::new(&root);
    let pc = keys();
    w.act(
        &root,
        ChainAction::AddOwnWebDevice {
            device: pc_card("root", &pc),
        },
    );
    (w, pc)
}

fn pairing<'a>(pc: &'a [u8; 32], account: &'a str) -> Pairing<'a> {
    Pairing {
        dispositif: &DISPOSITIF,
        pc,
        account,
    }
}

fn serves_all(_: &[u8; 16]) -> bool {
    true
}

#[test]
fn the_address_and_the_key_come_from_s_alone_and_differ() {
    let a = address(&S).unwrap();
    assert_eq!(a, address(&S).unwrap());
    assert_ne!(a, address(&[6; SECRET_BYTES]).unwrap());
    // A frozen value: a change of the derivation is a new label, never an edit.
    let hex: String = a.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(
        hex,
        "f1ed73e12a9a485c660e6c73d6a14671afce880761f4b2de17e7c0bfd50360fe"
    );
}

#[test]
fn an_anchor_opens_only_for_its_secret_and_its_place() {
    let (w, pc) = paired();
    let id = pc.id();
    let head = w.chain.head();
    let msg = seal_anchor(&S, &pairing(&id, "root"), &head).unwrap();
    assert_eq!(open_anchor(&S, &pairing(&id, "root"), &msg).unwrap(), head);
    // another s, another account, another device, another dispositif: refused
    assert_eq!(
        open_anchor(&[6; SECRET_BYTES], &pairing(&id, "root"), &msg),
        Err(VssError::Refused)
    );
    assert_eq!(
        open_anchor(&S, &pairing(&id, "ana"), &msg),
        Err(VssError::Refused)
    );
    assert_eq!(
        open_anchor(&S, &pairing(&[1; 32], "root"), &msg),
        Err(VssError::Refused)
    );
    let other = Pairing {
        dispositif: &[8; 16],
        pc: &id,
        account: "root",
    };
    assert_eq!(open_anchor(&S, &other, &msg), Err(VssError::Refused));
    // every byte altered: refused, never a different head
    for i in 0..msg.len() {
        let mut bad = msg.clone();
        bad[i] ^= 1;
        assert_eq!(
            open_anchor(&S, &pairing(&id, "root"), &bad),
            Err(VssError::Refused),
            "byte {i}"
        );
    }
    assert_eq!(
        open_anchor(&S, &pairing(&id, "root"), &msg[1..]),
        Err(VssError::Malformed)
    );
}

#[test]
fn two_heads_never_share_a_nonce() {
    let (w, pc) = paired();
    let id = pc.id();
    let head = w.chain.head();
    let a = seal_anchor(&S, &pairing(&id, "root"), &head).unwrap();
    let b = seal_anchor(&S, &pairing(&id, "root"), &head).unwrap();
    assert_ne!(a[..12], b[..12]);
}

#[test]
fn a_chain_that_does_not_admit_the_pc_is_not_an_anchor() {
    let (w, pc) = paired();
    let head = w.chain.head();
    accept_anchor(DISPOSITIF, &w.entries, &head, &pc.id()).unwrap();
    // another device: refused
    assert_eq!(
        accept_anchor(DISPOSITIF, &w.entries, &head, &keys().id()),
        Err(VssError::Refused)
    );
    // an anchor before the admission (length 1: only the genesis): refused
    let early = Chain::replay(DISPOSITIF, &w.entries[..1]).unwrap().head();
    assert_eq!(
        accept_anchor(DISPOSITIF, &w.entries, &early, &pc.id()),
        Err(VssError::Refused)
    );
}

#[test]
fn an_anchor_the_served_chain_does_not_hold_is_refused() {
    let (w, pc) = paired();
    let head = w.chain.head();
    let forged = Head {
        length: head.length,
        hash: [3; 32],
    };
    assert_eq!(
        accept_anchor(DISPOSITIF, &w.entries, &forged, &pc.id()),
        Err(VssError::Refused)
    );
    let beyond = Head {
        length: head.length + 1,
        hash: head.hash,
    };
    assert_eq!(
        accept_anchor(DISPOSITIF, &w.entries, &beyond, &pc.id()),
        Err(VssError::Refused)
    );
    let zero = Head {
        length: 0,
        hash: [0; 32],
    };
    assert_eq!(
        accept_anchor(DISPOSITIF, &w.entries, &zero, &pc.id()),
        Err(VssError::Refused)
    );
}

fn qr(account: &str, platform: u8, dispositif: [u8; 16]) -> String {
    let k = keys();
    let c = DeviceCard::new(&dispositif, account, &k, platform);
    let mut bytes = Vec::new();
    super::codec::put_lp(&mut bytes, account.as_bytes());
    bytes.extend_from_slice(&c.to_bytes());
    pc_qr_text(&dispositif, &bytes, &S)
}

#[test]
fn the_phone_reads_a_pc_card_of_its_own_account_and_nothing_else() {
    let text = qr("root", PLATFORM_WEB, DISPOSITIF);
    let offer = read_pc_offer(&text, "root", &serves_all).unwrap();
    assert_eq!(offer.account, "root");
    assert_eq!(offer.card.platform, PLATFORM_WEB);
    assert_eq!(*offer.secret, S);
    // another account
    assert_eq!(
        read_pc_offer(&text, "ana", &serves_all).err(),
        Some(VssError::Refused)
    );
    // a platform that is not web (a phone's card in a PC's QR)
    assert_eq!(
        read_pc_offer(&qr("root", 1, DISPOSITIF), "root", &serves_all).err(),
        Some(VssError::Refused)
    );
    // a dispositif the phone does not serve
    assert_eq!(
        read_pc_offer(&text, "root", &|_| false).err(),
        Some(VssError::Refused)
    );
    // a real plain card text (what the cooptation screen shows) with the PC shape around it: it reaches
    // the PREFIX check and dies there, never being read as a PC card
    let plain = text.replacen("pccard", "card", 1);
    assert_eq!(
        read_pc_offer(&plain, "root", &serves_all).err(),
        Some(VssError::Malformed)
    );
    assert!(read_pc_offer(&format!("{text}:x"), "root", &serves_all).is_err());
    assert!(read_pc_offer(&text.replace("pccard", "card"), "root", &serves_all).is_err());
    // a card whose device did not consent to this dispositif
    let other = DeviceCard::new(&[9; 16], "root", &keys(), PLATFORM_WEB);
    let mut bytes = Vec::new();
    super::codec::put_lp(&mut bytes, b"root");
    bytes.extend_from_slice(&other.to_bytes());
    let wrong = pc_qr_text(&DISPOSITIF, &bytes, &S);
    assert_eq!(
        read_pc_offer(&wrong, "root", &serves_all).err(),
        Some(VssError::Refused)
    );
}

#[test]
fn the_key_is_not_the_address() {
    // The server sees the address. A key equal to it (or derivable from it) would let the server open and
    // forge every anchor. Seal and open share `derive`, so only a frozen vector or this check catches it.
    let a = address(&S).unwrap();
    let key = derive(&S, b"key").unwrap();
    assert_ne!(a, *key);
    assert_eq!(
        hex_of(&*key),
        "a2d5f67d86eb5ff7dfdac0862df3b97d1835feff494031e94d17db0a7365ce02"
    );
}

fn hex_of(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// A frozen anchor: hard-coded s, account, PC id, dispositif, nonce and ciphertext that `open_anchor`
/// must open on every build. A change of the key, the AAD or the body layout is a new label.
#[test]
fn a_frozen_anchor_opens() {
    let pc = [4u8; 32];
    let head = Head {
        length: 3,
        hash: [2; 32],
    };
    let sealed = seal_with_nonce(&S, &pairing(&pc, "root"), &head, [1; 12]).unwrap();
    assert_eq!(
        hex_of(&sealed),
        "010101010101010101010101b73470441e50de2f589d0bb4a8c7e864c3b415f936a33b11d21f95f63f8afd54cb07a10b1d8d98be0bf9e7866dcc526ea43bd140"
    );
    let frozen = unhex_vec(
        "010101010101010101010101b73470441e50de2f589d0bb4a8c7e864c3b415f936a33b11d21f95f63f8afd54cb07a10b1d8d98be0bf9e7866dcc526ea43bd140",
    );
    assert_eq!(
        open_anchor(&S, &pairing(&pc, "root"), &frozen).unwrap(),
        head
    );
}

fn unhex_vec(t: &str) -> Vec<u8> {
    (0..t.len() / 2)
        .map(|i| u8::from_str_radix(&t[2 * i..2 * i + 2], 16).unwrap())
        .collect()
}

#[test]
fn a_removal_after_the_anchor_is_not_judged_here() {
    // The PC is admitted, the anchor is taken at that head, and a phone removes the PC afterwards. The
    // anchor still stands AT its head (it grants no keys; the caller's full replay sees the removal).
    let root = keys();
    let mut w = World::new(&root);
    let pc = keys();
    w.act(
        &root,
        ChainAction::AddOwnWebDevice {
            device: pc_card("root", &pc),
        },
    );
    let head = w.chain.head();
    w.act(&root, ChainAction::RemoveOwnDevice { id: pc.id() });
    assert!(!w.chain.in_post(&pc.id()));
    accept_anchor(DISPOSITIF, &w.entries, &head, &pc.id()).unwrap();
    // a head at the removal itself, or after: the PC is no longer admitted there
    assert_eq!(
        accept_anchor(DISPOSITIF, &w.entries, &w.chain.head(), &pc.id()),
        Err(VssError::Refused)
    );
}

#[test]
fn a_qr_value_has_one_spelling() {
    let text = qr("root", PLATFORM_WEB, DISPOSITIF);
    let fields: Vec<&str> = text.split(':').collect();
    let with = |i: usize, v: String| {
        let mut f = fields.clone();
        f[i] = &v;
        f.join(":")
    };
    for bad_s in [
        "05".repeat(15),
        "05".repeat(17),
        format!("{}zz", "05".repeat(15)),
        format!("+f{}", "05".repeat(15)),
        "05".repeat(16).to_uppercase().replace("05", "0A"),
    ] {
        assert_eq!(
            read_pc_offer(&with(3, bad_s.clone()), "root", &serves_all).err(),
            Some(VssError::Malformed),
            "s {bad_s}"
        );
    }
    for bad_d in [
        "07".repeat(15),
        format!("+7{}", "07".repeat(15)),
        format!("zz{}", "07".repeat(15)),
        "0A".repeat(16),
    ] {
        assert_eq!(
            read_pc_offer(&with(1, bad_d.clone()), "root", &serves_all).err(),
            Some(VssError::Malformed),
            "dispositif {bad_d}"
        );
    }
}

#[test]
fn the_pc_takes_the_longest_believed_head_and_skips_the_rest() {
    let root = keys();
    let mut w = World::new(&root);
    let pc = keys();
    w.act(
        &root,
        ChainAction::AddOwnWebDevice {
            device: pc_card("root", &pc),
        },
    );
    let admitted = w.chain.head();
    // a later, believed head: the phone did something else after admitting the PC
    w.act(&root, ChainAction::PublishForm { hash: [3; 32] });
    let id = pc.id();
    let p = pairing(&id, "root");
    let early = seal_anchor(&S, &p, &admitted).unwrap();
    let late = seal_anchor(&S, &p, &w.chain.head()).unwrap();
    // a message of a stranger (another secret) and an anchor the chain does not hold
    let stranger = seal_anchor(&[9; SECRET_BYTES], &p, &admitted).unwrap();
    let phantom = seal_anchor(
        &S,
        &p,
        &Head {
            length: 2,
            hash: [7; 32],
        },
    )
    .unwrap();
    let served = [phantom, stranger, early.clone(), late];
    let got = choose_anchor(&S, &p, &w.entries, &served).unwrap();
    assert_eq!(got, w.chain.head());
    // order does not matter: the server picks it
    let reversed: Vec<Vec<u8>> = served.iter().rev().cloned().collect();
    assert_eq!(choose_anchor(&S, &p, &w.entries, &reversed).unwrap(), got);
    // only unbelieved messages: the PC keeps nothing
    assert_eq!(
        choose_anchor(&S, &p, &w.entries, &served[..2]),
        Err(VssError::Refused)
    );
    assert_eq!(
        choose_anchor(&S, &p, &w.entries, &[]),
        Err(VssError::Refused)
    );
}

#[test]
fn a_phone_signs_a_pc_card_as_type_12_and_nothing_else_does() {
    use super::referent::chain_action;
    use base64::Engine;
    let root = keys();
    let w = World::new(&root);
    let pc = keys();
    let card = |platform: u8| {
        let bytes = super::referent::card_bytes(&DISPOSITIF, "root", &pc, platform);
        serde_json::json!({
            "kind": "add-own-web-device",
            "card": base64::engine::general_purpose::STANDARD.encode(bytes),
        })
    };
    let action = chain_action(&w.chain, &card(PLATFORM_WEB)).unwrap();
    assert!(matches!(action, ChainAction::AddOwnWebDevice { .. }));
    // the same request kind carrying a phone card is built, then refused by the chain's own rule
    let phone = chain_action(&w.chain, &card(1)).unwrap();
    w.refused(&root, phone);
}

#[test]
fn a_plain_add_own_device_refuses_a_web_card() {
    use super::referent::chain_action;
    use base64::Engine;
    let root = keys();
    let w = World::new(&root);
    let pc = keys();
    let bytes = super::referent::card_bytes(&DISPOSITIF, "root", &pc, PLATFORM_WEB);
    let request = serde_json::json!({
        "kind": "add-own-device",
        "card": base64::engine::general_purpose::STANDARD.encode(bytes),
    });
    // The web card is built into the plain act, and the chain's own rule voids it: a PC is admitted by type 12 only.
    let action = chain_action(&w.chain, &request).unwrap();
    w.refused(&root, action);
}

const FIXTURE: &str = "tests/fixtures/vss-pairing-anchor.json";

/// The frozen team, PC and anchor the web test also reads: deterministic keys, a fixed nonce.
fn fixture_json() -> serde_json::Value {
    use super::referent::device_keys;
    use base64::Engine;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let root = device_keys(&[1; 32]).unwrap();
    let pc = device_keys(&[2; 32]).unwrap();
    let mut w = World::new(&root);
    w.act(
        &root,
        ChainAction::AddOwnWebDevice {
            device: pc_card("root", &pc),
        },
    );
    let head = w.chain.head();
    let id = pc.id();
    let message = seal_with_nonce(&S, &pairing(&id, "root"), &head, [3; 12]).unwrap();
    serde_json::json!({
        "note": "A team with one PC admitted and the anchor a phone seals for it, under s = [5; 16]. Read by vss::pairing_tests and src/lib/vss/referent/pairing.wasm.test.ts. Frozen: regenerate with `cargo test --lib write_the_pairing_fixture -- --ignored` only with a label change.",
        "dispositif": hex_of(&DISPOSITIF),
        "account": "root",
        "pc": hex_of(&id),
        "secret": hex_of(&S),
        "entries": w.entries.iter().map(|e| b64(e)).collect::<Vec<_>>(),
        "messages": [b64(&message)],
        "head": { "length": head.length, "hash": hex_of(&head.hash) },
    })
}

#[test]
fn the_frozen_fixture_is_what_the_code_still_builds() {
    let frozen: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(FIXTURE).unwrap()).unwrap();
    let rebuilt = fixture_json();
    // The identities and the secret are deterministic; the signed entries carry a time, so only their
    // count and the anchor's length are compared here. The BYTES are pinned by the browser test
    // (`src/lib/vss/referent/pairing.wasm.test.ts`), which reads the frozen file and believes its anchor.
    for key in ["dispositif", "account", "pc", "secret"] {
        assert_eq!(rebuilt[key], frozen[key], "{key}");
    }
    assert_eq!(
        rebuilt["entries"].as_array().unwrap().len(),
        frozen["entries"].as_array().unwrap().len()
    );
    assert_eq!(rebuilt["head"]["length"], frozen["head"]["length"]);
}

#[test]
#[ignore = "writes the frozen fixture"]
fn write_the_pairing_fixture() {
    std::fs::write(
        FIXTURE,
        serde_json::to_string_pretty(&fixture_json()).unwrap() + "\n",
    )
    .unwrap();
}

#[test]
fn the_frozen_anchor_is_believed_and_the_arguments_do_not_commute() {
    use base64::Engine;
    let f: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(FIXTURE).unwrap()).unwrap();
    let list = |k: &str| -> Vec<Vec<u8>> {
        f[k].as_array()
            .unwrap()
            .iter()
            .map(|v| {
                base64::engine::general_purpose::STANDARD
                    .decode(v.as_str().unwrap())
                    .unwrap()
            })
            .collect()
    };
    let pc: [u8; 32] = unhex_vec(f["pc"].as_str().unwrap()).try_into().unwrap();
    let (entries, messages) = (list("entries"), list("messages"));
    let head = choose_anchor(&S, &pairing(&pc, "root"), &entries, &messages).unwrap();
    assert_eq!(head.length, f["head"]["length"].as_u64().unwrap() as u32);
    assert_eq!(hex_of(&head.hash), f["head"]["hash"].as_str().unwrap());
    // another account, another PC id, another secret: nothing is believed
    assert!(choose_anchor(&S, &pairing(&pc, "other"), &entries, &messages).is_err());
    assert!(choose_anchor(&S, &pairing(&[9; 32], "root"), &entries, &messages).is_err());
    assert!(
        choose_anchor(
            &[6; SECRET_BYTES],
            &pairing(&pc, "root"),
            &entries,
            &messages
        )
        .is_err()
    );
}
