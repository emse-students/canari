//! The pairing gesture (`pairing.rs`): tests 2 and 6 of `docs/wiki/protocols/vss-referent-pc-slices.md`.

use super::VssError;
use super::chain::{Chain, ChainAction, DeviceCard, Head, PLATFORM_WEB};
use super::pairing::{
    Pairing, SECRET_BYTES, accept_anchor, address, open_anchor, pc_qr_text, read_pc_offer,
    seal_anchor,
};
use super::tests::{DISPOSITIF, World, card, keys};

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
    // the PC's own id is admitted: accepted, also when the served chain is longer than the anchor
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
    // a plain card, and a PC card with junk around it
    let plain = {
        let mut b = Vec::new();
        super::codec::put_lp(&mut b, b"root");
        b.extend_from_slice(&card("root", &keys()).to_bytes());
        format!("canari-vss-card:{}", b.len())
    };
    assert!(read_pc_offer(&plain, "root", &serves_all).is_err());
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
