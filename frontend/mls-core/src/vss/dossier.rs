//! A dossier: one report and its chat, as a signed log sealed to the readers it owes.
//!
//! `docs/wiki/protocols/vss-dossiers.md`, "A dossier is one signed log", is the specification; the rules are
//! frozen under [`DOSSIER_LABEL`]. A log is judged against the referent [`Chain`]: every entry quotes the
//! chain head it was written under, and WHO could write it and WHO it is owed to are read at that head.

use std::collections::{BTreeMap, BTreeSet};

use zeroize::Zeroizing;

use super::chain::{Chain, DispositifId, Exclusions, Head, ReaderKey};
use super::codec::{Bytes32, Reader, is_canonical_account, labelled, put_lp, put_u32, sha256};
use super::keys::{
    DepositorSecrets, KeyPlace, NONCE_BYTES, SEAL_BYTES, Seal, Secret32, VssKeys, is_dead,
    open_content, random, seal_content, verifies,
};
use super::{Verdict, VoidReason, VssError};

/// The version of the format AND of the rules.
pub const DOSSIER_LABEL: &[u8] = b"canari-vss-dossier-v1";
const DOSSIER_ID_LABEL: &[u8] = b"canari-vss-dossier-id-v1";
const ROTATE_LABEL: &[u8] = b"canari-vss-rotate-v1";
const IDENTITY_LABEL: &[u8] = b"canari-vss-identity-v1";
const SIGNATURE_BYTES: usize = 64;

/// What the depositor gives the server to come back: the locator, and the hash of the access token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Access {
    pub locator: [u8; 16],
    pub token_hash: Bytes32,
}

/// A dossier's id: the hash of the depositor's FIRST key, so whoever holds the code refuses any
/// other log.
pub fn dossier_id(depositor: &Bytes32) -> Bytes32 {
    let mut bytes = labelled(DOSSIER_ID_LABEL);
    bytes.extend_from_slice(depositor);
    sha256(&bytes)
}

/// A new key: its commitment, and its seals sorted by reader.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct NewGeneration {
    pub(super) commitment: Bytes32,
    pub(super) seals: Vec<(Bytes32, Seal)>,
}

impl NewGeneration {
    fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.commitment);
        put_u32(out, self.seals.len() as u32);
        for (reader, sealed) in &self.seals {
            out.extend_from_slice(reader);
            out.extend_from_slice(sealed);
        }
    }

    fn read(r: &mut Reader) -> Result<Self, VssError> {
        let commitment = r.array()?;
        let n = r.count(32 + SEAL_BYTES)?;
        let seals = (0..n)
            .map(|_| Ok((r.array()?, r.array()?)))
            .collect::<Result<_, VssError>>()?;
        Ok(Self { commitment, seals })
    }
}

/// Earlier keys handed to one reader: an admission, or a depositor's new code.
#[derive(Debug, Clone, Default)]
pub(super) struct History {
    /// `(generation, sealed key)`, ascending.
    pub(super) seals: Vec<(u32, Seal)>,
    /// The generations the writer does not hold, ascending.
    pub(super) missing: Vec<u32>,
}

impl History {
    fn write(&self, out: &mut Vec<u8>) {
        put_u32(out, self.seals.len() as u32);
        for (generation, sealed) in &self.seals {
            put_u32(out, *generation);
            out.extend_from_slice(sealed);
        }
        put_u32(out, self.missing.len() as u32);
        for generation in &self.missing {
            put_u32(out, *generation);
        }
    }

    fn read(r: &mut Reader) -> Result<Self, VssError> {
        let n = r.count(4 + SEAL_BYTES)?;
        let seals = (0..n)
            .map(|_| Ok((r.u32()?, r.array()?)))
            .collect::<Result<_, VssError>>()?;
        let n = r.count(4)?;
        let missing = (0..n).map(|_| r.u32()).collect::<Result<_, _>>()?;
        Ok(Self { seals, missing })
    }

    /// Whether it speaks of every generation up to `current`, once each: a hole is SAID.
    fn covers(&self, current: u32) -> bool {
        let mut named: Vec<u32> = self.seals.iter().map(|(g, _)| *g).collect();
        let ascending = |list: &[u32]| list.windows(2).all(|w| w[0] < w[1]);
        if !ascending(&named) || !ascending(&self.missing) {
            return false;
        }
        named.extend_from_slice(&self.missing);
        named.sort_unstable();
        named.into_iter().eq(0..=current)
    }
}

fn put_kept(out: &mut Vec<u8>, kept: &BTreeSet<Bytes32>) {
    put_u32(out, kept.len() as u32);
    for device in kept {
        out.extend_from_slice(device);
    }
}

/// Strictly ascending, as the accounts are.
fn read_kept(r: &mut Reader) -> Result<BTreeSet<Bytes32>, VssError> {
    let mut kept = BTreeSet::new();
    for _ in 0..r.count(32)? {
        let device: Bytes32 = r.array()?;
        if kept.last().is_some_and(|last| *last >= device) {
            return Err(VssError::Malformed);
        }
        kept.insert(device);
    }
    Ok(kept)
}

/// What an entry does. The discriminants are the wire types.
#[derive(Debug, Clone)]
pub(super) enum DossierAction {
    Open {
        hpke: Bytes32,
        access: Access,
        form: Bytes32,
        excluded: Exclusions,
        key: NewGeneration,
    },
    Message,
    Admit {
        reader: Bytes32,
        history: History,
    },
    Exclude {
        account: String,
        kept: BTreeSet<Bytes32>,
        key: NewGeneration,
    },
    Rekey {
        key: NewGeneration,
    },
    RotateDepositor {
        id: Bytes32,
        hpke: Bytes32,
        access: Access,
        /// By the NEW key, over this dossier: what ties a new code to it.
        accepted: [u8; SIGNATURE_BYTES],
        key: NewGeneration,
        /// What was written before, for the new code.
        history: History,
    },
    SealFault {
        generation: u32,
    },
}

impl DossierAction {
    fn wire_type(&self) -> u8 {
        match self {
            Self::Open { .. } => 1,
            Self::Message => 2,
            Self::Admit { .. } => 3,
            Self::Exclude { .. } => 4,
            Self::Rekey { .. } => 5,
            Self::RotateDepositor { .. } => 6,
            Self::SealFault { .. } => 7,
        }
    }

    /// Whether the entry carries an encrypted text.
    fn has_text(&self) -> bool {
        matches!(self, Self::Open { .. } | Self::Message)
    }

    fn clear(&self) -> Vec<u8> {
        let mut out = Vec::new();
        let put_access = |out: &mut Vec<u8>, access: &Access| {
            out.extend_from_slice(&access.locator);
            out.extend_from_slice(&access.token_hash);
        };
        match self {
            Self::Open {
                hpke,
                access,
                form,
                excluded,
                key,
            } => {
                out.extend_from_slice(hpke);
                put_access(&mut out, access);
                out.extend_from_slice(form);
                put_u32(&mut out, excluded.accounts.len() as u32);
                for account in &excluded.accounts {
                    put_lp(&mut out, account.as_bytes());
                }
                put_kept(&mut out, &excluded.kept);
                key.write(&mut out);
            }
            Self::Message => {}
            Self::Admit { reader, history } => {
                out.extend_from_slice(reader);
                history.write(&mut out);
            }
            Self::Exclude { account, kept, key } => {
                put_lp(&mut out, account.as_bytes());
                put_kept(&mut out, kept);
                key.write(&mut out);
            }
            Self::Rekey { key } => key.write(&mut out),
            Self::RotateDepositor {
                id,
                hpke,
                access,
                accepted,
                key,
                history,
            } => {
                out.extend_from_slice(id);
                out.extend_from_slice(hpke);
                put_access(&mut out, access);
                out.extend_from_slice(accepted);
                key.write(&mut out);
                history.write(&mut out);
            }
            Self::SealFault { generation } => put_u32(&mut out, *generation),
        }
        out
    }

    fn read(wire_type: u8, clear: &[u8]) -> Result<Self, VssError> {
        let mut r = Reader::new(clear);
        let read_access = |r: &mut Reader| -> Result<Access, VssError> {
            Ok(Access {
                locator: r.array()?,
                token_hash: r.array()?,
            })
        };
        let action = match wire_type {
            1 => {
                let hpke = r.array()?;
                let access = read_access(&mut r)?;
                let form = r.array()?;
                let n = r.count(5)?;
                let mut accounts = BTreeSet::new();
                for _ in 0..n {
                    let account = r.account()?;
                    // Strictly ascending, so one set has one encoding.
                    if accounts.last().is_some_and(|last| *last >= account) {
                        return Err(VssError::Malformed);
                    }
                    accounts.insert(account);
                }
                let kept = read_kept(&mut r)?;
                Self::Open {
                    hpke,
                    access,
                    form,
                    excluded: Exclusions { accounts, kept },
                    key: NewGeneration::read(&mut r)?,
                }
            }
            2 => Self::Message,
            3 => Self::Admit {
                reader: r.array()?,
                history: History::read(&mut r)?,
            },
            4 => Self::Exclude {
                account: r.account()?,
                kept: read_kept(&mut r)?,
                key: NewGeneration::read(&mut r)?,
            },
            5 => Self::Rekey {
                key: NewGeneration::read(&mut r)?,
            },
            6 => Self::RotateDepositor {
                id: r.array()?,
                hpke: r.array()?,
                access: read_access(&mut r)?,
                accepted: r.array()?,
                key: NewGeneration::read(&mut r)?,
                history: History::read(&mut r)?,
            },
            7 => Self::SealFault {
                generation: r.u32()?,
            },
            _ => return Err(VssError::UpdateRequired),
        };
        r.finish()?;
        Ok(action)
    }
}

/// One key of the dossier.
#[derive(Debug, Clone)]
struct Generation {
    commitment: Bytes32,
    readers: BTreeSet<Bytes32>,
    /// Every seal made of it, by reader: an admission may repair a faulty one.
    seals: BTreeMap<Bytes32, Vec<Seal>>,
}

impl Generation {
    fn new(key: NewGeneration) -> Self {
        let readers = key.seals.iter().map(|(reader, _)| *reader).collect();
        let seals = key
            .seals
            .into_iter()
            .map(|(reader, sealed)| (reader, vec![sealed]))
            .collect();
        Self {
            commitment: key.commitment,
            readers,
            seals,
        }
    }
}

/// Who wrote an entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Author {
    Depositor,
    Referent(String),
}

/// An entry with a text: the report, or a message.
#[derive(Debug, Clone)]
pub struct Sealed {
    pub seq: u32,
    pub author: Author,
    pub generation: u32,
    nonce: [u8; NONCE_BYTES],
    aad: Vec<u8>,
    ciphertext: Vec<u8>,
}

/// A replayed dossier.
#[derive(Debug, Clone)]
pub struct Dossier {
    dispositif: DispositifId,
    id: Bytes32,
    hashes: Vec<Bytes32>,
    verdicts: Vec<Verdict>,
    /// The highest chain length quoted by an entry that stands.
    quoted: u32,
    depositor: Option<ReaderKey>,
    /// The key that filed the report, which the dossier's id hashes: a new code changes `depositor`,
    /// never this, and an identity signature names this one.
    filer: Option<Bytes32>,
    access: Option<Access>,
    form: Bytes32,
    excluded: Exclusions,
    generations: Vec<Generation>,
    texts: Vec<Sealed>,
    faults: Vec<(Bytes32, u32)>,
    forks: Vec<u32>,
    /// Every account that ever read this dossier: what tells an arrival from a new phone.
    known: BTreeSet<String>,
    arrivals: Vec<(u32, String)>,
}

struct Frame<'a> {
    head: Head,
    author: Bytes32,
    generation: u32,
    wire_type: u8,
    clear: &'a [u8],
    nonce: [u8; NONCE_BYTES],
    /// Everything before the ciphertext.
    aad: &'a [u8],
    ciphertext: &'a [u8],
    body: &'a [u8],
    signature: &'a [u8],
}

impl Dossier {
    /// Replays a log against the referent chain. The first entry must stand.
    pub fn replay(chain: &Chain, id: Bytes32, entries: &[Vec<u8>]) -> Result<Self, VssError> {
        let mut dossier = Self::empty(chain, id);
        for entry in entries {
            dossier.push(chain, entry)?;
        }
        if dossier.depositor.is_none() {
            return Err(VssError::BrokenChain);
        }
        Ok(dossier)
    }

    pub(super) fn empty(chain: &Chain, id: Bytes32) -> Self {
        Self {
            dispositif: *chain.dispositif(),
            id,
            hashes: Vec::new(),
            verdicts: Vec::new(),
            quoted: 0,
            depositor: None,
            filer: None,
            access: None,
            form: [0; 32],
            excluded: Exclusions::default(),
            generations: Vec::new(),
            texts: Vec::new(),
            faults: Vec::new(),
            forks: Vec::new(),
            known: BTreeSet::new(),
            arrivals: Vec::new(),
        }
    }

    fn frame<'a>(&self, entry: &'a [u8]) -> Result<Frame<'a>, VssError> {
        if entry.len() < SIGNATURE_BYTES {
            return Err(VssError::Malformed);
        }
        let (body, signature) = entry.split_at(entry.len() - SIGNATURE_BYTES);
        let mut r = Reader::new(body);
        if r.lp()? != DOSSIER_LABEL {
            return Err(VssError::UpdateRequired);
        }
        let follows = r.array::<16>()? == self.dispositif
            && r.array::<32>()? == self.id
            && r.u32()? == self.length()
            && r.array::<32>()? == self.hashes.last().copied().unwrap_or_default();
        if !follows {
            return Err(VssError::BrokenChain);
        }
        let head = Head {
            length: r.u32()?,
            hash: r.array()?,
        };
        let author = r.array()?;
        let generation = r.u32()?;
        let wire_type = r.u8()?;
        let clear = r.lp()?;
        let nonce = r.array()?;
        let ciphertext = r.lp()?;
        r.finish()?;
        Ok(Frame {
            head,
            author,
            generation,
            wire_type,
            clear,
            nonce,
            aad: &body[..body.len() - ciphertext.len() - 4],
            ciphertext,
            body,
            signature,
        })
    }

    /// Appends one entry and says what it did.
    pub fn push(&mut self, chain: &Chain, entry: &[u8]) -> Result<Verdict, VssError> {
        let frame = self.frame(entry)?;
        let action = match DossierAction::read(frame.wire_type, frame.clear) {
            Err(VssError::UpdateRequired) => return Err(VssError::UpdateRequired),
            other => other,
        };
        let verdict = match action {
            Err(_) => Verdict::Void(VoidReason::Payload),
            Ok(_) if !verifies(&frame.author, frame.body, frame.signature) => {
                Verdict::Void(VoidReason::Signature)
            }
            // Before the head: a stranger's entry must neither stop a replay nor raise an alarm.
            Ok(_) if !self.may_write(&frame.author) => Verdict::Void(VoidReason::Author),
            Ok(action) => match chain.contains(&frame.head) {
                None => return Err(VssError::ChainBehind),
                Some(false) => {
                    log::error!(
                        "[VSS] dossier entry {} quotes a referent chain that is not ours",
                        self.length()
                    );
                    self.forks.push(self.length());
                    Verdict::Void(VoidReason::Head)
                }
                Some(true) => match self.apply(chain, &frame, action) {
                    Ok(()) => {
                        self.quoted = frame.head.length;
                        self.note_arrivals(chain, frame.head.length);
                        Verdict::Applied
                    }
                    Err(reason) => Verdict::Void(reason),
                },
            },
        };
        if let Verdict::Void(reason) = verdict {
            log::warn!("[VSS] dossier entry {} is void: {reason:?}", self.length());
        }
        self.hashes.push(sha256(entry));
        self.verdicts.push(verdict);
        Ok(verdict)
    }

    /// Whether a key is the one this log was opened for, or holds the current dossier key.
    fn may_write(&self, author: &Bytes32) -> bool {
        match self.generations.last() {
            None => dossier_id(author) == self.id,
            Some(current) => current.readers.contains(author),
        }
    }

    fn apply(
        &mut self,
        chain: &Chain,
        frame: &Frame,
        action: DossierAction,
    ) -> Result<(), VoidReason> {
        let seq = self.length();
        let at = frame.head.length;
        if at < self.quoted {
            return Err(VoidReason::Head);
        }
        let empty = frame.ciphertext.is_empty() && frame.nonce == [0; NONCE_BYTES];
        if action.has_text() == empty {
            return Err(VoidReason::Payload);
        }
        if let DossierAction::Open {
            hpke,
            access,
            form,
            excluded,
            key,
        } = action
        {
            if seq != 0 {
                return Err(VoidReason::Subject);
            }
            if is_dead(&hpke) {
                return Err(VoidReason::Device);
            }
            let root = chain.root_at(at);
            if root.is_none_or(|root| excluded.accounts.contains(root))
                || !chain.may_keep(at, &excluded.kept, &excluded)
            {
                return Err(VoidReason::Subject);
            }
            let depositor = ReaderKey {
                id: frame.author,
                hpke,
            };
            self.check_new_key(chain, at, frame, &key, &depositor, &excluded)?;
            // A report nobody but its author can open is refused, so they learn it before they leave.
            if key.seals.len() < 2 {
                return Err(VoidReason::Readers);
            }
            self.depositor = Some(depositor);
            self.filer = Some(frame.author);
            self.access = Some(access);
            self.form = form;
            self.excluded = excluded;
            self.generations.push(Generation::new(key));
            self.keep_text(frame, Author::Depositor);
            return Ok(());
        }
        let depositor = self.depositor.ok_or(VoidReason::Author)?;
        let author = if frame.author == depositor.id {
            Author::Depositor
        } else {
            let account = chain
                .account_at(&frame.author, at)
                .ok_or(VoidReason::Author)?;
            Author::Referent(account.to_string())
        };
        let current = self.generations.len() as u32 - 1;
        let makes_key = matches!(
            action,
            DossierAction::Exclude { .. }
                | DossierAction::Rekey { .. }
                | DossierAction::RotateDepositor { .. }
        );
        if !makes_key && frame.generation != current {
            return Err(VoidReason::Generation);
        }
        match action {
            DossierAction::Open { .. } => unreachable!("handled above"),
            DossierAction::Message => {
                // A text sealed while somebody no longer owed can still read it must not stand.
                if self.has_stale_reader(chain, at) {
                    return Err(VoidReason::Readers);
                }
                self.keep_text(frame, author);
            }
            DossierAction::Admit { reader, history } => {
                let owed = self.owed_at(chain, at, &depositor, &self.excluded);
                if !owed.iter().any(|r| r.id == reader) {
                    return Err(VoidReason::Readers);
                }
                if !history.covers(current) || history.missing.contains(&current) {
                    return Err(VoidReason::Generation);
                }
                self.hand_over(reader, history);
            }
            DossierAction::Exclude { account, kept, key } => {
                if author != Author::Depositor {
                    return Err(VoidReason::Authority);
                }
                if chain.root_at(at) == Some(account.as_str())
                    || self.excluded.accounts.contains(&account)
                {
                    return Err(VoidReason::Subject);
                }
                let mut excluded = self.excluded.clone();
                excluded.accounts.insert(account);
                if !chain.may_keep(at, &kept, &excluded) {
                    return Err(VoidReason::Subject);
                }
                excluded.kept.extend(kept);
                self.check_new_key(chain, at, frame, &key, &depositor, &excluded)?;
                self.excluded = excluded;
                self.generations.push(Generation::new(key));
            }
            DossierAction::Rekey { key } => {
                self.check_new_key(chain, at, frame, &key, &depositor, &self.excluded)?;
                self.generations.push(Generation::new(key));
            }
            DossierAction::RotateDepositor {
                id,
                hpke,
                access,
                accepted,
                key,
                history,
            } => {
                if author != Author::Depositor {
                    return Err(VoidReason::Authority);
                }
                let message = rotation_bytes(&self.dispositif, &self.id, &id, &hpke);
                if id == depositor.id || is_dead(&hpke) || !verifies(&id, &message, &accepted) {
                    return Err(VoidReason::Device);
                }
                if !history.covers(current) {
                    return Err(VoidReason::Generation);
                }
                let new = ReaderKey { id, hpke };
                self.check_new_key(chain, at, frame, &key, &new, &self.excluded)?;
                self.hand_over(id, history);
                self.depositor = Some(new);
                self.access = Some(access);
                self.generations.push(Generation::new(key));
            }
            DossierAction::SealFault { generation } => {
                if generation > current {
                    return Err(VoidReason::Generation);
                }
                self.faults.push((frame.author, generation));
            }
        }
        Ok(())
    }

    /// Records who reads the dossier for the first time: the depositor is told, and may exclude them.
    fn note_arrivals(&mut self, chain: &Chain, at: u32) {
        let seq = self.length();
        let Some(current) = self.generations.last() else {
            return;
        };
        let now: BTreeSet<&str> = current
            .readers
            .iter()
            .filter_map(|id| chain.account_at(id, at))
            .collect();
        for account in now {
            if self.known.insert(account.to_string()) && seq > 0 {
                self.arrivals.push((seq, account.to_string()));
            }
        }
    }

    fn hand_over(&mut self, reader: Bytes32, history: History) {
        for (generation, sealed) in history.seals {
            let generation = &mut self.generations[generation as usize];
            generation.readers.insert(reader);
            generation.seals.entry(reader).or_default().push(sealed);
        }
    }

    fn keep_text(&mut self, frame: &Frame, author: Author) {
        self.texts.push(Sealed {
            seq: self.length(),
            author,
            generation: frame.generation,
            nonce: frame.nonce,
            aad: frame.aad.to_vec(),
            ciphertext: frame.ciphertext.to_vec(),
        });
    }

    /// A new key must be the next one, sealed to EXACTLY the readers owed: nobody left out, nobody
    /// slipped in, in one order.
    fn check_new_key(
        &self,
        chain: &Chain,
        at: u32,
        frame: &Frame,
        key: &NewGeneration,
        depositor: &ReaderKey,
        excluded: &Exclusions,
    ) -> Result<(), VoidReason> {
        if frame.generation != self.generations.len() as u32 {
            return Err(VoidReason::Generation);
        }
        let owed = self.owed_at(chain, at, depositor, excluded);
        if !key
            .seals
            .iter()
            .map(|(id, _)| *id)
            .eq(owed.iter().map(|r| r.id))
        {
            return Err(VoidReason::Readers);
        }
        Ok(())
    }

    fn owed_at(
        &self,
        chain: &Chain,
        at: u32,
        depositor: &ReaderKey,
        excluded: &Exclusions,
    ) -> Vec<ReaderKey> {
        let mut owed = chain.owed(at, excluded);
        owed.push(*depositor);
        owed.sort_unstable();
        owed
    }

    fn has_stale_reader(&self, chain: &Chain, at: u32) -> bool {
        let (Some(depositor), Some(current)) = (self.depositor, self.generations.last()) else {
            return false;
        };
        let owed: BTreeSet<Bytes32> = self
            .owed_at(chain, at, &depositor, &self.excluded)
            .into_iter()
            .map(|r| r.id)
            .collect();
        !current.readers.is_subset(&owed)
    }

    /// Whether somebody who should no longer read still holds the current key. Read from the state
    /// at every write, and by any referent's app that meets the dossier.
    pub fn needs_rekey(&self, chain: &Chain) -> bool {
        self.has_stale_reader(chain, chain.length())
    }

    /// The handover still to do by `holder`: the readers owed who lack a key `holder` has. A newcomer
    /// named by a rekey holds the last key and nothing before it, so the last one is no answer; and a key
    /// nobody has left is not asked for for ever.
    pub fn owed_admissions(&self, chain: &Chain, holder: &Bytes32) -> Vec<Bytes32> {
        let Some(depositor) = self.depositor else {
            return Vec::new();
        };
        self.owed_at(chain, chain.length(), &depositor, &self.excluded)
            .into_iter()
            .map(|r| r.id)
            .filter(|id| {
                self.generations
                    .iter()
                    .any(|g| g.readers.contains(holder) && !g.readers.contains(id))
            })
            .collect()
    }

    /// Opens one key for a reader. [`VssError::SealFault`] when every seal made to them is wrong.
    pub(super) fn open_key(&self, generation: u32, reader: &VssKeys) -> Result<Secret32, VssError> {
        let place = KeyPlace {
            log_label: DOSSIER_LABEL,
            dossier: &self.id,
            generation,
        };
        let found = self
            .generations
            .get(generation as usize)
            .ok_or(VssError::Refused)?;
        let seals = found.seals.get(&reader.id()).ok_or(VssError::Refused)?;
        seals
            .iter()
            .rev()
            .find_map(|sealed| place.open(reader, &found.commitment, sealed).ok())
            .ok_or(VssError::SealFault)
    }

    /// Decrypts one text.
    pub fn read_text(
        &self,
        text: &Sealed,
        reader: &VssKeys,
    ) -> Result<Zeroizing<Vec<u8>>, VssError> {
        let key = self.open_key(text.generation, reader)?;
        open_content(&key, &text.nonce, &text.aad, &text.ciphertext)
    }

    /// The report, then the messages, in order.
    pub fn texts(&self) -> &[Sealed] {
        &self.texts
    }

    pub fn length(&self) -> u32 {
        self.hashes.len() as u32
    }

    pub fn id(&self) -> &Bytes32 {
        &self.id
    }

    pub fn excluded(&self) -> &Exclusions {
        &self.excluded
    }

    /// The hash of the form version the report was filed under.
    pub fn form(&self) -> &Bytes32 {
        &self.form
    }

    /// The depositor's key now. A returning depositor refuses a log where it is not theirs.
    pub fn depositor(&self) -> Option<&Bytes32> {
        self.depositor.as_ref().map(|d| &d.id)
    }

    /// What the filer's Canari device signed if the report says whose it is (identified mode), or
    /// None before the report is in the log.
    pub fn identity_claim(&self, account: &str, device: &str) -> Option<Vec<u8>> {
        let filer = self.filer.as_ref()?;
        Some(identity_bytes(&self.dispositif, filer, account, device))
    }

    pub fn access(&self) -> Option<&Access> {
        self.access.as_ref()
    }

    /// Who holds the current key.
    pub fn readers(&self) -> Vec<Bytes32> {
        self.generations
            .last()
            .map(|g| g.readers.iter().copied().collect())
            .unwrap_or_default()
    }

    /// `(reader, generation)` of every seal reported faulty.
    pub fn faults(&self) -> &[(Bytes32, u32)] {
        &self.faults
    }

    /// Whether `reader` opens the current key, without which they can write no message.
    pub fn holds_key(&self, reader: &VssKeys) -> bool {
        self.open_key(self.current_generation(), reader).is_ok()
    }

    /// The keys sealed to `reader` that do not open and that they have not told of yet.
    pub fn untold_faults(&self, reader: &VssKeys) -> Vec<u32> {
        (0..self.next_generation())
            .filter(|g| matches!(self.open_key(*g, reader), Err(VssError::SealFault)))
            .filter(|g| !self.faults.contains(&(reader.id(), *g)))
            .collect()
    }

    /// `(entry, account)` of everybody who began to read after the report was filed.
    pub fn arrivals(&self) -> &[(u32, String)] {
        &self.arrivals
    }

    /// The entries quoting a referent chain that is not ours: two histories of who reads exist.
    pub fn forks(&self) -> &[u32] {
        &self.forks
    }

    pub fn verdicts(&self) -> &[Verdict] {
        &self.verdicts
    }

    // -----------------------------------------------------------------------------------------
    // Writing. Every writer judges its own entry on the state it holds before handing it over, so a
    // writer that lost the race calls it again and its intent is judged again.
    // -----------------------------------------------------------------------------------------

    /// Signs an entry and hands it over only if it would stand.
    fn finish(
        &self,
        chain: &Chain,
        author: &VssKeys,
        generation: u32,
        action: &DossierAction,
        text: Option<(&Secret32, &[u8])>,
    ) -> Result<Vec<u8>, VssError> {
        let entry = self.sign_entry(chain, author, generation, action, text)?;
        match self.clone().push(chain, &entry)? {
            Verdict::Applied => Ok(entry),
            Verdict::Void(reason) => Err(VssError::WouldBeVoid(reason)),
        }
    }

    pub(super) fn sign_entry(
        &self,
        chain: &Chain,
        author: &VssKeys,
        generation: u32,
        action: &DossierAction,
        text: Option<(&Secret32, &[u8])>,
    ) -> Result<Vec<u8>, VssError> {
        let mut entry = labelled(DOSSIER_LABEL);
        let head = chain.head();
        entry.extend_from_slice(&self.dispositif);
        entry.extend_from_slice(&self.id);
        put_u32(&mut entry, self.length());
        entry.extend_from_slice(&self.hashes.last().copied().unwrap_or_default());
        put_u32(&mut entry, head.length);
        entry.extend_from_slice(&head.hash);
        entry.extend_from_slice(&author.id());
        put_u32(&mut entry, generation);
        entry.push(action.wire_type());
        put_lp(&mut entry, &action.clear());
        match text {
            Some((key, text)) => {
                let nonce = random::<NONCE_BYTES>()?;
                entry.extend_from_slice(&nonce);
                let ciphertext = seal_content(key, &nonce, &entry, text)?;
                put_lp(&mut entry, &ciphertext);
            }
            None => {
                entry.extend_from_slice(&[0; NONCE_BYTES]);
                put_lp(&mut entry, &[]);
            }
        }
        let signature = author.sign(&entry);
        entry.extend_from_slice(&signature);
        Ok(entry)
    }

    pub(super) fn new_key(
        &self,
        chain: &Chain,
        depositor: &ReaderKey,
        excluded: &Exclusions,
    ) -> Result<(Secret32, NewGeneration), VssError> {
        let place = KeyPlace {
            log_label: DOSSIER_LABEL,
            dossier: &self.id,
            generation: self.generations.len() as u32,
        };
        let key: Secret32 = Zeroizing::new(random()?);
        let seals = self
            .owed_at(chain, chain.length(), depositor, excluded)
            .iter()
            .map(|r| Ok((r.id, place.seal(&r.id, &r.hpke, &key)?)))
            .collect::<Result<_, VssError>>()?;
        let commitment = place.commitment(&key);
        Ok((key, NewGeneration { commitment, seals }))
    }

    fn depositor_key(&self) -> Result<ReaderKey, VssError> {
        self.depositor.ok_or(VssError::BrokenChain)
    }

    fn next_generation(&self) -> u32 {
        self.generations.len() as u32
    }

    fn current_generation(&self) -> u32 {
        self.next_generation() - 1
    }

    /// Files a report: the dossier's id and its first entry.
    pub fn write_open(
        chain: &Chain,
        depositor: &DepositorSecrets,
        form: Bytes32,
        excluded: &Exclusions,
        answers: &[u8],
    ) -> Result<(Bytes32, Vec<u8>), VssError> {
        if !excluded.accounts.iter().all(|a| is_canonical_account(a)) {
            return Err(VssError::Malformed);
        }
        let me = ReaderKey {
            id: depositor.keys.id(),
            hpke: depositor.keys.hpke_public(),
        };
        let dossier = Self::empty(chain, dossier_id(&me.id));
        let (secret, key) = dossier.new_key(chain, &me, excluded)?;
        let action = DossierAction::Open {
            hpke: me.hpke,
            access: Access {
                locator: depositor.locator,
                token_hash: depositor.token_hash(),
            },
            form,
            excluded: excluded.clone(),
            key,
        };
        let entry = dossier.finish(chain, &depositor.keys, 0, &action, Some((&secret, answers)))?;
        Ok((dossier.id, entry))
    }

    /// Writes a chat message. [`VssError::RekeyFirst`] when somebody no longer owed could read it.
    pub fn write_message(
        &self,
        chain: &Chain,
        author: &VssKeys,
        text: &[u8],
    ) -> Result<Vec<u8>, VssError> {
        if self.needs_rekey(chain) {
            return Err(VssError::RekeyFirst);
        }
        let generation = self.current_generation();
        let key = self.open_key(generation, author)?;
        self.finish(
            chain,
            author,
            generation,
            &DossierAction::Message,
            Some((&key, text)),
        )
    }

    /// Seals to `target` every key `holder` opens, and names the others.
    fn history_for(&self, holder: &VssKeys, target: &ReaderKey) -> Result<History, VssError> {
        let mut history = History::default();
        for generation in 0..self.next_generation() {
            match self.open_key(generation, holder) {
                Ok(key) => {
                    let place = KeyPlace {
                        log_label: DOSSIER_LABEL,
                        dossier: &self.id,
                        generation,
                    };
                    history
                        .seals
                        .push((generation, place.seal(&target.id, &target.hpke, &key)?));
                }
                Err(e) => {
                    log::warn!(
                        "[VSS] generation {generation} is not held, handed over without it: {e}"
                    );
                    history.missing.push(generation);
                }
            }
        }
        Ok(history)
    }

    /// Gives an owed reader every key this writer holds: the handover, or the repair of a seal.
    pub fn write_admit(
        &self,
        chain: &Chain,
        author: &VssKeys,
        reader: &Bytes32,
    ) -> Result<Vec<u8>, VssError> {
        let target = self
            .owed_at(
                chain,
                chain.length(),
                &self.depositor_key()?,
                &self.excluded,
            )
            .into_iter()
            .find(|r| r.id == *reader)
            .ok_or(VssError::WouldBeVoid(VoidReason::Readers))?;
        let action = DossierAction::Admit {
            reader: *reader,
            history: self.history_for(author, &target)?,
        };
        self.finish(chain, author, self.current_generation(), &action, None)
    }

    /// Changes the key for exactly the readers owed now.
    pub fn write_rekey(&self, chain: &Chain, author: &VssKeys) -> Result<Vec<u8>, VssError> {
        let (_, key) = self.new_key(chain, &self.depositor_key()?, &self.excluded)?;
        let action = DossierAction::Rekey { key };
        self.finish(chain, author, self.next_generation(), &action, None)
    }

    /// Excludes an account for ever, and changes the key in the same entry. `kept`: see [`Exclusions`].
    pub fn write_exclude(
        &self,
        chain: &Chain,
        depositor: &VssKeys,
        account: &str,
        kept: &BTreeSet<Bytes32>,
    ) -> Result<Vec<u8>, VssError> {
        let mut excluded = self.excluded.clone();
        excluded.accounts.insert(account.to_string());
        excluded.kept.extend(kept);
        let (_, key) = self.new_key(chain, &self.depositor_key()?, &excluded)?;
        let action = DossierAction::Exclude {
            account: account.to_string(),
            kept: kept.clone(),
            key,
        };
        self.finish(chain, depositor, self.next_generation(), &action, None)
    }

    /// Replaces the follow-up code: the old one opens nothing written after, the new one everything.
    pub fn write_rotation(
        &self,
        chain: &Chain,
        old: &VssKeys,
        new: &DepositorSecrets,
    ) -> Result<Vec<u8>, VssError> {
        let me = ReaderKey {
            id: new.keys.id(),
            hpke: new.keys.hpke_public(),
        };
        let (_, key) = self.new_key(chain, &me, &self.excluded)?;
        let message = rotation_bytes(&self.dispositif, &self.id, &me.id, &me.hpke);
        let action = DossierAction::RotateDepositor {
            id: me.id,
            hpke: me.hpke,
            access: Access {
                locator: new.locator,
                token_hash: new.token_hash(),
            },
            accepted: new.keys.sign(&message),
            key,
            history: self.history_for(old, &me)?,
        };
        self.finish(chain, old, self.next_generation(), &action, None)
    }

    /// Says that a key sealed to this reader is not the one committed to.
    pub fn write_seal_fault(
        &self,
        chain: &Chain,
        author: &VssKeys,
        generation: u32,
    ) -> Result<Vec<u8>, VssError> {
        let action = DossierAction::SealFault { generation };
        self.finish(chain, author, self.current_generation(), &action, None)
    }
}

/// What an account's Canari device signs to say "this report is mine" (identified mode). It names the
/// dossier and the depositor's key, so it proves nothing about any other.
pub fn identity_bytes(
    dispositif: &DispositifId,
    depositor: &Bytes32,
    account: &str,
    device: &str,
) -> Vec<u8> {
    let mut out = labelled(IDENTITY_LABEL);
    out.extend_from_slice(dispositif);
    out.extend_from_slice(&dossier_id(depositor));
    put_lp(&mut out, account.as_bytes());
    put_lp(&mut out, device.as_bytes());
    out.extend_from_slice(depositor);
    out
}

pub(super) fn rotation_bytes(
    dispositif: &DispositifId,
    dossier: &Bytes32,
    id: &Bytes32,
    hpke: &Bytes32,
) -> Vec<u8> {
    let mut out = labelled(ROTATE_LABEL);
    for part in [&dispositif[..], dossier, id, hpke] {
        out.extend_from_slice(part);
    }
    out
}
