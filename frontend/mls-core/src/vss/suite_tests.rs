//! The sealing suite: which ids are read, what is refused and how, and what it costs in bytes.

use super::VssError;
use super::chain::{Chain, DeviceCard};
use super::dossier::Dossier;
use super::keys::{KeyPlace, SEAL_BYTES, SEAL_SUITE, SEALING_KEY_BYTES, Secret32, random};
use super::referent::entry_scheme;
use super::tests::{Case, DISPOSITIF, World, card, keys};
use super::xwing;

const CLASSICAL_GENESIS: &str = include_str!("../../tests/fixtures/vss-classical-genesis.hex");
const CLASSICAL_OPEN: &str = include_str!("../../tests/fixtures/vss-classical-open.hex");
/// `ENTRY_MAX_BYTES` of `apps/social-service/src/vss/dto/vss.dto.ts`.
const SERVER_ENTRY_MAX_BYTES: usize = 512 * 1024;

fn bytes(text: &str) -> Vec<u8> {
    let text = text.trim();
    (0..text.len() / 2)
        .map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap())
        .collect()
}

fn place() -> KeyPlace<'static> {
    KeyPlace {
        log_label: b"test",
        dossier: &[0; 32],
        generation: 0,
    }
}

#[test]
fn a_seal_goes_round_and_only_to_its_reader_and_place() {
    let (reader, other) = (keys(), keys());
    let key: Secret32 = random().unwrap().into();
    let place = place();
    let sealed = place
        .seal(&reader.id(), &reader.sealing_public(), &key)
        .unwrap();
    assert_eq!(sealed[0], SEAL_SUITE);
    let commitment = place.commitment(&key);
    assert_eq!(*place.open(&reader, &commitment, &sealed).unwrap(), *key);
    assert_eq!(
        place.open(&other, &commitment, &sealed).err(),
        Some(VssError::SealFault)
    );
    let elsewhere = KeyPlace {
        generation: 1,
        ..place
    };
    assert_eq!(
        elsewhere.open(&reader, &commitment, &sealed).err(),
        Some(VssError::SealFault)
    );
    for at in [1, 1 + xwing::CIPHERTEXT_BYTES, SEAL_BYTES - 1] {
        let mut bad = sealed;
        bad[at] ^= 1;
        assert_eq!(
            place.open(&reader, &commitment, &bad).err(),
            Some(VssError::SealFault)
        );
    }
}

#[test]
fn a_seal_of_another_suite_is_refused_by_its_id() {
    let reader = keys();
    let key: Secret32 = random().unwrap().into();
    let place = place();
    let mut sealed = place
        .seal(&reader.id(), &reader.sealing_public(), &key)
        .unwrap();
    for id in [0, SEAL_SUITE + 1, 0xff] {
        sealed[0] = id;
        assert_eq!(
            place.open(&reader, &place.commitment(&key), &sealed).err(),
            Some(VssError::UnknownSuite)
        );
    }
}

/// A card whose key names a suite this build does not know stops the reading: it is not a void entry
/// that a newer build would judge otherwise.
#[test]
fn a_card_of_another_suite_is_refused_by_its_id() {
    let card = card("ana", &keys());
    let mut bytes = card.to_bytes();
    assert_eq!(bytes.len(), 32 + SEALING_KEY_BYTES + 1 + 64);
    assert_eq!(bytes[32], SEAL_SUITE);
    assert!(DeviceCard::from_bytes(&bytes).is_ok());
    bytes[32] = SEAL_SUITE + 1;
    assert_eq!(
        DeviceCard::from_bytes(&bytes).err(),
        Some(VssError::UnknownSuite)
    );
}

/// A classical referent set has no hybrid key: nothing is sealed to it, and the refusal says so.
#[test]
fn a_classical_chain_is_refused_and_nothing_is_sealed_to_it() {
    let genesis = bytes(CLASSICAL_GENESIS);
    // The genesis of the v1 vectors: its dispositif is the tests' own.
    assert_eq!(
        Chain::replay(DISPOSITIF, std::slice::from_ref(&genesis)).err(),
        Some(VssError::RetiredFormat)
    );
    assert_eq!(VssError::RetiredFormat.code(), "retired-format");
}

#[test]
fn a_classical_dossier_entry_is_refused() {
    let world = World::new(&keys());
    let entry = bytes(CLASSICAL_OPEN);
    let mut dossier = Dossier::empty(&world.chain, [0; 32]);
    assert_eq!(
        dossier.push(&world.chain, &entry).err(),
        Some(VssError::RetiredFormat)
    );
}

#[test]
fn the_sizes_fit_the_server_s_entry_ceiling() {
    assert_eq!(SEAL_BYTES, 1169);
    assert_eq!(SEALING_KEY_BYTES, 1217);
    let root = keys();
    let mut world = World::new(&root);
    for i in 0..19 {
        world.add(&root, &format!("referent{i}"));
    }
    // A report sealed to twenty referent devices and its author.
    let case = Case::open(&world, &[]);
    let open = case.entries[0].len();
    assert!(open > 21 * SEAL_BYTES && open < 30 * 1024, "{open}");
    // A new code hands over every generation: far more than a dossier's removals make.
    let mut rotated = Case::open(&world, &[]);
    for _ in 0..100 {
        rotated.rekey(&world, &root);
    }
    let new = super::tests::code();
    let entry = rotated
        .dossier
        .write_rotation(&world.chain, &rotated.me.keys, &new)
        .unwrap();
    assert!(entry.len() < SERVER_ENTRY_MAX_BYTES, "{}", entry.len());
}

/// What a phone's wipe of a retired scheme reads: the scheme of a held entry, classical or not.
#[test]
fn an_entry_names_its_scheme_whatever_its_format() {
    assert_eq!(entry_scheme(&bytes(CLASSICAL_OPEN)), Some(DISPOSITIF));
    assert_eq!(entry_scheme(&[0; 10]), None);
}
