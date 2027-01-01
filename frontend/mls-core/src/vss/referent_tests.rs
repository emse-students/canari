//! The referent's side: keys from the stored secret, the memory of a log, the cards scanned face to
//! face, and a whole handover through the views the screens read.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::json;

use super::Verdict;
use super::VssError;
use super::chain::{Chain, ChainAction};
use super::dossier::Dossier;
use super::dossier::identity_bytes;
use super::referent::{
    card_bytes, chain_action, chain_view, device_keys, dossier_view, dossier_write, identity_key,
    pack, read_card, reconcile, unpack,
};
use super::tests::{Case, DISPOSITIF, PHONE, World, keys};
use crate::graine_signature::{new_session_keypair, sign_with_session_key};

#[test]
fn a_stored_secret_gives_the_same_device_every_time() {
    let secret = [5u8; 32];
    let a = device_keys(&secret).unwrap();
    let b = device_keys(&secret).unwrap();
    assert_eq!(a.id(), b.id());
    assert_eq!(a.sealing_public(), b.sealing_public());
    assert_ne!(device_keys(&[6u8; 32]).unwrap().id(), a.id());
}

#[test]
fn a_held_log_is_never_shortened_nor_replaced() {
    let (a, b, c) = (vec![1u8], vec![2u8], vec![3u8]);
    let held = vec![a.clone(), b.clone()];
    let longer = reconcile(&held, &[a.clone(), b.clone(), c.clone()]).unwrap();
    assert_eq!(longer.entries.len(), 3);
    assert!(longer.give_back.is_empty());
    let restored = reconcile(&held, std::slice::from_ref(&a)).unwrap();
    assert_eq!(restored.entries, held);
    assert_eq!(restored.give_back, vec![b.clone()]);
    assert_eq!(reconcile(&held, &[a, c]), Err(VssError::Diverged));
    assert_eq!(unpack(&pack(&held)).unwrap(), held);
    assert_eq!(unpack(&[0, 0, 0, 9, 1]), Err(VssError::Malformed));
}

#[test]
fn a_card_names_the_account_its_device_accepted() {
    let device = keys();
    let bytes = card_bytes(&DISPOSITIF, "newcomer", &device, PHONE);
    let (account, card) = read_card(&DISPOSITIF, &bytes).unwrap();
    assert_eq!((account.as_str(), card.id), ("newcomer", device.id()));
    // The same card relabelled for another account, or shown in another scheme, is refused.
    let mut other = card_bytes(&DISPOSITIF, "intruder", &device, PHONE);
    let tail = bytes.len() - 129;
    other.truncate(other.len() - 129);
    other.extend_from_slice(&bytes[tail..]);
    assert_eq!(read_card(&DISPOSITIF, &other), Err(VssError::Refused));
    assert_eq!(read_card(&[1; 16], &bytes), Err(VssError::Refused));
}

#[test]
fn a_coopted_referent_is_handed_the_whole_dossier_through_the_screens() {
    let root = keys();
    let mut world = World::new(&root);
    let mut case = Case::open(&world, &[]);

    // The newcomer's screen shows a card; the root scans it and coopts them.
    let newcomer = keys();
    let shown = STANDARD.encode(card_bytes(&DISPOSITIF, "newcomer", &newcomer, PHONE));
    let action = chain_action(
        &world.chain,
        &json!({ "kind": "add-referent", "card": shown }),
    )
    .unwrap();
    world.act(&root, action);

    let team = chain_view(&world.chain, &root.id());
    assert_eq!(team["me"]["account"], "root");
    assert_eq!(team["referents"][1]["account"], "newcomer");
    assert_eq!(team["referents"][0]["coopted"], json!(["newcomer"]));
    assert_eq!(team["journal"][1]["action"]["kind"], "add-referent");
    assert_eq!(team["journal"][1]["account"], "root");

    // The root reads the report and owes the newcomer the past.
    let seen = dossier_view(&world.chain, &case.dossier, &root);
    assert_eq!(seen["texts"][0]["text"], "the report");
    let owed = seen["admissions"][0]["device"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(seen["admissions"][0]["account"], "newcomer");
    let admit = dossier_write(
        &world.chain,
        &case.dossier,
        &root,
        &json!({ "kind": "admit", "device": owed }),
    )
    .unwrap();
    case.push(&world, admit);

    let theirs = dossier_view(&world.chain, &case.dossier, &newcomer);
    assert_eq!(theirs["texts"][0]["text"], "the report");
    assert_eq!(theirs["holdsKey"], true);
    assert_eq!(theirs["arrivals"][0]["account"], "newcomer");
    assert!(
        dossier_view(&world.chain, &case.dossier, &root)["admissions"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    // The newcomer answers; the root reads it.
    let message = dossier_write(
        &world.chain,
        &case.dossier,
        &newcomer,
        &json!({ "kind": "message", "text": "bien reçu" }),
    )
    .unwrap();
    case.push(&world, message);
    let replayed = Dossier::replay(&world.chain, *case.dossier.id(), &case.entries).unwrap();
    let texts = dossier_view(&world.chain, &replayed, &root)["texts"].clone();
    assert_eq!(texts[1]["text"], "bien reçu");
    assert_eq!(texts[1]["account"], "newcomer");
}

#[test]
fn a_departure_asks_for_a_new_key_before_anything_more_is_written() {
    let root = keys();
    let mut world = World::new(&root);
    let colleague = world.add(&root, "colleague");
    let mut case = Case::open(&world, &[]);
    world.act(&colleague, ChainAction::Leave);

    let seen = dossier_view(&world.chain, &case.dossier, &root);
    assert_eq!(seen["needsRekey"], true);
    let refused = dossier_write(
        &world.chain,
        &case.dossier,
        &root,
        &json!({ "kind": "message", "text": "x" }),
    );
    assert_eq!(refused, Err(VssError::RekeyFirst));
    let rekey = dossier_write(
        &world.chain,
        &case.dossier,
        &root,
        &json!({ "kind": "rekey" }),
    )
    .unwrap();
    case.push(&world, rekey);
    assert_eq!(
        dossier_view(&world.chain, &case.dossier, &root)["needsRekey"],
        false
    );
}

#[test]
fn a_proposal_is_offered_until_it_is_carried_or_overtaken() {
    let root = keys();
    let mut world = World::new(&root);
    let a = world.add(&root, "alice");
    let b = world.add(&root, "bob");
    let c = world.add(&a, "carol");
    world.confirm(&root, "alice");
    world.confirm(&root, "bob");
    let propose = chain_action(
        &world.chain,
        &json!({ "kind": "propose", "act": { "kind": "remove-referents", "accounts": ["carol"] } }),
    )
    .unwrap();
    world.act(&a, propose);
    let view = chain_view(&world.chain, &b.id());
    let hash = view["proposals"][0]["hash"].as_str().unwrap().to_string();
    assert_eq!(view["proposals"][0]["proposer"], "alice");
    assert_eq!(view["referents"][1]["coopted"], json!(["carol"]));
    let approve = chain_action(
        &world.chain,
        &json!({ "kind": "approve", "proposal": hash }),
    )
    .unwrap();
    world.act(&b, approve);
    let after = chain_view(&world.chain, &b.id());
    assert!(after["proposals"].as_array().unwrap().is_empty());
    assert!(!world.chain.in_post(&c.id()));
}

#[test]
fn the_genesis_is_journaled_under_the_root() {
    let root = keys();
    let genesis =
        Chain::write_genesis(DISPOSITIF, "Test", true, "admin", "root", &root, PHONE).unwrap();
    let chain = Chain::replay(DISPOSITIF, &[genesis]).unwrap();
    let view = chain_view(&chain, &root.id());
    assert_eq!(view["journal"][0]["account"], "root");
    assert_eq!(view["journal"][0]["action"]["kind"], "genesis");
    assert_eq!(view["root"], "root");
}

#[test]
fn a_phone_proposed_for_a_colleague_is_approved_only_on_its_own_scan() {
    let root = keys();
    let mut world = World::new(&root);
    let mallory = world.add(&root, "mallory");
    let carol = world.add(&root, "carol");
    world.add(&root, "bob");
    world.confirm(&root, "mallory");
    world.confirm(&root, "carol");
    // Mallory makes a card naming Bob for a phone of her own, and proposes it.
    let forged = keys();
    let card = STANDARD.encode(card_bytes(&DISPOSITIF, "bob", &forged, PHONE));
    let propose = chain_action(
        &world.chain,
        &json!({ "kind": "propose", "act": { "kind": "add-device", "card": card.clone() } }),
    )
    .unwrap();
    world.act(&mallory, propose);
    let hash = chain_view(&world.chain, &carol.id())["proposals"][0]["hash"]
        .as_str()
        .unwrap()
        .to_string();
    // Carol cannot approve on the label alone, nor on another phone's card.
    let bare = json!({ "kind": "approve", "proposal": hash });
    assert_eq!(chain_action(&world.chain, &bare), Err(VssError::Malformed));
    let other = STANDARD.encode(card_bytes(&DISPOSITIF, "bob", &keys(), PHONE));
    let wrong = json!({ "kind": "approve", "proposal": hash, "card": other });
    assert_eq!(chain_action(&world.chain, &wrong), Err(VssError::Refused));
    // Scanning the very phone proposed signs it.
    let scanned = json!({ "kind": "approve", "proposal": hash, "card": card });
    world.act(&carol, chain_action(&world.chain, &scanned).unwrap());
    assert!(world.chain.in_post(&forged.id()));
}

#[test]
fn an_unsigned_entry_names_nobody_in_the_journal() {
    let root = keys();
    let mut world = World::new(&root);
    let alice = world.add(&root, "alice");
    world.add(&root, "bob");
    world.confirm(&root, "alice");
    let mut entry = world
        .chain
        .write(
            &alice,
            &chain_action(
                &world.chain,
                &json!({ "kind": "propose", "act": { "kind": "remove-referents", "accounts": ["bob"] } }),
            )
            .unwrap(),
        )
        .unwrap();
    *entry.last_mut().unwrap() ^= 1;
    assert!(matches!(
        world.chain.push(&entry).unwrap(),
        Verdict::Void(_)
    ));
    let view = chain_view(&world.chain, &root.id());
    let last = view["journal"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["account"], serde_json::Value::Null);
    assert_eq!(last["action"], serde_json::Value::Null);
    assert_eq!(last["void"], "signature");
}

#[test]
fn an_identity_is_checked_against_the_published_keys_of_the_report_it_names() {
    let root = keys();
    let world = World::new(&root);
    let case = Case::open(&world, &[]);
    let device = new_session_keypair().unwrap();
    let stranger = new_session_keypair().unwrap();
    let claim = identity_bytes(&DISPOSITIF, &case.me.keys.id(), "ana", "phone");
    assert_eq!(
        case.dossier.identity_claim("ana", "phone"),
        Some(claim.clone())
    );
    let signature = sign_with_session_key(&device.secret, &claim).unwrap();

    let published = vec![stranger.public.clone(), device.public.clone()];
    let found = identity_key(&case.dossier, "ana", "phone", &signature, &published).unwrap();
    assert_eq!(found, Some(device.public.as_slice()));
    // Another account, another device, another key: nothing verifies.
    for (account, device_id, keys) in [
        ("bob", "phone", published.clone()),
        ("ana", "tablet", published.clone()),
        ("ana", "phone", vec![stranger.public.clone()]),
        ("ana", "phone", vec![]),
    ] {
        let found = identity_key(&case.dossier, account, device_id, &signature, &keys).unwrap();
        assert_eq!(found, None, "{account} {device_id}");
    }
}

#[test]
fn the_notes_screen_writes_reads_and_asks_for_a_new_key_after_an_exclusion() {
    use super::notes::Notes;
    use super::referent::{notes_view, notes_write};
    let root = keys();
    let mut world = World::new(&root);
    let ana = world.add(&root, "ana");
    let mut case = Case::open(&world, &[]);
    let mut notes = Notes::empty(&world.chain, &case.dossier);
    let seen = notes_view(&world.chain, &case.dossier, &notes, &root);
    assert_eq!(seen["open"], false);
    assert_eq!(seen["holdsKey"], false);

    let note = json!({ "kind": "message", "text": "tag" });
    let entry = notes_write(&world.chain, &case.dossier, &notes, &ana, &note).unwrap();
    notes.push(&world.chain, &case.dossier, &entry).unwrap();
    let seen = notes_view(&world.chain, &case.dossier, &notes, &root);
    assert_eq!(seen["texts"][0]["text"], "tag");
    assert_eq!(seen["texts"][0]["account"], "ana");

    case.exclude(&world, "ana");
    let seen = notes_view(&world.chain, &case.dossier, &notes, &root);
    assert_eq!(seen["needsRekey"], true);
    let refused = notes_write(&world.chain, &case.dossier, &notes, &root, &note);
    assert_eq!(refused, Err(VssError::RekeyFirst));
    let rekey = json!({ "kind": "rekey" });
    let entry = notes_write(&world.chain, &case.dossier, &notes, &root, &rekey).unwrap();
    notes.push(&world.chain, &case.dossier, &entry).unwrap();
    assert_eq!(
        notes_view(&world.chain, &case.dossier, &notes, &ana)["holdsKey"],
        false
    );
}

/// The vector both builds read: `tests/fixtures/vss-referent-device.json`.
const DEVICE_VECTOR: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/vss-referent-device.json"
);

#[test]
fn one_device_secret_gives_the_frozen_ids_and_card_on_every_build() {
    let vector: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(DEVICE_VECTOR).unwrap()).unwrap();
    let text = |name: &str| vector[name].as_str().unwrap().to_string();
    let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let secret: [u8; 32] = super::referent::unhex(&text("secret")).unwrap();
    let dispositif: [u8; 16] = super::referent::unhex(&text("dispositif")).unwrap();
    let keys = device_keys(&secret).unwrap();
    assert_eq!(hex(&keys.id()), text("id"));
    assert_eq!(hex(&keys.sealing_public()), text("sealingKey"));
    let platform = u8::try_from(vector["platform"].as_u64().unwrap()).unwrap();
    assert_eq!(platform, super::chain::PLATFORM_WEB);
    let card = card_bytes(&dispositif, &text("account"), &keys, platform);
    assert_eq!(hex(&card), text("card"));
    // The card is a real one: it reads back, consenting to this account in this scheme.
    assert!(read_card(&dispositif, &card).is_ok());
}
