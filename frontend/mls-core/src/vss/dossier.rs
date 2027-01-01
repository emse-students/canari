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
    DepositorSecrets, KeyPlace, NONCE_BYTES, SEAL_BYTES, Seal, SealingKey, Secret32, VssKeys,
    is_dead, open_content, put_sealing_key, random, read_seal, read_sealing_key, seal_content,
    verifies,
};
use super::{Verdict, VoidReason, VssError};

/// The version of the format AND of the rules.
pub const DOSSIER_LABEL: &[u8] = b"canari-vss-dossier-v2";
/// The referents' notes on a dossier: the same format, plus the main log's head, under rules of its own
/// (`docs/wiki/protocols/vss-notes.md`).
pub const NOTES_LABEL: &[u8] = b"canari-vss-notes-v2";
/// The classical labels, sealed over X25519 alone: read as [`VssError::RetiredFormat`].
const RETIRED_LABELS: [&[u8]; 2] = [b"canari-vss-dossier-v1", b"canari-vss-notes-v1"];
const DOSSIER_ID_LABEL: &[u8] = b"canari-vss-dossier-id-v1";
const ROTATE_LABEL: &[u8] = b"canari-vss-rotate-v2";
const IDENTITY_LABEL: &[u8] = b"canari-vss-identity-v1";
const SIGNATURE_BYTES: usize = 64;
/// The longest retention a closure or an extension may name, in years: a bound on how long a referents'
/// decision can keep a depositor's report.
pub const MAX_RETENTION_YEARS: u32 = 30;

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
            .map(|_| Ok((r.array()?, read_seal(r)?)))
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
            .map(|_| Ok((r.u32()?, read_seal(r)?)))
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

/// Which of a dossier's two logs a [`Dossier`] judges.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LogKind {
    /// The report and the talk, read by the depositor and the referents.
    Main,
    /// The referents' notes, never sealed to the depositor.
    Notes,
}

impl LogKind {
    fn label(self) -> &'static [u8] {
        match self {
            Self::Main => DOSSIER_LABEL,
            Self::Notes => NOTES_LABEL,
        }
    }
}

/// What a notes log reads of its dossier's main log: the hash after each entry, and who was excluded
/// after each. Taken from the main log the judge holds at every call, never kept across calls.
#[derive(Debug, Clone, Default)]
pub(super) struct MainLog {
    hashes: Vec<Bytes32>,
    exclusions: Vec<(u32, Exclusions)>,
}

impl MainLog {
    pub(super) fn of(main: &Dossier) -> Self {
        Self {
            hashes: main.hashes.clone(),
            exclusions: main.exclusions.clone(),
        }
    }

    fn length(&self) -> u32 {
        self.hashes.len() as u32
    }

    fn head(&self) -> Head {
        Head {
            length: self.length(),
            hash: self.hashes.last().copied().unwrap_or_default(),
        }
    }

    /// `None` when the head is past what is held, else whether it is a head of this log.
    fn contains(&self, head: &Head) -> Option<bool> {
        if head.length > self.length() {
            return None;
        }
        Some(head.length > 0 && self.hashes[head.length as usize - 1] == head.hash)
    }

    /// Who the main log excluded once its first `length` entries were in.
    fn excluded_at(&self, length: u32) -> Exclusions {
        self.exclusions
            .iter()
            .rev()
            .find(|(at, _)| *at <= length)
            .map(|(_, excluded)| excluded.clone())
            .unwrap_or_default()
    }
}

/// What an entry does. The discriminants are the wire types.
#[derive(Debug, Clone)]
pub(super) enum DossierAction {
    Open {
        seal_key: Box<SealingKey>,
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
        seal_key: Box<SealingKey>,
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
    /// The first entry of a notes log: its first key, sealed to the referents owed, and a first note.
    OpenNotes {
        key: NewGeneration,
    },
    /// A referent says they handle the dossier. The author is the referent: nothing else to say.
    TakeCharge,
    /// A referent closes the dossier: the retention in years, from the scheme's published document.
    Close {
        years: u32,
    },
    /// A referent takes a closed dossier up again.
    Reopen,
    /// The referents' decision to keep a closed dossier longer: the NEW total of years.
    ExtendRetention {
        years: u32,
    },
    /// The depositor tells the referents to stop acting. The dossier stays readable.
    Withdraw,
    /// The depositor asks for the dossier to be erased after the scheme's delay.
    EraseRequest,
    /// The depositor takes the erase back, from any device or with the code.
    EraseCancel,
    /// The depositor grants (or takes back) the right to export: the scope is in the ciphertext.
    Consent {
        granted: bool,
    },
    /// A referent records an export made on their phone after a consent: what was exported is in the
    /// ciphertext.
    ExportRecord,
}

/// A retention in whole years, between 1 and [`MAX_RETENTION_YEARS`]: another number does not parse.
fn read_years(r: &mut Reader) -> Result<u32, VssError> {
    match r.u32()? {
        years @ 1..=MAX_RETENTION_YEARS => Ok(years),
        _ => Err(VssError::Malformed),
    }
}

impl DossierAction {
    fn wire_type(&self) -> u8 {
        match self {
            Self::Open { .. } | Self::OpenNotes { .. } => 1,
            Self::Message => 2,
            Self::Admit { .. } => 3,
            Self::Exclude { .. } => 4,
            Self::Rekey { .. } => 5,
            Self::RotateDepositor { .. } => 6,
            Self::SealFault { .. } => 7,
            Self::TakeCharge => 8,
            Self::Close { .. } => 9,
            Self::Reopen => 10,
            Self::ExtendRetention { .. } => 11,
            Self::Withdraw => 12,
            Self::EraseRequest => 13,
            Self::EraseCancel => 14,
            Self::Consent { .. } => 15,
            Self::ExportRecord => 16,
        }
    }

    /// Whether the entry carries an encrypted text.
    fn has_text(&self) -> bool {
        matches!(
            self,
            Self::Open { .. }
                | Self::OpenNotes { .. }
                | Self::Message
                | Self::Consent { .. }
                | Self::ExportRecord
        )
    }

    fn clear(&self) -> Vec<u8> {
        let mut out = Vec::new();
        let put_access = |out: &mut Vec<u8>, access: &Access| {
            out.extend_from_slice(&access.locator);
            out.extend_from_slice(&access.token_hash);
        };
        match self {
            Self::Open {
                seal_key,
                access,
                form,
                excluded,
                key,
            } => {
                put_sealing_key(&mut out, seal_key);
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
                seal_key,
                access,
                accepted,
                key,
                history,
            } => {
                out.extend_from_slice(id);
                put_sealing_key(&mut out, seal_key);
                put_access(&mut out, access);
                out.extend_from_slice(accepted);
                key.write(&mut out);
                history.write(&mut out);
            }
            Self::SealFault { generation } => put_u32(&mut out, *generation),
            Self::OpenNotes { key } => key.write(&mut out),
            Self::Close { years } | Self::ExtendRetention { years } => put_u32(&mut out, *years),
            Self::Consent { granted } => out.push(u8::from(*granted)),
            Self::TakeCharge
            | Self::Reopen
            | Self::Withdraw
            | Self::EraseRequest
            | Self::EraseCancel
            | Self::ExportRecord => {}
        }
        out
    }

    /// Reads an action of `kind`'s log. A notes log has no exclusion and no depositor: those types are
    /// malformed there, and its type 1 opens it.
    fn read(kind: LogKind, wire_type: u8, clear: &[u8]) -> Result<Self, VssError> {
        let mut r = Reader::new(clear);
        let read_access = |r: &mut Reader| -> Result<Access, VssError> {
            Ok(Access {
                locator: r.array()?,
                token_hash: r.array()?,
            })
        };
        let action = match (kind, wire_type) {
            (LogKind::Notes, 1) => Self::OpenNotes {
                key: NewGeneration::read(&mut r)?,
            },
            (LogKind::Notes, 4 | 6 | 8..=16) => return Err(VssError::Malformed),
            (_, 1) => {
                let seal_key = Box::new(read_sealing_key(&mut r)?);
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
                    seal_key,
                    access,
                    form,
                    excluded: Exclusions { accounts, kept },
                    key: NewGeneration::read(&mut r)?,
                }
            }
            (_, 2) => Self::Message,
            (_, 3) => Self::Admit {
                reader: r.array()?,
                history: History::read(&mut r)?,
            },
            (_, 4) => Self::Exclude {
                account: r.account()?,
                kept: read_kept(&mut r)?,
                key: NewGeneration::read(&mut r)?,
            },
            (_, 5) => Self::Rekey {
                key: NewGeneration::read(&mut r)?,
            },
            (_, 6) => Self::RotateDepositor {
                id: r.array()?,
                seal_key: Box::new(read_sealing_key(&mut r)?),
                access: read_access(&mut r)?,
                accepted: r.array()?,
                key: NewGeneration::read(&mut r)?,
                history: History::read(&mut r)?,
            },
            (_, 7) => Self::SealFault {
                generation: r.u32()?,
            },
            (_, 8) => Self::TakeCharge,
            (_, 9) => Self::Close {
                years: read_years(&mut r)?,
            },
            (_, 10) => Self::Reopen,
            (_, 11) => Self::ExtendRetention {
                years: read_years(&mut r)?,
            },
            (_, 12) => Self::Withdraw,
            (_, 13) => Self::EraseRequest,
            (_, 14) => Self::EraseCancel,
            (_, 15) => Self::Consent {
                granted: match r.u8()? {
                    0 => false,
                    1 => true,
                    _ => return Err(VssError::Malformed),
                },
            },
            (_, 16) => Self::ExportRecord,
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

/// What a sealed text is: the report, a chat message, or one of the two entries of an export.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextKind {
    Report,
    Message,
    /// The depositor grants the right to export; the text says to what extent.
    Consent,
    /// The depositor takes a consent back.
    ConsentRevoked,
    /// A referent records an export; the text says what was exported.
    Export,
}

impl TextKind {
    /// The name a screen branches on.
    pub fn name(self) -> &'static str {
        match self {
            Self::Report => "report",
            Self::Message => "message",
            Self::Consent => "consent",
            Self::ConsentRevoked => "consent-revoked",
            Self::Export => "export",
        }
    }
}

/// Where a dossier stands for the people acting on it, read from its log (never from a clock).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaseState {
    /// Filed, and nobody has said they handle it.
    Received,
    /// A referent handles it.
    Taken(String),
    /// A referent closed it, for `years` years of retention.
    Closed { by: String, years: u32 },
    /// The depositor told the referents to stop acting.
    Withdrawn,
}

/// One entry of the life cycle, for the screens: who did what at which entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LifeEvent {
    pub seq: u32,
    /// None for the depositor.
    pub account: Option<String>,
    pub kind: &'static str,
    pub years: Option<u32>,
}

/// An entry with a text: the report, or a message.
#[derive(Debug, Clone)]
pub struct Sealed {
    pub seq: u32,
    pub author: Author,
    pub kind: TextKind,
    pub generation: u32,
    nonce: [u8; NONCE_BYTES],
    aad: Vec<u8>,
    ciphertext: Vec<u8>,
}

/// A replayed dossier.
#[derive(Debug, Clone)]
pub struct Dossier {
    kind: LogKind,
    /// For a notes log, its dossier's main log as the last call gave it.
    main: MainLog,
    /// For a notes log, the highest main log length quoted by an entry that stands.
    main_quoted: u32,
    /// For a main log, who was excluded once each exclusion was in: `(length, excluded)`.
    exclusions: Vec<(u32, Exclusions)>,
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
    case: CaseState,
    /// Whether an erase was asked for and not taken back.
    erase_pending: bool,
    /// Whether the depositor's consent to an export is standing (one consent, one export).
    consent_open: bool,
    life: Vec<LifeEvent>,
}

struct Frame<'a> {
    head: Head,
    /// The main log's head, quoted by a notes entry alone.
    main_head: Option<Head>,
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
        Self::empty_of(LogKind::Main, chain, id)
    }

    pub(super) fn empty_of(kind: LogKind, chain: &Chain, id: Bytes32) -> Self {
        Self {
            kind,
            main: MainLog::default(),
            main_quoted: 0,
            exclusions: Vec::new(),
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
            case: CaseState::Received,
            erase_pending: false,
            consent_open: false,
            life: Vec::new(),
        }
    }

    fn frame<'a>(&self, entry: &'a [u8]) -> Result<Frame<'a>, VssError> {
        if entry.len() < SIGNATURE_BYTES {
            return Err(VssError::Malformed);
        }
        let (body, signature) = entry.split_at(entry.len() - SIGNATURE_BYTES);
        let mut r = Reader::new(body);
        let label = r.lp()?;
        if label != self.kind.label() {
            if RETIRED_LABELS.contains(&label) {
                log::warn!("[VSS] a log of the classical format - refused");
                return Err(VssError::RetiredFormat);
            }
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
        let main_head = match self.kind {
            LogKind::Main => None,
            LogKind::Notes => Some(Head {
                length: r.u32()?,
                hash: r.array()?,
            }),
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
            main_head,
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
        let action = match DossierAction::read(self.kind, frame.wire_type, frame.clear) {
            Err(e @ (VssError::UpdateRequired | VssError::UnknownSuite)) => return Err(e),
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
                Some(true) => match self.main_known(&frame)? {
                    false => Verdict::Void(VoidReason::Head),
                    true => match self.apply(chain, &frame, action) {
                        Ok(()) => {
                            self.quoted = frame.head.length;
                            if let Some(main) = frame.main_head {
                                self.main_quoted = main.length;
                            }
                            self.note_arrivals(chain, frame.head.length);
                            Verdict::Applied
                        }
                        Err(reason) => Verdict::Void(reason),
                    },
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

    /// For a notes entry, whether the main log head it quotes is one of the main log held: past it is
    /// [`VssError::ChainBehind`], another history a fork. A main entry quotes none.
    fn main_known(&mut self, frame: &Frame) -> Result<bool, VssError> {
        let Some(head) = frame.main_head else {
            return Ok(true);
        };
        match self.main.contains(&head) {
            None => Err(VssError::ChainBehind),
            Some(true) => Ok(true),
            Some(false) => {
                log::error!(
                    "[VSS] notes entry {} quotes a main log that is not ours",
                    self.length()
                );
                self.forks.push(self.length());
                Ok(false)
            }
        }
    }

    /// Whether a key is the one this log was opened for, or holds the current dossier key. A notes log
    /// is opened by a referent its first entry names: judged with the chain, in `apply`.
    fn may_write(&self, author: &Bytes32) -> bool {
        match (self.generations.last(), self.kind) {
            (None, LogKind::Main) => dossier_id(author) == self.id,
            (None, LogKind::Notes) => true,
            (Some(current), _) => current.readers.contains(author),
        }
    }

    /// Who the entries of this log are owed to besides the referents: the depositor of a main log.
    fn log_reader(&self) -> Option<ReaderKey> {
        match self.kind {
            LogKind::Main => self.depositor,
            LogKind::Notes => None,
        }
    }

    /// The exclusions in force now: a main log's own, the main log's for a notes log.
    fn excluded_now(&self) -> Exclusions {
        match self.kind {
            LogKind::Main => self.excluded.clone(),
            LogKind::Notes => self.main.excluded_at(self.main.length()),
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
        // A notes entry is judged under the exclusions of the main log head it quotes, never older.
        let main_at = frame.main_head.map(|h| h.length);
        if main_at.is_some_and(|main_at| main_at < self.main_quoted) {
            return Err(VoidReason::Head);
        }
        let excluded = match main_at {
            Some(main_at) => self.main.excluded_at(main_at),
            None => self.excluded.clone(),
        };
        let empty = frame.ciphertext.is_empty() && frame.nonce == [0; NONCE_BYTES];
        if action.has_text() == empty {
            return Err(VoidReason::Payload);
        }
        if let DossierAction::Open {
            seal_key,
            access,
            form,
            excluded,
            key,
        } = action
        {
            if seq != 0 {
                return Err(VoidReason::Subject);
            }
            if is_dead(&seal_key) {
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
                seal_key: *seal_key,
            };
            self.check_new_key(chain, at, frame, &key, Some(&depositor), &excluded)?;
            // A report nobody but its author can open is refused, so they learn it before they leave.
            if key.seals.len() < 2 {
                return Err(VoidReason::Readers);
            }
            self.depositor = Some(depositor);
            self.filer = Some(frame.author);
            self.access = Some(access);
            self.form = form;
            self.exclusions.push((seq + 1, excluded.clone()));
            self.excluded = excluded;
            self.generations.push(Generation::new(key));
            self.keep_text(frame, Author::Depositor, TextKind::Report);
            return Ok(());
        }
        if let DossierAction::OpenNotes { key } = action {
            // Opened once, by the first entry that stands: a void one before it blocks nothing.
            if !self.generations.is_empty() {
                return Err(VoidReason::Subject);
            }
            let account = chain
                .account_at(&frame.author, at)
                .ok_or(VoidReason::Author)?;
            self.check_new_key(chain, at, frame, &key, None, &excluded)?;
            // Opened by a referent the notes are owed to, never by somebody they are kept from.
            if !key.seals.iter().any(|(id, _)| *id == frame.author) {
                return Err(VoidReason::Author);
            }
            self.generations.push(Generation::new(key));
            self.keep_text(
                frame,
                Author::Referent(account.to_string()),
                TextKind::Message,
            );
            return Ok(());
        }
        let depositor = match self.kind {
            LogKind::Main => Some(self.depositor.ok_or(VoidReason::Author)?),
            LogKind::Notes if self.generations.is_empty() => return Err(VoidReason::Author),
            LogKind::Notes => None,
        };
        let author = if depositor.is_some_and(|d| frame.author == d.id) {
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
            DossierAction::Open { .. } | DossierAction::OpenNotes { .. } => {
                unreachable!("handled above")
            }
            DossierAction::Message => {
                // A text sealed while somebody no longer owed can still read it must not stand.
                if self.has_stale_reader(chain, at, &excluded) {
                    return Err(VoidReason::Readers);
                }
                self.keep_text(frame, author, TextKind::Message);
            }
            DossierAction::Admit { reader, history } => {
                let owed = self.owed_at(chain, at, depositor.as_ref(), &excluded);
                if !owed.iter().any(|r| r.id == reader) {
                    return Err(VoidReason::Readers);
                }
                if !history.covers(current) || history.missing.contains(&current) {
                    return Err(VoidReason::Generation);
                }
                self.hand_over(reader, history);
            }
            DossierAction::Exclude { account, kept, key } => {
                let Some(depositor) = depositor.filter(|_| author == Author::Depositor) else {
                    return Err(VoidReason::Authority);
                };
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
                self.check_new_key(chain, at, frame, &key, Some(&depositor), &excluded)?;
                self.exclusions.push((seq + 1, excluded.clone()));
                self.excluded = excluded;
                self.generations.push(Generation::new(key));
            }
            DossierAction::Rekey { key } => {
                self.check_new_key(chain, at, frame, &key, depositor.as_ref(), &excluded)?;
                self.generations.push(Generation::new(key));
            }
            DossierAction::RotateDepositor {
                id,
                seal_key,
                access,
                accepted,
                key,
                history,
            } => {
                let Some(depositor) = depositor.filter(|_| author == Author::Depositor) else {
                    return Err(VoidReason::Authority);
                };
                let message = rotation_bytes(&self.dispositif, &self.id, &id, &seal_key);
                if id == depositor.id || is_dead(&seal_key) || !verifies(&id, &message, &accepted) {
                    return Err(VoidReason::Device);
                }
                if !history.covers(current) {
                    return Err(VoidReason::Generation);
                }
                let new = ReaderKey {
                    id,
                    seal_key: *seal_key,
                };
                self.check_new_key(chain, at, frame, &key, Some(&new), &excluded)?;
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
            life => {
                // A text sealed while somebody no longer owed can still read it must not stand.
                if life.has_text() && self.has_stale_reader(chain, at, &excluded) {
                    return Err(VoidReason::Readers);
                }
                let kind = self.apply_life(seq, &author, &life)?;
                if let Some(kind) = kind {
                    self.keep_text(frame, author, kind);
                }
            }
        }
        Ok(())
    }

    /// The life cycle of a dossier: who may do what, from which state, read from the log alone.
    /// Referents act on the dossier (take, close, reopen, extend, record an export); the depositor alone
    /// withdraws, asks for the erase and takes it back, and consents. Messages are never refused for the
    /// state: after a withdrawal or an erase request the talk goes on (the referents may write before
    /// an erase takes effect). Returns the kind of the text the entry carries, if it carries one.
    fn apply_life(
        &mut self,
        seq: u32,
        author: &Author,
        action: &DossierAction,
    ) -> Result<Option<TextKind>, VoidReason> {
        let referent = match author {
            Author::Referent(account) => Some(account.clone()),
            Author::Depositor => None,
        };
        let by_referent = || referent.clone().ok_or(VoidReason::Authority);
        let by_depositor = || match referent {
            None => Ok(()),
            Some(_) => Err(VoidReason::Authority),
        };
        let mut years = None;
        let (kind, text) = match action {
            DossierAction::TakeCharge => {
                let who = by_referent()?;
                match &self.case {
                    CaseState::Received => {}
                    CaseState::Taken(by) if *by != who => {}
                    _ => return Err(VoidReason::Subject),
                }
                self.case = CaseState::Taken(who);
                ("take-charge", None)
            }
            DossierAction::Close { years: closing } => {
                let who = by_referent()?;
                if !matches!(self.case, CaseState::Received | CaseState::Taken(_)) {
                    return Err(VoidReason::Subject);
                }
                years = Some(*closing);
                self.case = CaseState::Closed {
                    by: who,
                    years: *closing,
                };
                ("close", None)
            }
            DossierAction::Reopen => {
                let who = by_referent()?;
                if !matches!(self.case, CaseState::Closed { .. }) {
                    return Err(VoidReason::Subject);
                }
                self.case = CaseState::Taken(who);
                ("reopen", None)
            }
            DossierAction::ExtendRetention { years: longer } => {
                by_referent()?;
                let CaseState::Closed { by, years: now } = &self.case else {
                    return Err(VoidReason::Subject);
                };
                if longer <= now {
                    return Err(VoidReason::Subject);
                }
                years = Some(*longer);
                self.case = CaseState::Closed {
                    by: by.clone(),
                    years: *longer,
                };
                ("extend-retention", None)
            }
            DossierAction::Withdraw => {
                by_depositor()?;
                if !matches!(self.case, CaseState::Received | CaseState::Taken(_)) {
                    return Err(VoidReason::Subject);
                }
                self.case = CaseState::Withdrawn;
                ("withdraw", None)
            }
            DossierAction::EraseRequest => {
                by_depositor()?;
                if self.erase_pending {
                    return Err(VoidReason::Subject);
                }
                self.erase_pending = true;
                ("erase-request", None)
            }
            DossierAction::EraseCancel => {
                by_depositor()?;
                if !self.erase_pending {
                    return Err(VoidReason::Subject);
                }
                self.erase_pending = false;
                ("erase-cancel", None)
            }
            DossierAction::Consent { granted } => {
                by_depositor()?;
                if self.consent_open == *granted {
                    return Err(VoidReason::Subject);
                }
                self.consent_open = *granted;
                if *granted {
                    ("consent", Some(TextKind::Consent))
                } else {
                    ("consent-revoked", Some(TextKind::ConsentRevoked))
                }
            }
            DossierAction::ExportRecord => {
                by_referent()?;
                if !self.consent_open {
                    return Err(VoidReason::Subject);
                }
                self.consent_open = false;
                ("export", Some(TextKind::Export))
            }
            _ => unreachable!("not a life cycle entry"),
        };
        self.life.push(LifeEvent {
            seq,
            account: referent,
            kind,
            years,
        });
        Ok(text)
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

    fn keep_text(&mut self, frame: &Frame, author: Author, kind: TextKind) {
        self.texts.push(Sealed {
            seq: self.length(),
            author,
            kind,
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
        depositor: Option<&ReaderKey>,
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

    /// The readers a key of this log is owed to at chain length `at`: the referents, and a main log's
    /// depositor (`depositor`, None for a notes log).
    fn owed_at(
        &self,
        chain: &Chain,
        at: u32,
        depositor: Option<&ReaderKey>,
        excluded: &Exclusions,
    ) -> Vec<ReaderKey> {
        let mut owed = chain.owed(at, excluded);
        owed.extend(depositor.copied());
        owed.sort_unstable();
        owed
    }

    /// The readers owed now, at the chain's head.
    fn owed_now(&self, chain: &Chain) -> Vec<ReaderKey> {
        self.owed_at(
            chain,
            chain.length(),
            self.log_reader().as_ref(),
            &self.excluded_now(),
        )
    }

    fn has_stale_reader(&self, chain: &Chain, at: u32, excluded: &Exclusions) -> bool {
        let Some(current) = self.generations.last() else {
            return false;
        };
        if self.kind == LogKind::Main && self.depositor.is_none() {
            return false;
        }
        let owed: BTreeSet<Bytes32> = self
            .owed_at(chain, at, self.log_reader().as_ref(), excluded)
            .into_iter()
            .map(|r| r.id)
            .collect();
        !current.readers.is_subset(&owed)
    }

    /// Whether somebody who should no longer read still holds the current key. Read from the state
    /// at every write, and by any referent's app that meets the dossier.
    pub fn needs_rekey(&self, chain: &Chain) -> bool {
        self.has_stale_reader(chain, chain.length(), &self.excluded_now())
    }

    /// The handover still to do by `holder`: the readers owed who lack a key `holder` has. A newcomer
    /// named by a rekey holds the last key and nothing before it, so the last one is no answer; and a key
    /// nobody has left is not asked for for ever.
    pub fn owed_admissions(&self, chain: &Chain, holder: &Bytes32) -> Vec<Bytes32> {
        if self.kind == LogKind::Main && self.depositor.is_none() {
            return Vec::new();
        }
        self.owed_now(chain)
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
            log_label: self.kind.label(),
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
        !self.generations.is_empty() && self.open_key(self.current_generation(), reader).is_ok()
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

    /// Where the dossier stands: received, taken in charge, closed or withdrawn.
    pub fn case_state(&self) -> &CaseState {
        &self.case
    }

    /// Whether an erase was asked for and not taken back. The server acts on it after its delay.
    pub fn erase_pending(&self) -> bool {
        self.erase_pending
    }

    /// Whether the depositor's consent to an export stands, not yet used.
    pub fn consent_open(&self) -> bool {
        self.consent_open
    }

    /// The life cycle entries that stand, in order.
    pub fn life(&self) -> &[LifeEvent] {
        &self.life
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
        let mut entry = labelled(self.kind.label());
        let head = chain.head();
        entry.extend_from_slice(&self.dispositif);
        entry.extend_from_slice(&self.id);
        put_u32(&mut entry, self.length());
        entry.extend_from_slice(&self.hashes.last().copied().unwrap_or_default());
        put_u32(&mut entry, head.length);
        entry.extend_from_slice(&head.hash);
        if self.kind == LogKind::Notes {
            let main = self.main.head();
            put_u32(&mut entry, main.length);
            entry.extend_from_slice(&main.hash);
        }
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
        depositor: Option<&ReaderKey>,
        excluded: &Exclusions,
    ) -> Result<(Secret32, NewGeneration), VssError> {
        let place = KeyPlace {
            log_label: self.kind.label(),
            dossier: &self.id,
            generation: self.generations.len() as u32,
        };
        let key: Secret32 = Zeroizing::new(random()?);
        let seals = self
            .owed_at(chain, chain.length(), depositor, excluded)
            .iter()
            .map(|r| Ok((r.id, place.seal(&r.id, &r.seal_key, &key)?)))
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
            seal_key: depositor.keys.sealing_public(),
        };
        let dossier = Self::empty(chain, dossier_id(&me.id));
        let (secret, key) = dossier.new_key(chain, Some(&me), excluded)?;
        let action = DossierAction::Open {
            seal_key: Box::new(me.seal_key),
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
                        log_label: self.kind.label(),
                        dossier: &self.id,
                        generation,
                    };
                    history
                        .seals
                        .push((generation, place.seal(&target.id, &target.seal_key, &key)?));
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
        if self.kind == LogKind::Main {
            self.depositor_key()?;
        }
        let target = self
            .owed_now(chain)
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
        let depositor = match self.kind {
            LogKind::Main => Some(self.depositor_key()?),
            LogKind::Notes => None,
        };
        let (_, key) = self.new_key(chain, depositor.as_ref(), &self.excluded_now())?;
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
        let (_, key) = self.new_key(chain, Some(&self.depositor_key()?), &excluded)?;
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
            seal_key: new.keys.sealing_public(),
        };
        let (_, key) = self.new_key(chain, Some(&me), &self.excluded)?;
        let message = rotation_bytes(&self.dispositif, &self.id, &me.id, &me.seal_key);
        let action = DossierAction::RotateDepositor {
            id: me.id,
            seal_key: Box::new(me.seal_key),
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

    /// Signs a life cycle entry that carries no text, judged on the state held.
    fn write_life(
        &self,
        chain: &Chain,
        author: &VssKeys,
        action: &DossierAction,
    ) -> Result<Vec<u8>, VssError> {
        self.depositor_key()?;
        self.finish(chain, author, self.current_generation(), action, None)
    }

    /// A referent says they handle the dossier.
    pub fn write_take_charge(&self, chain: &Chain, author: &VssKeys) -> Result<Vec<u8>, VssError> {
        self.write_life(chain, author, &DossierAction::TakeCharge)
    }

    /// A referent closes it; `years` is the retention the scheme's document at this head names.
    pub fn write_close(
        &self,
        chain: &Chain,
        author: &VssKeys,
        years: u32,
    ) -> Result<Vec<u8>, VssError> {
        self.write_life(chain, author, &DossierAction::Close { years })
    }

    pub fn write_reopen(&self, chain: &Chain, author: &VssKeys) -> Result<Vec<u8>, VssError> {
        self.write_life(chain, author, &DossierAction::Reopen)
    }

    /// The referents keep a closed dossier longer: `years` is the NEW total.
    pub fn write_extend_retention(
        &self,
        chain: &Chain,
        author: &VssKeys,
        years: u32,
    ) -> Result<Vec<u8>, VssError> {
        self.write_life(chain, author, &DossierAction::ExtendRetention { years })
    }

    /// The depositor tells the referents to stop acting.
    pub fn write_withdraw(&self, chain: &Chain, depositor: &VssKeys) -> Result<Vec<u8>, VssError> {
        self.write_life(chain, depositor, &DossierAction::Withdraw)
    }

    /// The depositor asks for the erase, which takes effect after the scheme's delay.
    pub fn write_erase_request(
        &self,
        chain: &Chain,
        depositor: &VssKeys,
    ) -> Result<Vec<u8>, VssError> {
        self.write_life(chain, depositor, &DossierAction::EraseRequest)
    }

    /// The depositor takes the erase back.
    pub fn write_erase_cancel(
        &self,
        chain: &Chain,
        depositor: &VssKeys,
    ) -> Result<Vec<u8>, VssError> {
        self.write_life(chain, depositor, &DossierAction::EraseCancel)
    }

    /// Signs a life cycle entry that carries a text, sealed under the current key.
    fn write_life_text(
        &self,
        chain: &Chain,
        author: &VssKeys,
        action: &DossierAction,
        text: &[u8],
    ) -> Result<Vec<u8>, VssError> {
        self.depositor_key()?;
        if self.needs_rekey(chain) {
            return Err(VssError::RekeyFirst);
        }
        let generation = self.current_generation();
        let key = self.open_key(generation, author)?;
        self.finish(chain, author, generation, action, Some((&key, text)))
    }

    /// The depositor grants (`granted`) or takes back the right to export; `text` says to what extent.
    pub fn write_consent(
        &self,
        chain: &Chain,
        depositor: &VssKeys,
        granted: bool,
        text: &[u8],
    ) -> Result<Vec<u8>, VssError> {
        self.write_life_text(chain, depositor, &DossierAction::Consent { granted }, text)
    }

    /// A referent records that they exported what `text` says, after a consent.
    pub fn write_export_record(
        &self,
        chain: &Chain,
        author: &VssKeys,
        text: &[u8],
    ) -> Result<Vec<u8>, VssError> {
        self.write_life_text(chain, author, &DossierAction::ExportRecord, text)
    }

    /// Takes the main log a notes log is judged against: its heads and its exclusions.
    pub(super) fn see_main(&mut self, main: &Dossier) {
        self.main = MainLog::of(main);
    }

    /// Opens a notes log with its first note, sealed to the referents owed now.
    pub(super) fn write_open_notes(
        &self,
        chain: &Chain,
        author: &VssKeys,
        text: &[u8],
    ) -> Result<Vec<u8>, VssError> {
        let (secret, key) = self.new_key(chain, None, &self.excluded_now())?;
        let action = DossierAction::OpenNotes { key };
        self.finish(chain, author, 0, &action, Some((&secret, text)))
    }

    /// Whether the log has its first key: a notes log has none until somebody writes one.
    pub(super) fn is_open(&self) -> bool {
        !self.generations.is_empty()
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
    seal_key: &SealingKey,
) -> Vec<u8> {
    let mut out = labelled(ROTATE_LABEL);
    for part in [&dispositif[..], dossier, id] {
        out.extend_from_slice(part);
    }
    put_sealing_key(&mut out, seal_key);
    out
}
