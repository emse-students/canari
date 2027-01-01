//! The rules of `docs/wiki/protocols/vss-dossiers.md`, and every attack its two reviews described.

use std::collections::BTreeSet;
use std::rc::Rc;

use curve25519_dalek::{EdwardsPoint, Scalar, constants::ED25519_BASEPOINT_POINT};
use ed25519_dalek::SigningKey;
use openmls_rust_crypto::RustCrypto;
use openmls_traits::{crypto::OpenMlsCrypto, types::HashType};

use super::chain::{
    Chain, ChainAction, DeviceCard, Exclusions, Head, Pin, ReaderKey, StrongAction,
};
use super::codec::{Bytes32, sha256};
use super::dossier::{
    Access, Author, DOSSIER_LABEL, Dossier, DossierAction, History, NewGeneration, dossier_id,
    identity_bytes, rotation_bytes,
};
use super::keys::{DepositorSecrets, FollowUpCode, KeyPlace, SEAL_BYTES, VssKeys, random};
use super::{Verdict, VoidReason, VssError};

pub(super) const DISPOSITIF: [u8; 16] = [7; 16];
pub(super) const PHONE: u8 = 1;
pub(super) const FORM: Bytes32 = [9; 32];

pub(super) fn keys() -> VssKeys {
    VssKeys::generate().expect("keys")
}

/// Keys whose signing seed the test knows.
pub(super) fn keys_from(seed: [u8; 32]) -> VssKeys {
    VssKeys::from_secrets(seed.into(), random().unwrap().into()).unwrap()
}

/// A signature whose R is the neutral point: it satisfies the plain equation, so a lax verifier takes
/// it, and a strict one refuses it.
pub(super) fn lax_signature(seed: &[u8; 32], message: &[u8]) -> [u8; 64] {
    let key = SigningKey::from_bytes(seed);
    let r = EdwardsPoint::default().compress();
    let hashed = [r.as_bytes(), key.verifying_key().as_bytes(), message].concat();
    let hash = RustCrypto::default()
        .hash(HashType::Sha2_512, &hashed)
        .unwrap();
    let k = Scalar::from_bytes_mod_order_wide(&hash.as_slice().try_into().unwrap());
    let mut out = [0; 64];
    out[..32].copy_from_slice(r.as_bytes());
    out[32..].copy_from_slice((k * key.to_scalar()).as_bytes());
    out
}

/// A device whose public key is the neutral point: anybody signs anything for it, to a lax verifier.
pub(super) fn nobodys_card() -> DeviceCard {
    let mut consent = [0; 64];
    consent[..32].copy_from_slice(ED25519_BASEPOINT_POINT.compress().as_bytes());
    consent[32..].copy_from_slice(Scalar::ONE.as_bytes());
    DeviceCard {
        id: EdwardsPoint::default().compress().to_bytes(),
        seal_key: Box::new(keys().sealing_public()),
        platform: PHONE,
        consent,
    }
}

pub(super) fn code() -> DepositorSecrets {
    FollowUpCode::generate().unwrap().derive().unwrap()
}

pub(super) fn names(accounts: &[&str]) -> Exclusions {
    keeping(accounts, &[])
}

pub(super) fn keeping(accounts: &[&str], kept: &[&VssKeys]) -> Exclusions {
    Exclusions {
        accounts: accounts.iter().map(|a| a.to_string()).collect(),
        kept: kept.iter().map(|k| k.id()).collect(),
    }
}

pub(super) fn card(account: &str, keys: &VssKeys) -> DeviceCard {
    DeviceCard::new(&DISPOSITIF, account, keys, PHONE)
}

pub(super) fn remove(accounts: &[&str]) -> StrongAction {
    StrongAction::RemoveReferents {
        accounts: accounts.iter().map(|a| a.to_string()).collect(),
    }
}

pub(super) fn succeed(account: &str) -> StrongAction {
    StrongAction::SucceedRoot {
        account: account.into(),
    }
}

pub(super) fn phone_for(account: &str, keys: &VssKeys) -> StrongAction {
    StrongAction::AddDevice {
        account: account.into(),
        device: card(account, keys),
    }
}

pub(super) fn reader(keys: &VssKeys) -> ReaderKey {
    ReaderKey {
        id: keys.id(),
        seal_key: keys.sealing_public(),
    }
}

/// A chain and the bytes it was replayed from.
pub(super) struct World {
    pub(super) chain: Chain,
    pub(super) entries: Vec<Vec<u8>>,
}

impl World {
    pub(super) fn new(root: &VssKeys) -> Self {
        let genesis =
            Chain::write_genesis(DISPOSITIF, "Test", true, "admin", "root", root, PHONE).unwrap();
        Self {
            chain: Chain::replay(DISPOSITIF, std::slice::from_ref(&genesis)).unwrap(),
            entries: vec![genesis],
        }
    }

    pub(super) fn act(&mut self, author: &VssKeys, action: ChainAction) -> Bytes32 {
        let entry = self.chain.write(author, &action).expect("the act stands");
        assert_eq!(self.chain.push(&entry).unwrap(), Verdict::Applied);
        self.entries.push(entry);
        self.chain.head().hash
    }

    /// Why an act is refused: its own writer refuses it, and so does everybody who receives it.
    pub(super) fn refused(&self, author: &VssKeys, action: ChainAction) -> VoidReason {
        let sent = self.chain.sign_entry(author, &action);
        let Verdict::Void(reason) = self.chain.clone().push(&sent).unwrap() else {
            panic!("the act should be void: {action:?}");
        };
        assert_eq!(
            self.chain.write(author, &action),
            Err(VssError::WouldBeVoid(reason))
        );
        reason
    }

    pub(super) fn add(&mut self, author: &VssKeys, account: &str) -> VssKeys {
        let new = keys();
        let device = card(account, &new);
        self.act(
            author,
            ChainAction::AddReferent {
                account: account.into(),
                device,
            },
        );
        new
    }

    pub(super) fn confirm(&mut self, root: &VssKeys, account: &str) {
        self.act(
            root,
            ChainAction::ConfirmReferent {
                account: account.into(),
            },
        );
    }

    pub(super) fn strong(&mut self, root: &VssKeys, action: StrongAction) {
        self.act(root, ChainAction::Strong(action));
    }

    pub(super) fn is_owed(&self, keys: &VssKeys, excluded: &[&str]) -> bool {
        self.chain
            .owed(self.chain.length(), &names(excluded))
            .contains(&reader(keys))
    }
}

/// A dossier and what each side does with it.
pub(super) struct Case {
    pub(super) dossier: Dossier,
    pub(super) entries: Vec<Vec<u8>>,
    pub(super) me: Rc<DepositorSecrets>,
}

impl Case {
    pub(super) fn open(world: &World, excluded: &[&str]) -> Self {
        Self::open_under(world, FORM, excluded)
    }

    /// A report filed under the form version `form`.
    pub(super) fn open_under(world: &World, form: Bytes32, excluded: &[&str]) -> Self {
        let me = code();
        let (id, entry) =
            Dossier::write_open(&world.chain, &me, form, &names(excluded), b"the report").unwrap();
        Self {
            dossier: Dossier::replay(&world.chain, id, std::slice::from_ref(&entry)).unwrap(),
            entries: vec![entry],
            me: Rc::new(me),
        }
    }

    pub(super) fn push(&mut self, world: &World, entry: Vec<u8>) -> Verdict {
        let verdict = self.dossier.push(&world.chain, &entry).unwrap();
        self.entries.push(entry);
        verdict
    }

    pub(super) fn stands(&mut self, world: &World, entry: Result<Vec<u8>, VssError>) {
        assert_eq!(self.push(world, entry.unwrap()), Verdict::Applied);
    }

    pub(super) fn say(&mut self, world: &World, author: &VssKeys, text: &[u8]) {
        let entry = self.dossier.write_message(&world.chain, author, text);
        self.stands(world, entry);
    }

    pub(super) fn rekey(&mut self, world: &World, author: &VssKeys) {
        let entry = self.dossier.write_rekey(&world.chain, author);
        self.stands(world, entry);
    }

    pub(super) fn exclude(&mut self, world: &World, account: &str) {
        let entry =
            self.dossier
                .write_exclude(&world.chain, &self.me.keys, account, &BTreeSet::new());
        self.stands(world, entry);
    }

    pub(super) fn admit(&mut self, world: &World, author: &VssKeys, reader: &VssKeys) {
        let entry = self.dossier.write_admit(&world.chain, author, &reader.id());
        self.stands(world, entry);
    }

    /// How an entry no honest writer would send is judged.
    pub(super) fn judge(
        &self,
        chain: &Chain,
        author: &VssKeys,
        generation: u32,
        action: &DossierAction,
    ) -> Verdict {
        let entry = self
            .dossier
            .sign_entry(chain, author, generation, action, None)
            .unwrap();
        self.dossier.clone().push(chain, &entry).unwrap()
    }

    pub(super) fn message_under(
        &self,
        chain: &Chain,
        author: &VssKeys,
        generation: u32,
    ) -> Vec<u8> {
        let key = self.dossier.open_key(generation, author).unwrap();
        self.dossier
            .sign_entry(
                chain,
                author,
                generation,
                &DossierAction::Message,
                Some((&key, b"x")),
            )
            .unwrap()
    }

    /// What a reader can open, `None` for each text closed to them.
    pub(super) fn reads(&self, reader: &VssKeys) -> Vec<Option<Vec<u8>>> {
        let open = |text| self.dossier.read_text(text, reader).ok();
        self.dossier
            .texts()
            .iter()
            .map(|text| open(text).map(|plain| plain.to_vec()))
            .collect()
    }
}

pub(super) fn some(text: &[u8]) -> Option<Vec<u8>> {
    Some(text.to_vec())
}

pub(super) fn would_be_void<T>(reason: VoidReason) -> Result<T, VssError> {
    Err(VssError::WouldBeVoid(reason))
}

// --- The follow-up code ------------------------------------------------------------------------

#[test]
fn a_code_reads_back_however_it_is_typed() {
    for _ in 0..200 {
        let code = FollowUpCode::generate().unwrap();
        let text = code.to_text();
        assert_eq!(text.chars().filter(|c| *c != '-').count(), 27);
        let typed = text.to_lowercase().replace('-', " ").replace('0', "o");
        let typed = typed.replacen('1', "l", 1).replace('1', "i");
        let (a, b) = (
            code.derive().unwrap(),
            FollowUpCode::parse(&typed).unwrap().derive().unwrap(),
        );
        assert_eq!(a.locator, b.locator);
        assert_eq!(*a.access_token, *b.access_token);
        assert_eq!(a.keys.id(), b.keys.id());
        assert_eq!(a.keys.sealing_public(), b.keys.sealing_public());
    }
}

/// A code printed by one release must open its dossier in every later one. The values come from an
/// independent implementation (HKDF over Node's crypto, X-Wing from `@noble/post-quantum`), not from
/// this one. The sealing key is 1216 bytes: its SHA-256 stands for it.
#[test]
fn the_derivation_of_a_code_is_frozen() {
    let code = FollowUpCode::parse("0123-4567-89AB-CDEF-GHJK-MNPQ-RS9");
    let secrets = code.map(|c| c.derive().unwrap());
    let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let got = secrets.map(|s| {
        [
            hex(&s.locator),
            hex(&s.token_hash()),
            hex(&s.keys.id()),
            hex(&sha256(&s.keys.sealing_public())),
        ]
    });
    assert_eq!(
        got,
        Ok([
            "4946b3c20af8fc48e06786c1c8710008",
            "df04e1cf13fe6aa82161c561cce2eaf64f59fa1d43ced123117f060c546969d3",
            "1e84b0db8008f09e3c4e8a1eaf86688ee63b9f716e9448c15971ac41bfc022fc",
            "0804e02e19ed7b79615fd9f3d3de47c6499cdfc5d59e92511e4fb18e62409fb3"
        ]
        .map(String::from))
    );
}

#[test]
fn a_mistyped_code_is_refused_before_anything_is_sent() {
    let text = FollowUpCode::generate().unwrap().to_text();
    let plain: Vec<char> = text.chars().filter(|c| *c != '-').collect();
    for at in 0..plain.len() {
        let mut wrong = plain.clone();
        wrong[at] = if wrong[at] == '7' { '8' } else { '7' };
        let wrong: String = wrong.into_iter().collect();
        assert_eq!(FollowUpCode::parse(&wrong).err(), Some(VssError::BadCode));
    }
    let long = format!("{}0", text.as_str());
    for junk in ["", "ABC", "\u{e9}", long.as_str()] {
        assert_eq!(FollowUpCode::parse(junk).err(), Some(VssError::BadCode));
    }
}

// --- The referent chain ------------------------------------------------------------------------

#[test]
fn cooptation_gives_a_colleague_but_no_authority() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let puppet = w.add(&ana, "puppet");
    assert_eq!(
        w.refused(&puppet, ChainAction::Propose(remove(&["ana"]))),
        VoidReason::Authority
    );
    // One confirmed referent and the puppet they coopted do not make two.
    let proposal = w.act(&ana, ChainAction::Propose(remove(&["puppet"])));
    let approve = || ChainAction::Approve { proposal };
    assert_eq!(w.refused(&ana, approve()), VoidReason::Proposal);
    assert_eq!(w.refused(&puppet, approve()), VoidReason::Authority);
    // Alone, a referent cannot act as the root.
    for action in [
        remove(&["puppet"]),
        succeed("ana"),
        phone_for("root", &keys()),
    ] {
        assert_eq!(
            w.refused(&ana, ChainAction::Strong(action)),
            VoidReason::Authority
        );
    }
    w.act(&root, approve());
    assert_eq!(w.chain.referents().len(), 2);
}

#[test]
fn two_confirmed_referents_replace_a_lost_root() {
    let root = keys();
    let mut w = World::new(&root);
    let (ana, bob) = (w.add(&root, "ana"), w.add(&root, "bob"));
    let proposal = w.act(&ana, ChainAction::Propose(succeed("bob")));
    w.act(&bob, ChainAction::Approve { proposal });
    assert_eq!(w.chain.root_at(w.chain.length()), Some("bob"));
    // The former root is a referent like another, and can now be removed.
    w.strong(&bob, remove(&["root"]));
    assert_eq!(w.refused(&root, ChainAction::Leave), VoidReason::Author);
}

#[test]
fn a_proposal_works_once_and_any_strong_act_overtakes_it() {
    let root = keys();
    let mut w = World::new(&root);
    let (ana, bob) = (w.add(&root, "ana"), w.add(&root, "bob"));
    w.add(&root, "cleo");
    w.add(&root, "dan");
    let stale = w.act(&ana, ChainAction::Propose(remove(&["dan"])));
    let used = w.act(&ana, ChainAction::Propose(remove(&["cleo"])));
    w.act(&bob, ChainAction::Approve { proposal: used });
    w.add(&root, "cleo");

    let withdrawn = w.act(&ana, ChainAction::Propose(remove(&["dan"])));
    w.act(
        &ana,
        ChainAction::WithdrawProposal {
            proposal: withdrawn,
        },
    );

    // Proposed from a phone its owner has removed since.
    let stolen = keys();
    let device = card("ana", &stolen);
    w.act(&ana, ChainAction::AddOwnDevice { device });
    let thief = w.act(&stolen, ChainAction::Propose(remove(&["dan"])));
    w.act(&ana, ChainAction::RemoveOwnDevice { id: stolen.id() });

    for proposal in [used, stale, withdrawn, thief, [1; 32]] {
        assert_eq!(
            w.refused(&bob, ChainAction::Approve { proposal }),
            VoidReason::Proposal
        );
    }
}

#[test]
fn a_return_starts_unconfirmed_and_with_a_new_key() {
    let root = keys();
    let mut w = World::new(&root);
    let (ana, bob) = (w.add(&root, "ana"), w.add(&root, "bob"));
    let proposal = w.act(&ana, ChainAction::Propose(remove(&["bob"])));
    w.act(&ana, ChainAction::Leave);
    let old_key = ChainAction::AddReferent {
        account: "ana".into(),
        device: card("ana", &ana),
    };
    assert_eq!(w.refused(&bob, old_key), VoidReason::Device);
    let back = w.add(&bob, "ana");
    assert_eq!(
        w.refused(&root, ChainAction::Approve { proposal }),
        VoidReason::Proposal
    );
    let propose = || ChainAction::Propose(remove(&["bob"]));
    assert_eq!(w.refused(&back, propose()), VoidReason::Authority);
    w.confirm(&root, "ana");
    w.act(&back, propose());
}

#[test]
fn a_device_joins_only_the_account_it_consented_to() {
    let root = keys();
    let w = World::new(&root);
    let victim = keys();
    let add = |account: &str, device: DeviceCard| ChainAction::AddReferent {
        account: account.into(),
        device,
    };
    for (action, reason) in [
        (add("mallory", card("victim", &victim)), VoidReason::Device),
        (add("root", card("root", &victim)), VoidReason::Subject),
        // A second spelling of an account is no account.
        (add("Root", card("Root", &victim)), VoidReason::Payload),
    ] {
        assert_eq!(w.refused(&root, action), reason);
    }
}

#[test]
fn the_root_and_a_last_device_cannot_vanish() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let drop_ana = || ChainAction::RemoveOwnDevice { id: ana.id() };
    assert_eq!(w.refused(&root, ChainAction::Leave), VoidReason::Subject);
    assert_eq!(
        w.refused(&root, ChainAction::Strong(remove(&["root"]))),
        VoidReason::Subject
    );
    assert_eq!(w.refused(&ana, drop_ana()), VoidReason::Subject);
    assert_eq!(w.refused(&root, drop_ana()), VoidReason::Authority);
}

#[test]
fn a_void_entry_holds_its_place_and_bricks_nothing() {
    let root = keys();
    let mut w = World::new(&root);
    let publish = ChainAction::PublishForm { hash: FORM };
    let forged = w.chain.sign_entry(&keys(), &publish);
    assert_eq!(
        w.chain.push(&forged).unwrap(),
        Verdict::Void(VoidReason::Author)
    );
    let mut bent = w.chain.sign_entry(&root, &publish);
    *bent.last_mut().unwrap() ^= 1;
    assert_eq!(
        w.chain.push(&bent).unwrap(),
        Verdict::Void(VoidReason::Signature)
    );
    assert_eq!(w.chain.form(), None);
    w.act(&root, publish);
    assert_eq!(w.chain.form(), Some(&FORM));
    assert_eq!(w.chain.length(), 4);
}

#[test]
fn a_gap_a_swap_or_another_dispositif_stops_the_replay() {
    let root = keys();
    let mut w = World::new(&root);
    w.add(&root, "ana");
    w.add(&root, "bob");
    let [a, b, c] = [0, 1, 2].map(|i| w.entries[i].clone());
    for broken in [
        vec![a.clone(), c.clone()],
        vec![a, c, b.clone()],
        vec![b],
        vec![],
    ] {
        assert_eq!(
            Chain::replay(DISPOSITIF, &broken).err(),
            Some(VssError::BrokenChain)
        );
    }
    assert_eq!(
        Chain::replay([8; 16], &w.entries).err(),
        Some(VssError::BrokenChain)
    );
}

#[test]
fn a_pin_refuses_another_genesis_a_rollback_and_a_fork() {
    let root = keys();
    let mut w = World::new(&root);
    let mut fork = World {
        chain: w.chain.clone(),
        entries: w.entries.clone(),
    };
    let rolled_back = w.chain.clone();
    w.add(&root, "ana");
    let pin = Pin {
        genesis: sha256(&w.entries[0]),
        checkpoint: w.chain.head(),
    };
    w.add(&root, "bob");
    assert_eq!(w.chain.check_pin(&pin), Ok(()));
    fork.add(&root, "ana");
    for chain in [rolled_back, fork.chain, World::new(&keys()).chain] {
        assert_eq!(chain.check_pin(&pin), Err(VssError::PinMismatch));
    }
}

#[test]
fn a_chain_knows_its_own_points() {
    let root = keys();
    let mut w = World::new(&root);
    let first = w.chain.head();
    w.add(&root, "ana");
    let point = |length| Head {
        length,
        hash: [0; 32],
    };
    assert_eq!(w.chain.contains(&first), Some(true));
    assert_eq!(w.chain.contains(&point(0)), Some(false));
    assert_eq!(w.chain.contains(&point(2)), Some(false));
    assert_eq!(w.chain.contains(&point(3)), None);
}

// --- Who is owed -------------------------------------------------------------------------------

#[test]
fn an_excluded_person_gains_nothing_through_friends_or_added_phones() {
    let root = keys();
    let mut w = World::new(&root);
    let (eve, bob) = (w.add(&root, "eve"), w.add(&root, "bob"));
    let friend = w.add(&eve, "friend");
    let friend_of_friend = w.add(&friend, "friend2");
    let honest = w.add(&bob, "honest");
    let no_eve: &[&str] = &["eve"];
    for (keys, owed) in [
        (&root, true),
        (&bob, true),
        (&honest, true),
        (&eve, false),
        (&friend, false),
        (&friend_of_friend, false),
    ] {
        assert_eq!(w.is_owed(keys, no_eve), owed);
        assert!(w.is_owed(keys, &[]));
    }

    // The root vouches for the friend, and only for them.
    w.confirm(&root, "friend");
    assert!(w.is_owed(&friend, no_eve) && !w.is_owed(&friend_of_friend, no_eve));

    // Bob leaves: whoever they coopted loses nothing.
    w.act(&bob, ChainAction::Leave);
    assert!(w.is_owed(&honest, no_eve));

    // Eve becomes root, and adds a phone in Honest's name: it is hers alone, and so is whatever
    // that phone adds.
    w.strong(&root, succeed("eve"));
    let (planted, laundered) = (keys(), keys());
    w.strong(&eve, phone_for("honest", &planted));
    let device = card("honest", &laundered);
    w.act(&planted, ChainAction::AddOwnDevice { device });
    assert!(w.is_owed(&honest, no_eve));
    assert!(!w.is_owed(&planted, no_eve) && !w.is_owed(&laundered, no_eve));

    // Excluded and root, Eve unblocks nobody by confirming them.
    w.confirm(&eve, "friend2");
    assert!(!w.is_owed(&friend_of_friend, no_eve));
}

#[test]
fn a_confirmation_does_not_launder_a_phone_others_added() {
    let root = keys();
    let mut w = World::new(&root);
    let (eve, honest) = (w.add(&root, "eve"), w.add(&root, "honest"));
    w.strong(&root, succeed("eve"));
    let planted = keys();
    w.strong(&eve, phone_for("honest", &planted));
    w.strong(&eve, succeed("root"));
    w.confirm(&root, "honest");
    assert!(w.is_owed(&honest, &["eve"]) && !w.is_owed(&planted, &["eve"]));
}

#[test]
fn a_planted_phone_passes_its_stain_on() {
    let root = keys();
    let mut w = World::new(&root);
    let eve = w.add(&root, "eve");
    let honest = w.add(&root, "honest");
    w.strong(&root, succeed("eve"));
    let (planted, laundered) = (keys(), keys());
    w.strong(&eve, phone_for("honest", &planted));
    let device = card("honest", &laundered);
    w.act(&planted, ChainAction::AddOwnDevice { device });
    w.strong(&eve, succeed("root"));
    w.confirm(&root, "honest");
    assert!(w.is_owed(&honest, &["eve"]));
    assert!(!w.is_owed(&planted, &["eve"]) && !w.is_owed(&laundered, &["eve"]));
}

#[test]
fn confirming_the_first_root_changes_nothing() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let c = Case::open(&w, &[]);
    w.confirm(&root, "root");
    w.strong(&root, succeed("ana"));
    w.confirm(&ana, "root");
    assert!(w.is_owed(&root, &[]) && w.is_owed(&ana, &[]));
    assert!(Dossier::replay(&w.chain, *c.dossier.id(), &c.entries).is_ok());
    assert_eq!(Case::open(&w, &[]).dossier.readers().len(), 3);
}

#[test]
fn a_report_nobody_would_read_is_refused() {
    let root = keys();
    let mut w = World::new(&root);
    w.add(&root, "ana");
    w.strong(&root, succeed("ana"));
    // Ana is in post through the former root alone.
    let opened = Dossier::write_open(&w.chain, &code(), FORM, &names(&["root"]), b"x");
    assert_eq!(
        opened.err(),
        Some(VssError::WouldBeVoid(VoidReason::Readers))
    );
}

#[test]
fn a_depositor_keeps_the_phones_they_trust_and_no_later_one() {
    let root = keys();
    let mut w = World::new(&root);
    let (ana, bob) = (w.add(&root, "ana"), w.add(&root, "bob"));
    let puppet = w.add(&root, "puppet");
    w.strong(&root, succeed("ana"));
    let me = code();
    let open = |out: &Exclusions| Dossier::write_open(&w.chain, &me, FORM, out, b"x");
    let (id, entry) = open(&keeping(&["root"], &[&ana])).unwrap();
    for wrong in [&root, &keys()] {
        let refused = open(&keeping(&["root"], &[&ana, wrong]));
        assert_eq!(
            refused.err(),
            Some(VssError::WouldBeVoid(VoidReason::Subject))
        );
    }
    let mut c = Case {
        dossier: Dossier::replay(&w.chain, id, std::slice::from_ref(&entry)).unwrap(),
        entries: vec![entry],
        me: Rc::new(me),
    };
    assert_eq!(c.dossier.readers().len(), 2, "ana and the depositor");
    // What the kept one adds is trusted, what the excluded one adds is not, nor a hand-over to it.
    let friend = w.add(&ana, "friend");
    let late = w.add(&root, "late");
    w.strong(&ana, succeed("puppet"));
    assert_eq!(
        c.dossier.owed_admissions(&w.chain, &ana.id()),
        [friend.id()]
    );
    for out in [&puppet, &late, &root] {
        assert!(c.reads(out).iter().all(Option::is_none));
    }
    // Excluding Ana too, and trusting Bob: a kept phone of hers is not kept against her.
    let entry = c
        .dossier
        .write_exclude(&w.chain, &c.me.keys, "ana", &[bob.id()].into());
    c.stands(&w, entry);
    let mut left = [bob.id(), c.me.keys.id()];
    left.sort_unstable();
    assert_eq!(c.dossier.readers(), left);
}

#[test]
fn a_newcomer_a_rekey_named_is_still_owed_the_past() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let eve = w.add(&root, "eve");
    let mut c = Case::open(&w, &[]);
    let bob = w.add(&root, "bob");
    w.act(&eve, ChainAction::Leave);
    c.rekey(&w, &ana);
    assert!(c.dossier.readers().contains(&bob.id()));
    assert_eq!(c.reads(&bob), [None]);
    assert_eq!(c.dossier.owed_admissions(&w.chain, &ana.id()), [bob.id()]);
    // Bob cannot give what Bob lacks, and is asked for nothing.
    assert!(c.dossier.owed_admissions(&w.chain, &bob.id()).is_empty());
    c.admit(&w, &ana, &bob);
    assert_eq!(c.reads(&bob), [some(b"the report")]);
    assert!(c.dossier.owed_admissions(&w.chain, &ana.id()).is_empty());
}

#[test]
fn a_signature_only_a_lax_verifier_takes_is_void() {
    let seed = [3; 32];
    let root = keys_from(seed);
    let mut w = World::new(&root);
    let mut entry = w
        .chain
        .sign_entry(&root, &ChainAction::PublishForm { hash: FORM });
    let body = entry.len() - 64;
    let lax = lax_signature(&seed, &entry[..body]);
    entry[body..].copy_from_slice(&lax);
    assert_eq!(
        w.chain.push(&entry).unwrap(),
        Verdict::Void(VoidReason::Signature)
    );
    let add = ChainAction::AddReferent {
        account: "nobody".into(),
        device: nobodys_card(),
    };
    assert_eq!(w.refused(&root, add), VoidReason::Device);
}

#[test]
fn a_two_person_phone_stands_if_one_of_the_two_does() {
    let root = keys();
    let mut w = World::new(&root);
    let (eve, bob) = (w.add(&root, "eve"), w.add(&root, "bob"));
    w.add(&root, "ana");
    let new = keys();
    let proposal = w.act(&eve, ChainAction::Propose(phone_for("ana", &new)));
    w.act(&bob, ChainAction::Approve { proposal });
    assert!(w.is_owed(&new, &["eve"]) && w.is_owed(&new, &["bob"]));
    assert!(!w.is_owed(&new, &["bob", "eve"]) && !w.is_owed(&new, &["ana"]));
}

// --- A dossier ---------------------------------------------------------------------------------

#[test]
fn both_sides_read_and_an_excluded_referent_does_not() {
    let root = keys();
    let mut w = World::new(&root);
    let (ana, eve) = (w.add(&root, "ana"), w.add(&root, "eve"));
    let mut c = Case::open(&w, &["eve"]);
    let me = c.me.clone();
    c.say(&w, &ana, b"hello");
    c.say(&w, &me.keys, b"thanks");
    for reader in [&root, &ana, &me.keys] {
        assert_eq!(
            c.reads(reader),
            [some(b"the report"), some(b"hello"), some(b"thanks")]
        );
    }
    assert_eq!(c.reads(&eve), [None, None, None]);
    let authors: Vec<_> = c.dossier.texts().iter().map(|t| t.author.clone()).collect();
    assert_eq!(
        authors,
        [
            Author::Depositor,
            Author::Referent("ana".into()),
            Author::Depositor
        ]
    );
    assert_eq!(
        c.dossier.write_message(&w.chain, &eve, b"x"),
        Err(VssError::Refused)
    );
    let replayed = Dossier::replay(&w.chain, *c.dossier.id(), &c.entries).unwrap();
    assert_eq!(replayed.verdicts(), c.dossier.verdicts());
    assert_eq!(replayed.length(), 3);
}

#[test]
fn the_root_cannot_be_excluded_but_stays_so_if_excluded_before() {
    let root = keys();
    let mut w = World::new(&root);
    w.add(&root, "eve");
    assert_eq!(
        Dossier::write_open(&w.chain, &code(), FORM, &names(&["root"]), b"x"),
        would_be_void(VoidReason::Subject)
    );
    let mut c = Case::open(&w, &["eve"]);
    w.strong(&root, succeed("eve"));
    c.say(&w, &root, b"still here");
    assert!(!c.dossier.needs_rekey(&w.chain));
    assert_eq!(
        c.dossier
            .write_exclude(&w.chain, &c.me.keys, "eve", &BTreeSet::new()),
        would_be_void(VoidReason::Subject)
    );
    // The former root can be, even when nobody is left to read.
    c.exclude(&w, "root");
    assert_eq!(c.dossier.readers(), [c.me.keys.id()]);
}

#[test]
fn a_newcomer_receives_the_past_and_a_departed_referent_nothing_new() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let mut c = Case::open(&w, &[]);
    c.say(&w, &ana, b"one");
    let bob = w.add(&root, "bob");
    assert_eq!(c.dossier.owed_admissions(&w.chain, &ana.id()), [bob.id()]);
    assert!(
        !c.dossier.needs_rekey(&w.chain),
        "a newcomer still to admit blocks nothing"
    );
    c.admit(&w, &ana, &bob);
    assert_eq!(c.reads(&bob), [some(b"the report"), some(b"one")]);
    // The depositor is told who came, once: a second phone of somebody known is no arrival.
    assert_eq!(c.dossier.arrivals(), [(2, "bob".to_string())]);
    w.act(
        &bob,
        ChainAction::AddOwnDevice {
            device: card("bob", &keys()),
        },
    );
    c.rekey(&w, &ana);
    assert_eq!(c.dossier.arrivals().len(), 1);

    w.strong(&root, remove(&["ana"]));
    assert_eq!(
        c.dossier.write_message(&w.chain, &bob, b"x"),
        Err(VssError::RekeyFirst)
    );
    c.rekey(&w, &bob);
    c.say(&w, &bob, b"two");
    assert_eq!(c.reads(&ana), [some(b"the report"), some(b"one"), None]);
    assert_eq!(c.reads(&c.me.keys)[2], some(b"two"));
    assert_eq!(
        c.dossier.write_rekey(&w.chain, &ana),
        would_be_void(VoidReason::Author)
    );

    // A later newcomer gets every generation, from somebody who holds them all.
    let cleo = w.add(&bob, "cleo");
    c.admit(&w, &bob, &cleo);
    assert!(c.reads(&cleo).iter().all(Option::is_some));
}

#[test]
fn an_exclusion_changes_the_key_and_cannot_be_undone() {
    let root = keys();
    let mut w = World::new(&root);
    let eve = w.add(&root, "eve");
    let mut c = Case::open(&w, &[]);
    // A referent excludes nobody.
    assert_eq!(
        c.dossier
            .write_exclude(&w.chain, &root, "eve", &BTreeSet::new()),
        would_be_void(VoidReason::Authority)
    );
    c.exclude(&w, "eve");
    c.say(&w, &root, b"after");
    assert_eq!(c.reads(&eve), [some(b"the report"), None]);
    for author in [&root, &c.me.keys] {
        assert_eq!(
            c.dossier.write_admit(&w.chain, author, &eve.id()),
            would_be_void(VoidReason::Readers)
        );
    }
    // Nor by leaving and coming back.
    w.act(&eve, ChainAction::Leave);
    let back = w.add(&root, "eve");
    assert!(c.dossier.owed_admissions(&w.chain, &root.id()).is_empty());
    assert_eq!(c.reads(&back), [None, None]);
}

#[test]
fn a_new_code_reads_everything_and_the_old_one_nothing_more() {
    let root = keys();
    let w = World::new(&root);
    let mut c = Case::open(&w, &[]);
    c.say(&w, &root, b"one");
    c.rekey(&w, &root);
    let new = code();
    let entry = c.dossier.write_rotation(&w.chain, &c.me.keys, &new);
    c.stands(&w, entry);
    c.say(&w, &root, b"two");
    c.say(&w, &new.keys, b"three");
    assert_eq!(
        c.reads(&new.keys),
        [
            some(b"the report"),
            some(b"one"),
            some(b"two"),
            some(b"three")
        ]
    );
    assert_eq!(
        c.reads(&c.me.keys),
        [some(b"the report"), some(b"one"), None, None]
    );
    assert_eq!(c.dossier.depositor(), Some(&new.keys.id()));
    assert_eq!(c.dossier.access().unwrap().locator, new.locator);
    assert_eq!(
        c.dossier
            .write_exclude(&w.chain, &c.me.keys, "someone", &BTreeSet::new()),
        would_be_void(VoidReason::Author)
    );
}

#[test]
fn nobody_rotates_in_a_key_that_did_not_accept_this_dossier() {
    let root = keys();
    let w = World::new(&root);
    let c = Case::open(&w, &[]);
    let victim = code();
    let target = reader(&victim.keys);
    let rotate = |dossier: &Bytes32| {
        let consent = rotation_bytes(&DISPOSITIF, dossier, &target.id, &target.seal_key);
        let (_, key) = c
            .dossier
            .new_key(&w.chain, Some(&target), &Exclusions::default())
            .unwrap();
        DossierAction::RotateDepositor {
            id: target.id,
            seal_key: Box::new(target.seal_key),
            access: Access {
                locator: victim.locator,
                token_hash: victim.token_hash(),
            },
            accepted: victim.keys.sign(&consent),
            key,
            history: History {
                seals: vec![],
                missing: vec![0],
            },
        }
    };
    let judge =
        |author: &VssKeys, dossier: &Bytes32| c.judge(&w.chain, author, 1, &rotate(dossier));
    // A consent given for another dossier is worth nothing here.
    assert_eq!(
        judge(&c.me.keys, &[3; 32]),
        Verdict::Void(VoidReason::Device)
    );
    assert_eq!(
        judge(&root, c.dossier.id()),
        Verdict::Void(VoidReason::Authority)
    );
    assert_eq!(judge(&c.me.keys, c.dossier.id()), Verdict::Applied);
}

#[test]
fn a_log_under_another_id_is_refused() {
    let w = World::new(&keys());
    let theirs = Case::open(&w, &[]);
    assert_eq!(
        Dossier::replay(&w.chain, dossier_id(&code().keys.id()), &theirs.entries).err(),
        Some(VssError::BrokenChain)
    );
}

#[test]
fn a_key_must_reach_exactly_the_readers_owed() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    w.add(&root, "eve");
    let c = Case::open(&w, &["eve"]);
    let depositor = reader(&c.me.keys);
    let key_for = |excluded: &[&str]| {
        let made = c
            .dossier
            .new_key(&w.chain, Some(&depositor), &names(excluded))
            .unwrap();
        made.1
    };
    let judge = |change: &dyn Fn(&mut NewGeneration)| {
        let mut key = key_for(&["eve"]);
        change(&mut key);
        c.judge(&w.chain, &ana, 1, &DossierAction::Rekey { key })
    };
    let void = Verdict::Void(VoidReason::Readers);
    assert_eq!(judge(&|_| {}), Verdict::Applied);
    assert_eq!(judge(&|key| *key = key_for(&[])), void, "Eve slipped in");
    assert_eq!(
        judge(&|key| key.seals.retain(|(id, _)| *id != depositor.id)),
        void,
        "the depositor left out"
    );
    assert_eq!(judge(&|key| key.seals.push(key.seals[0])), void);
    assert_eq!(judge(&|key| key.seals.reverse()), void);
}

#[test]
fn a_false_seal_is_seen_reported_and_repaired() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let mut c = Case::open(&w, &[]);
    let me = c.me.clone();
    // Ana hands the root another key than everybody else's.
    let (_, mut key) = c
        .dossier
        .new_key(&w.chain, Some(&reader(&me.keys)), &Exclusions::default())
        .unwrap();
    let place = KeyPlace {
        log_label: DOSSIER_LABEL,
        dossier: &c.dossier.id().clone(),
        generation: 1,
    };
    let wrong = zeroize::Zeroizing::new(random().unwrap());
    for (id, sealed) in &mut key.seals {
        if *id == root.id() {
            *sealed = place.seal(id, &root.sealing_public(), &wrong).unwrap();
        }
    }
    let entry = c
        .dossier
        .sign_entry(&w.chain, &ana, 1, &DossierAction::Rekey { key }, None);
    c.stands(&w, entry);
    c.say(&w, &ana, b"whispered");
    assert_eq!(c.reads(&root), [some(b"the report"), None]);
    assert_eq!(
        c.dossier.open_key(1, &root).err(),
        Some(VssError::SealFault)
    );
    assert_eq!(c.dossier.untold_faults(&root), [1]);
    assert!(c.dossier.untold_faults(&me.keys).is_empty());
    let entry = c.dossier.write_seal_fault(&w.chain, &root, 1);
    c.stands(&w, entry);
    assert!(c.dossier.untold_faults(&root).is_empty(), "told once");
    assert_eq!(c.dossier.faults(), [(root.id(), 1)]);
    c.admit(&w, &me.keys, &root);
    assert_eq!(c.reads(&root), [some(b"the report"), some(b"whispered")]);
}

#[test]
fn an_admission_says_which_keys_it_lacks() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let mut c = Case::open(&w, &[]);
    c.rekey(&w, &root);
    let judge = |seals: &[u32], missing: &[u32]| {
        let action = DossierAction::Admit {
            reader: ana.id(),
            history: History {
                seals: seals.iter().map(|g| (*g, [1; SEAL_BYTES])).collect(),
                missing: missing.to_vec(),
            },
        };
        c.judge(&w.chain, &root, 1, &action)
    };
    for (seals, missing) in [
        (&[][..], &[][..]),
        (&[1], &[]),
        (&[0], &[1]),
        (&[], &[0, 1]),
        (&[0, 1], &[1]),
        (&[1, 0], &[]),
        (&[0, 1, 2], &[]),
    ] {
        assert_eq!(
            judge(seals, missing),
            Verdict::Void(VoidReason::Generation),
            "{seals:?} {missing:?}"
        );
    }
    assert_eq!(judge(&[0, 1], &[]), Verdict::Applied);
    assert_eq!(judge(&[1], &[0]), Verdict::Applied);
}

#[test]
fn the_quoted_chain_never_goes_back_so_a_removed_referent_is_silent() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let mut c = Case::open(&w, &[]);
    let before = w.chain.clone();
    w.strong(&root, remove(&["ana"]));
    c.rekey(&w, &root);
    // Ana signs under the chain as it was while they were in post.
    let fault = DossierAction::SealFault { generation: 0 };
    assert_eq!(
        c.judge(&before, &ana, 1, &fault),
        Verdict::Void(VoidReason::Author)
    );
    // The root quoting the old chain is void too: the head only advances.
    let back = c.message_under(&before, &root, 1);
    assert_eq!(c.push(&w, back), Verdict::Void(VoidReason::Head));
    assert_eq!(c.dossier.texts().len(), 1);
}

#[test]
fn a_message_a_removed_reader_could_open_does_not_stand() {
    let root = keys();
    let mut w = World::new(&root);
    w.add(&root, "ana");
    let mut c = Case::open(&w, &[]);
    w.strong(&root, remove(&["ana"]));
    let careless = c.message_under(&w.chain, &root, 0);
    assert_eq!(c.push(&w, careless), Verdict::Void(VoidReason::Readers));
}

#[test]
fn a_longer_chain_is_fetched_and_another_one_raises_the_alarm() {
    let root = keys();
    let mut w = World::new(&root);
    let c = Case::open(&w, &[]);
    let short = w.chain.clone();
    let mut fork = World {
        chain: short.clone(),
        entries: vec![],
    };
    w.add(&root, "ana");
    fork.add(&root, "mallory");
    let ahead = c.dossier.write_message(&w.chain, &root, b"x").unwrap();
    let mut dossier = c.dossier.clone();
    assert_eq!(dossier.push(&short, &ahead), Err(VssError::ChainBehind));
    assert_eq!(dossier.length(), 1, "nothing is kept of it");
    assert_eq!(
        dossier.push(&fork.chain, &ahead),
        Ok(Verdict::Void(VoidReason::Head))
    );
    assert_eq!(dossier.forks(), [1]);

    // A stranger can neither stop the replay nor raise the alarm.
    let fault = DossierAction::SealFault { generation: 0 };
    let noise = c
        .dossier
        .sign_entry(&w.chain, &keys(), 0, &fault, None)
        .unwrap();
    for chain in [&short, &fork.chain] {
        let mut dossier = c.dossier.clone();
        assert_eq!(
            dossier.push(chain, &noise),
            Ok(Verdict::Void(VoidReason::Author))
        );
        assert!(dossier.forks().is_empty());
    }
}

#[test]
fn a_changed_byte_never_reads_as_the_original() {
    let w = World::new(&keys());
    let c = Case::open(&w, &[]);
    let entry = &c.entries[0];
    let replay = |bytes: Vec<u8>| Dossier::replay(&w.chain, *c.dossier.id(), &[bytes]);
    for at in (0..entry.len()).step_by(5) {
        let mut bent = entry.clone();
        bent[at] ^= 1;
        assert!(replay(bent).is_err(), "byte {at}");
    }
    for cut in [0, 1, 63, 64, 200, entry.len() - 1] {
        assert!(replay(entry[..cut].to_vec()).is_err(), "cut at {cut}");
    }
}

#[test]
fn an_identity_is_signed_for_one_report_alone() {
    let (mine, other) = (keys().id(), keys().id());
    let signed = identity_bytes(&DISPOSITIF, &mine, "ana", "phone");
    assert_eq!(signed, identity_bytes(&DISPOSITIF, &mine, "ana", "phone"));
    for different in [
        identity_bytes(&[8; 16], &mine, "ana", "phone"),
        identity_bytes(&DISPOSITIF, &other, "ana", "phone"),
        identity_bytes(&DISPOSITIF, &mine, "anap", "hone"),
    ] {
        assert_ne!(signed, different);
    }
    assert_eq!(signed[0], 0, "no MLS structure begins so");
}

#[test]
fn lengths_say_only_a_size_class() {
    let w = World::new(&keys());
    let length = |n: usize| {
        Dossier::write_open(
            &w.chain,
            &code(),
            FORM,
            &Exclusions::default(),
            &vec![b'a'; n],
        )
        .unwrap()
        .1
        .len()
    };
    assert_eq!(length(0), length(1020));
    assert_eq!(length(1021), length(4092));
    // Past 64 KiB the classes are multiples of 64.
    assert_eq!(length(65_533) - length(0), 127 * 1024);
}
