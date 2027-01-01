//! The referent chain: the signed list a depositor's app trusts INSTEAD of the server.
//!
//! Replayed from its genesis, which the app pins. `docs/wiki/protocols/vss-dossiers.md`, "The referent
//! chain", is the specification; the rules are frozen under [`CHAIN_LABEL`].
//!
//! TIME IS A POSITION. A head is `(length, hash)`, and "at length L" means after the first L entries:
//! an entry numbered `s` counts from length `s + 1`. Every record keeps the numbers it was made and
//! ended at, so any past state is read without a replay.

use std::collections::{BTreeSet, HashMap};

use super::codec::{Bytes32, Reader, is_canonical_account, labelled, put_lp, put_u32, sha256};
use super::keys::{
    SEALING_KEY_BYTES, SealingKey, VssKeys, is_dead, put_sealing_key, read_sealing_key, verifies,
};
use super::{Verdict, VoidReason, VssError};

/// The version of the format AND of the rules.
pub const CHAIN_LABEL: &[u8] = b"canari-vss-chain-v2";
/// The classical format, whose cards carry no post-quantum key: read as [`VssError::RetiredFormat`].
const RETIRED_CHAIN_LABEL: &[u8] = b"canari-vss-chain-v1";
const DEVICE_LABEL: &[u8] = b"canari-vss-device-v2";
const SIGNATURE_BYTES: usize = 64;

/// Whether a held chain's first entry is of the classical format: the one proof a phone has of its own
/// that a scheme is dead, which it asks for before wiping anything on the server's word.
pub fn is_retired_genesis(entry: &[u8]) -> bool {
    let Some(body) = entry.len().checked_sub(SIGNATURE_BYTES) else {
        return false;
    };
    Reader::new(&entry[..body]).lp() == Ok(RETIRED_CHAIN_LABEL)
}

/// The `platform` byte of a device card: where its keys were made. A key claimed outside a phone app is
/// visible to every referent, so a card says which app minted it. A name, not a rule: any byte parses.
pub const PLATFORM_ANDROID: u8 = 1;
pub const PLATFORM_IOS: u8 = 2;
/// A browser on a PC (`docs/wiki/protocols/vss-referent-pc.md`). Unlike the two above it is a RULE and not
/// only a name: a `web` device is admitted by wire type 12 alone ([`ChainAction::AddOwnWebDevice`]) and
/// every entry it signs is void, so a page served by the server can read and work but never govern.
pub const PLATFORM_WEB: u8 = 3;
/// The longest name of a dispositif.
const MAX_NAME_BYTES: usize = 200;

/// A dispositif's id.
pub type DispositifId = [u8; 16];

/// `(length, hash)`: how many entries, and the hash of the last.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Head {
    pub length: u32,
    pub hash: Bytes32,
}

/// What an app release compiles in for a dispositif open to real deposits.
#[derive(Debug, Clone, Copy)]
pub struct Pin {
    pub genesis: Bytes32,
    pub checkpoint: Head,
}

/// A device as its admission describes it, with its own signature accepting the account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceCard {
    /// Its Ed25519 public key.
    pub id: Bytes32,
    /// Its X-Wing public key.
    pub seal_key: Box<SealingKey>,
    /// Where it runs, so a key claimed outside a phone app is visible to all.
    pub platform: u8,
    pub(super) consent: [u8; SIGNATURE_BYTES],
}

impl DeviceCard {
    pub(super) fn consent_bytes(
        dispositif: &DispositifId,
        account: &str,
        id: &Bytes32,
        seal_key: &SealingKey,
        platform: u8,
    ) -> Vec<u8> {
        let mut out = labelled(DEVICE_LABEL);
        out.extend_from_slice(dispositif);
        put_lp(&mut out, account.as_bytes());
        out.extend_from_slice(id);
        put_sealing_key(&mut out, seal_key);
        out.push(platform);
        out
    }

    /// The card a new device shows: its keys, and its consent to join `account` in `dispositif`.
    pub fn new(dispositif: &DispositifId, account: &str, keys: &VssKeys, platform: u8) -> Self {
        let (id, seal_key) = (keys.id(), Box::new(keys.sealing_public()));
        let message = Self::consent_bytes(dispositif, account, &id, &seal_key, platform);
        Self {
            id,
            seal_key,
            platform,
            consent: keys.sign(&message),
        }
    }

    /// Whether the device itself accepted to act for `account` in this dispositif.
    pub fn consents(&self, dispositif: &DispositifId, account: &str) -> bool {
        let message =
            Self::consent_bytes(dispositif, account, &self.id, &self.seal_key, self.platform);
        verifies(&self.id, &message, &self.consent)
    }

    /// Serialises the card, as entries and the face-to-face exchange carry it.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(32 + SEALING_KEY_BYTES + 1 + SIGNATURE_BYTES);
        out.extend_from_slice(&self.id);
        put_sealing_key(&mut out, &self.seal_key);
        out.push(self.platform);
        out.extend_from_slice(&self.consent);
        out
    }

    fn read(r: &mut Reader) -> Result<Self, VssError> {
        Ok(Self {
            id: r.array()?,
            seal_key: Box::new(read_sealing_key(r)?),
            platform: r.u8()?,
            consent: r.array()?,
        })
    }

    /// Reads [`DeviceCard::to_bytes`].
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, VssError> {
        let mut r = Reader::new(bytes);
        let card = Self::read(&mut r)?;
        r.finish()?;
        Ok(card)
    }
}

/// An act that takes the root, or two confirmed referents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StrongAction {
    /// A device for somebody else: the lost phone.
    AddDevice {
        account: String,
        device: DeviceCard,
    },
    RemoveReferents {
        accounts: Vec<String>,
    },
    SucceedRoot {
        account: String,
    },
}

impl StrongAction {
    fn write(&self, out: &mut Vec<u8>) {
        match self {
            Self::AddDevice { account, device } => {
                out.push(1);
                put_lp(out, account.as_bytes());
                out.extend_from_slice(&device.to_bytes());
            }
            Self::RemoveReferents { accounts } => {
                out.push(2);
                put_u32(out, accounts.len() as u32);
                for account in accounts {
                    put_lp(out, account.as_bytes());
                }
            }
            Self::SucceedRoot { account } => {
                out.push(3);
                put_lp(out, account.as_bytes());
            }
        }
    }

    fn read(r: &mut Reader) -> Result<Self, VssError> {
        match r.u8()? {
            1 => Ok(Self::AddDevice {
                account: r.account()?,
                device: DeviceCard::read(r)?,
            }),
            2 => {
                let n = r.count(5)?;
                let accounts = (0..n).map(|_| r.account()).collect::<Result<_, _>>()?;
                Ok(Self::RemoveReferents { accounts })
            }
            3 => Ok(Self::SucceedRoot {
                account: r.account()?,
            }),
            _ => Err(VssError::UpdateRequired),
        }
    }
}

/// What an entry does. The discriminants are the wire types.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChainAction {
    Genesis {
        name: String,
        /// Accepts deposits without a pin, under a banner.
        demonstration: bool,
        /// The administrator who created the dispositif, shown to every depositor.
        creator: String,
        root: String,
        device: DeviceCard,
    },
    AddReferent {
        account: String,
        device: DeviceCard,
    },
    ConfirmReferent {
        account: String,
    },
    AddOwnDevice {
        device: DeviceCard,
    },
    RemoveOwnDevice {
        id: Bytes32,
    },
    Leave,
    PublishForm {
        hash: Bytes32,
    },
    /// Wire type 12: a PC (platform `web`) for the signer's OWN account, the only road a `web` device
    /// takes into the chain. Judged as [`ChainAction::AddOwnDevice`] is, with the platform rule inverted.
    /// An older core answers `UpdateRequired` on the type, so an old phone stops at the admission and
    /// never seals a key to the PC.
    AddOwnWebDevice {
        device: DeviceCard,
    },
    Propose(StrongAction),
    Approve {
        proposal: Bytes32,
    },
    WithdrawProposal {
        proposal: Bytes32,
    },
    /// A strong act by the root, alone.
    Strong(StrongAction),
}

impl ChainAction {
    pub(super) fn wire_type(&self) -> u8 {
        match self {
            Self::Genesis { .. } => 1,
            Self::AddReferent { .. } => 2,
            Self::ConfirmReferent { .. } => 3,
            Self::AddOwnDevice { .. } => 4,
            Self::RemoveOwnDevice { .. } => 5,
            Self::Leave => 6,
            Self::PublishForm { .. } => 7,
            Self::Propose(_) => 8,
            Self::Approve { .. } => 9,
            Self::WithdrawProposal { .. } => 10,
            Self::Strong(_) => 11,
            Self::AddOwnWebDevice { .. } => 12,
        }
    }

    fn payload(&self) -> Vec<u8> {
        let mut out = Vec::new();
        match self {
            Self::Genesis {
                name,
                demonstration,
                creator,
                root,
                device,
            } => {
                put_lp(&mut out, name.as_bytes());
                out.push(u8::from(*demonstration));
                put_lp(&mut out, creator.as_bytes());
                put_lp(&mut out, root.as_bytes());
                out.extend_from_slice(&device.to_bytes());
            }
            Self::AddReferent { account, device } => {
                put_lp(&mut out, account.as_bytes());
                out.extend_from_slice(&device.to_bytes());
            }
            Self::ConfirmReferent { account } => put_lp(&mut out, account.as_bytes()),
            Self::AddOwnDevice { device } | Self::AddOwnWebDevice { device } => {
                out.extend_from_slice(&device.to_bytes());
            }
            Self::RemoveOwnDevice { id: hash }
            | Self::PublishForm { hash }
            | Self::Approve { proposal: hash }
            | Self::WithdrawProposal { proposal: hash } => out.extend_from_slice(hash),
            Self::Leave => {}
            Self::Propose(action) | Self::Strong(action) => action.write(&mut out),
        }
        out
    }

    fn read(wire_type: u8, payload: &[u8]) -> Result<Self, VssError> {
        let mut r = Reader::new(payload);
        let action = match wire_type {
            1 => {
                let name = std::str::from_utf8(r.lp()?)
                    .map_err(|_| VssError::Malformed)?
                    .to_string();
                if name.is_empty() || name.len() > MAX_NAME_BYTES {
                    return Err(VssError::Malformed);
                }
                let demonstration = match r.u8()? {
                    0 => false,
                    1 => true,
                    _ => return Err(VssError::Malformed),
                };
                Self::Genesis {
                    name,
                    demonstration,
                    creator: r.account()?,
                    root: r.account()?,
                    device: DeviceCard::read(&mut r)?,
                }
            }
            2 => Self::AddReferent {
                account: r.account()?,
                device: DeviceCard::read(&mut r)?,
            },
            3 => Self::ConfirmReferent {
                account: r.account()?,
            },
            4 => Self::AddOwnDevice {
                device: DeviceCard::read(&mut r)?,
            },
            5 => Self::RemoveOwnDevice { id: r.array()? },
            6 => Self::Leave,
            7 => Self::PublishForm { hash: r.array()? },
            8 => Self::Propose(StrongAction::read(&mut r)?),
            9 => Self::Approve {
                proposal: r.array()?,
            },
            10 => Self::WithdrawProposal {
                proposal: r.array()?,
            },
            11 => Self::Strong(StrongAction::read(&mut r)?),
            12 => Self::AddOwnWebDevice {
                device: DeviceCard::read(&mut r)?,
            },
            _ => return Err(VssError::UpdateRequired),
        };
        r.finish()?;
        Ok(action)
    }
}

/// One period in post of one account.
#[derive(Debug, Clone)]
struct Tenure {
    account: String,
    from: u32,
    until: Option<u32>,
    /// The entry that first confirmed it.
    confirmed: Option<u32>,
}

/// A signer that answers for a device, and the entry it did so in.
#[derive(Debug, Clone, Copy)]
struct Voucher {
    device: usize,
    seq: u32,
}

/// One device's admission.
#[derive(Debug, Clone)]
struct Admission {
    card: DeviceCard,
    tenure: usize,
    from: u32,
    until: Option<u32>,
    vouchers: Vec<Voucher>,
    /// Admitted by its own person (or as their first device), so confirming them vouches for it. A
    /// device added by others is answered for by those others alone.
    own: bool,
}

#[derive(Debug, Clone)]
struct Proposal {
    hash: Bytes32,
    seq: u32,
    action: StrongAction,
    tenure: usize,
    device: usize,
    withdrawn: bool,
}

/// Somebody a dossier key is sealed to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ReaderKey {
    pub id: Bytes32,
    pub seal_key: SealingKey,
}

/// A referent in post.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Referent {
    pub account: String,
    pub root: bool,
    pub confirmed: bool,
    pub devices: Vec<DeviceCard>,
}

/// A replayed chain.
#[derive(Debug, Clone)]
pub struct Chain {
    dispositif: DispositifId,
    name: String,
    demonstration: bool,
    creator: String,
    hashes: Vec<Bytes32>,
    verdicts: Vec<Verdict>,
    tenures: Vec<Tenure>,
    devices: Vec<Admission>,
    by_id: HashMap<Bytes32, usize>,
    /// Who became root, and at which entry.
    roots: Vec<(u32, String)>,
    proposals: Vec<Proposal>,
    /// The last strong act that took effect: it overtakes every earlier proposal.
    last_strong: Option<u32>,
    form: Option<Bytes32>,
    /// Who wrote each entry and what it asked, for the journal every referent sees.
    acts: Vec<Act>,
}

/// One entry of the journal: who wrote it, what it asked, and what it did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Act {
    pub seq: u32,
    /// The account the signing device acted for; `None` when it was in post nowhere, or when the
    /// entry is not signed by it (then nobody is named for it).
    pub account: Option<String>,
    /// `None` when the payload does not parse or the signature does not verify.
    pub action: Option<ChainAction>,
    pub verdict: Verdict,
}

/// A two-person act waiting for its second signature, and that still could take effect.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenProposal {
    /// What the approval names.
    pub hash: Bytes32,
    pub seq: u32,
    pub proposer: String,
    pub action: StrongAction,
}

/// An entry taken apart, its signature not yet checked.
struct Frame<'a> {
    author: Bytes32,
    wire_type: u8,
    payload: &'a [u8],
    body: &'a [u8],
    signature: &'a [u8],
}

fn ended(from: u32, until: Option<u32>, length: u32) -> bool {
    from >= length || until.is_some_and(|u| u < length)
}

/// Whom a depositor keeps out of their dossier, and whom they vouch for themselves.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exclusions {
    /// The accounts excluded, for ever.
    pub accounts: BTreeSet<String>,
    /// Devices the depositor was SHOWN and trusts, though only an excluded person brought them. Without
    /// it, excluding whoever founded the scheme would leave no reader. It names devices that exist, so
    /// nothing an excluded person adds later is in it.
    pub kept: BTreeSet<Bytes32>,
}

impl Chain {
    /// Replays a chain. The genesis must stand: a chain whose first entry is void is no chain.
    pub fn replay(dispositif: DispositifId, entries: &[Vec<u8>]) -> Result<Self, VssError> {
        let mut chain = Self::empty(dispositif);
        for entry in entries {
            chain.push(entry)?;
        }
        if chain.roots.is_empty() {
            return Err(VssError::BrokenChain);
        }
        Ok(chain)
    }

    pub(super) fn empty(dispositif: DispositifId) -> Self {
        Self {
            dispositif,
            name: String::new(),
            demonstration: false,
            creator: String::new(),
            hashes: Vec::new(),
            verdicts: Vec::new(),
            tenures: Vec::new(),
            devices: Vec::new(),
            by_id: HashMap::new(),
            roots: Vec::new(),
            proposals: Vec::new(),
            last_strong: None,
            form: None,
            acts: Vec::new(),
        }
    }

    fn frame<'a>(&self, entry: &'a [u8]) -> Result<Frame<'a>, VssError> {
        if entry.len() < SIGNATURE_BYTES {
            return Err(VssError::Malformed);
        }
        let (body, signature) = entry.split_at(entry.len() - SIGNATURE_BYTES);
        let mut r = Reader::new(body);
        match r.lp()? {
            label if label == CHAIN_LABEL => {}
            label if label == RETIRED_CHAIN_LABEL => {
                log::warn!(
                    "[VSS] a chain of the classical format: no referent has a post-quantum key"
                );
                return Err(VssError::RetiredFormat);
            }
            _ => return Err(VssError::UpdateRequired),
        }
        let follows = r.array::<16>()? == self.dispositif
            && r.u32()? == self.length()
            && r.array::<32>()? == self.hashes.last().copied().unwrap_or_default();
        if !follows {
            return Err(VssError::BrokenChain);
        }
        let frame = Frame {
            author: r.array()?,
            wire_type: r.u8()?,
            payload: r.lp()?,
            body,
            signature,
        };
        r.finish()?;
        Ok(frame)
    }

    /// Appends one entry and says what it did.
    pub fn push(&mut self, entry: &[u8]) -> Result<Verdict, VssError> {
        let frame = self.frame(entry)?;
        let hash = sha256(entry);
        let seq = self.length();
        let parsed = ChainAction::read(frame.wire_type, frame.payload);
        // The journal names a referent only for an entry their device SIGNED: anybody can write
        // another's device id in front of garbage, so an unparsed or unsigned entry is nobody's.
        let mut account = None;
        let mut recorded = None;
        let verdict = match parsed {
            Err(e @ (VssError::UpdateRequired | VssError::UnknownSuite)) => return Err(e),
            Err(_) => Verdict::Void(VoidReason::Payload),
            Ok(_) if !verifies(&frame.author, frame.body, frame.signature) => {
                Verdict::Void(VoidReason::Signature)
            }
            Ok(action) => {
                account = self.account_at(&frame.author, seq).map(str::to_string);
                recorded = Some(action.clone());
                match self.apply(&frame.author, action, hash) {
                    Ok(()) => Verdict::Applied,
                    Err(reason) => Verdict::Void(reason),
                }
            }
        };
        if seq == 0 && verdict == Verdict::Applied {
            account = self.root_at(1).map(str::to_string);
        }
        if let Verdict::Void(reason) = verdict {
            log::warn!("[VSS] chain entry {seq} is void: {reason:?}");
        }
        self.acts.push(Act {
            seq,
            account,
            action: recorded,
            verdict,
        });
        self.hashes.push(hash);
        self.verdicts.push(verdict);
        Ok(verdict)
    }

    /// Checks one act against the state and applies it. Nothing is changed when it is refused.
    fn apply(
        &mut self,
        author: &Bytes32,
        action: ChainAction,
        hash: Bytes32,
    ) -> Result<(), VoidReason> {
        let seq = self.length();
        if let ChainAction::Genesis {
            name,
            demonstration,
            creator,
            root,
            device,
        } = action
        {
            if seq != 0 {
                return Err(VoidReason::Subject);
            }
            if device.id != *author {
                return Err(VoidReason::Author);
            }
            self.check_new_device(&root, &device, false)?;
            self.open_tenure(&root, Some(seq));
            self.admit(device, 0, Vec::new(), true);
            self.name = name;
            self.demonstration = demonstration;
            self.creator = creator;
            self.roots.push((seq, root));
            return Ok(());
        }
        let device = self.active_device(author, seq).ok_or(VoidReason::Author)?;
        let tenure = self.devices[device].tenure;
        let account = self.tenures[tenure].account.clone();
        let is_root = self.root_at(seq) == Some(account.as_str());
        let me = Voucher { device, seq };
        // A PC reads and works, and never governs: whatever it signs in the chain is void, so a trapped page
        // on an open PC cannot add a device or remove the referent's phone (dossier logs are judged elsewhere).
        if self.devices[device].card.platform == PLATFORM_WEB {
            return Err(VoidReason::Authority);
        }
        match action {
            ChainAction::Genesis { .. } => unreachable!("handled above"),
            ChainAction::AddReferent {
                account: new,
                device,
            } => {
                if self.tenure_at(&new, seq).is_some() {
                    return Err(VoidReason::Subject);
                }
                self.check_new_device(&new, &device, false)?;
                let tenure = self.open_tenure(&new, is_root.then_some(seq));
                self.admit(device, tenure, vec![me], true);
            }
            ChainAction::ConfirmReferent { account: who } => {
                if !is_root {
                    return Err(VoidReason::Authority);
                }
                let tenure = self.tenure_at(&who, seq).ok_or(VoidReason::Subject)?;
                self.confirm(tenure, me);
            }
            ChainAction::AddOwnDevice { device: card } => {
                self.check_new_device(&account, &card, false)?;
                // A phone others planted in this name passes its stain on.
                let own = self.devices[device].own;
                self.admit(card, tenure, vec![me], own);
            }
            ChainAction::AddOwnWebDevice { device: card } => {
                self.check_new_device(&account, &card, true)?;
                // The same stain rule as a phone: a PC added by a planted phone is as planted.
                let own = self.devices[device].own;
                self.admit(card, tenure, vec![me], own);
            }
            ChainAction::RemoveOwnDevice { id } => {
                let target = self.active_device(&id, seq).ok_or(VoidReason::Subject)?;
                if self.devices[target].tenure != tenure {
                    return Err(VoidReason::Authority);
                }
                // A PC is no spare: it cannot govern, so a referent whose last PHONE goes is locked out.
                let phones = self
                    .active_devices_of(tenure, seq)
                    .filter(|d| d.card.platform != PLATFORM_WEB)
                    .count();
                if phones < 2 && self.devices[target].card.platform != PLATFORM_WEB {
                    return Err(VoidReason::Subject);
                }
                if self.active_devices_of(tenure, seq).count() < 2 {
                    return Err(VoidReason::Subject);
                }
                self.devices[target].until = Some(seq);
            }
            ChainAction::Leave => {
                if is_root {
                    return Err(VoidReason::Subject);
                }
                self.close_tenure(tenure, seq);
            }
            ChainAction::PublishForm { hash } => self.form = Some(hash),
            ChainAction::Propose(action) => {
                if !self.is_confirmed(tenure, seq) {
                    return Err(VoidReason::Authority);
                }
                self.proposals.push(Proposal {
                    hash,
                    seq,
                    action,
                    tenure,
                    device,
                    withdrawn: false,
                });
            }
            ChainAction::WithdrawProposal { proposal } => {
                let found = self
                    .proposals
                    .iter_mut()
                    .find(|p| p.hash == proposal && p.tenure == tenure && !p.withdrawn)
                    .ok_or(VoidReason::Proposal)?;
                found.withdrawn = true;
            }
            ChainAction::Approve { proposal } => {
                if !self.is_confirmed(tenure, seq) {
                    return Err(VoidReason::Authority);
                }
                let found = self
                    .proposals
                    .iter()
                    .find(|p| p.hash == proposal)
                    .ok_or(VoidReason::Proposal)?
                    .clone();
                // A phone its owner has removed since proposes nothing any more, stolen or not.
                let stands = !found.withdrawn
                    && self.devices[found.device].until.is_none()
                    && self.last_strong.is_none_or(|s| s < found.seq)
                    && self.tenures[found.tenure].account != account;
                if !stands {
                    return Err(VoidReason::Proposal);
                }
                let proposer = Voucher {
                    device: found.device,
                    seq: found.seq,
                };
                self.apply_strong(found.action, vec![proposer, me])?;
            }
            ChainAction::Strong(action) => {
                if !is_root {
                    return Err(VoidReason::Authority);
                }
                self.apply_strong(action, vec![me])?;
            }
        }
        Ok(())
    }

    fn apply_strong(
        &mut self,
        action: StrongAction,
        vouchers: Vec<Voucher>,
    ) -> Result<(), VoidReason> {
        let seq = self.length();
        match action {
            StrongAction::AddDevice { account, device } => {
                let tenure = self.tenure_at(&account, seq).ok_or(VoidReason::Subject)?;
                self.check_new_device(&account, &device, false)?;
                self.admit(device, tenure, vouchers, false);
            }
            StrongAction::RemoveReferents { accounts } => {
                let root = self.root_at(seq).map(str::to_string);
                let mut tenures = BTreeSet::new();
                for account in &accounts {
                    let tenure = self.tenure_at(account, seq).ok_or(VoidReason::Subject)?;
                    if Some(account) == root.as_ref() || !tenures.insert(tenure) {
                        return Err(VoidReason::Subject);
                    }
                }
                if tenures.is_empty() {
                    return Err(VoidReason::Subject);
                }
                for tenure in tenures {
                    self.close_tenure(tenure, seq);
                }
            }
            StrongAction::SucceedRoot { account } => {
                let tenure = self.tenure_at(&account, seq).ok_or(VoidReason::Subject)?;
                if self.root_at(seq) == Some(account.as_str()) {
                    return Err(VoidReason::Subject);
                }
                self.tenures[tenure].confirmed.get_or_insert(seq);
                self.roots.push((seq, account));
            }
        }
        self.last_strong = Some(seq);
        Ok(())
    }

    /// A device joins only with its own consent, under an id never seen in this chain, and with a key
    /// something can be sealed to. `web` says which road it comes by: a PC (platform `web`) enters by
    /// wire type 12 alone, and type 12 admits nothing else, so every other road refuses a `web` card.
    fn check_new_device(
        &self,
        account: &str,
        device: &DeviceCard,
        web: bool,
    ) -> Result<(), VoidReason> {
        if (device.platform == PLATFORM_WEB) != web
            || self.by_id.contains_key(&device.id)
            || is_dead(&device.seal_key)
            || !device.consents(&self.dispositif, account)
        {
            return Err(VoidReason::Device);
        }
        Ok(())
    }

    fn open_tenure(&mut self, account: &str, confirmed: Option<u32>) -> usize {
        self.tenures.push(Tenure {
            account: account.to_string(),
            from: self.length(),
            until: None,
            confirmed,
        });
        self.tenures.len() - 1
    }

    fn admit(&mut self, card: DeviceCard, tenure: usize, vouchers: Vec<Voucher>, own: bool) {
        self.by_id.insert(card.id, self.devices.len());
        self.devices.push(Admission {
            card,
            tenure,
            from: self.length(),
            until: None,
            vouchers,
            own,
        });
    }

    /// The root vouches for the devices a referent brought themselves. The genesis device is left
    /// alone: it answers for itself, and a voucher would make it depend on whoever confirmed it.
    fn confirm(&mut self, tenure: usize, root: Voucher) {
        self.tenures[tenure].confirmed.get_or_insert(root.seq);
        for device in &mut self.devices {
            let own = device.own && !device.vouchers.is_empty();
            if device.tenure == tenure && own && device.until.is_none() {
                device.vouchers.push(root);
            }
        }
    }

    fn close_tenure(&mut self, tenure: usize, seq: u32) {
        self.tenures[tenure].until = Some(seq);
        for device in &mut self.devices {
            if device.tenure == tenure && device.until.is_none() {
                device.until = Some(seq);
            }
        }
    }

    fn tenure_at(&self, account: &str, length: u32) -> Option<usize> {
        self.tenures
            .iter()
            .position(|t| t.account == account && !ended(t.from, t.until, length))
    }

    fn is_confirmed(&self, tenure: usize, length: u32) -> bool {
        self.tenures[tenure].confirmed.is_some_and(|c| c < length)
    }

    fn active_device(&self, id: &Bytes32, length: u32) -> Option<usize> {
        let index = *self.by_id.get(id)?;
        let device = &self.devices[index];
        (!ended(device.from, device.until, length)).then_some(index)
    }

    fn active_devices_of(&self, tenure: usize, length: u32) -> impl Iterator<Item = &Admission> {
        self.devices
            .iter()
            .filter(move |d| d.tenure == tenure && !ended(d.from, d.until, length))
    }

    /// Whether a device gets nothing of a dossier: its account is excluded, or it is not kept and
    /// everybody who answers for it is blocked. A voucher is judged as it stood at the entry it signed, so
    /// the recursion only goes back and always ends.
    fn blocked(
        &self,
        device: usize,
        length: u32,
        excluded: &Exclusions,
        known: &mut HashMap<(usize, u32), bool>,
    ) -> bool {
        if let Some(answer) = known.get(&(device, length)) {
            return *answer;
        }
        let admission = &self.devices[device];
        let mut vouchers = admission
            .vouchers
            .iter()
            .filter(|v| v.seq < length)
            .peekable();
        // Nobody to answer for it blocks nothing: `all` of an empty list would say the contrary.
        let answer = excluded
            .accounts
            .contains(&self.tenures[admission.tenure].account)
            || (!excluded.kept.contains(&admission.card.id)
                && vouchers.peek().is_some()
                && vouchers.all(|v| self.blocked(v.device, v.seq, excluded, known)));
        known.insert((device, length), answer);
        answer
    }

    /// Whether a depositor may keep these devices: all in post at `length`, none of an excluded account.
    pub(super) fn may_keep(&self, length: u32, kept: &BTreeSet<Bytes32>, out: &Exclusions) -> bool {
        kept.iter().all(|id| {
            self.account_at(id, length)
                .is_some_and(|account| !out.accounts.contains(account))
        })
    }

    /// The referent devices a dossier is owed to at `length`, sorted by id.
    pub fn owed(&self, length: u32, excluded: &Exclusions) -> Vec<ReaderKey> {
        let mut known = HashMap::new();
        let mut out: Vec<ReaderKey> = (0..self.devices.len())
            .filter(|i| !ended(self.devices[*i].from, self.devices[*i].until, length))
            .filter(|i| !self.blocked(*i, length, excluded, &mut known))
            .map(|i| ReaderKey {
                id: self.devices[i].card.id,
                seal_key: *self.devices[i].card.seal_key,
            })
            .collect();
        out.sort_unstable();
        out
    }

    /// The account a device acts for at `length`, when it is in post.
    pub fn account_at(&self, device: &Bytes32, length: u32) -> Option<&str> {
        let index = self.active_device(device, length)?;
        Some(&self.tenures[self.devices[index].tenure].account)
    }

    /// The root at `length`.
    pub fn root_at(&self, length: u32) -> Option<&str> {
        self.roots
            .iter()
            .rev()
            .find(|(from, _)| *from < length)
            .map(|(_, account)| account.as_str())
    }

    /// Everybody in post now, in order of arrival.
    pub fn referents(&self) -> Vec<Referent> {
        let length = self.length();
        (0..self.tenures.len())
            .filter(|i| !ended(self.tenures[*i].from, self.tenures[*i].until, length))
            .map(|i| Referent {
                account: self.tenures[i].account.clone(),
                root: self.root_at(length) == Some(self.tenures[i].account.as_str()),
                confirmed: self.is_confirmed(i, length),
                devices: self
                    .active_devices_of(i, length)
                    .map(|d| d.card.clone())
                    .collect(),
            })
            .collect()
    }

    pub fn length(&self) -> u32 {
        self.hashes.len() as u32
    }

    pub fn head(&self) -> Head {
        Head {
            length: self.length(),
            hash: self.hashes.last().copied().unwrap_or_default(),
        }
    }

    /// Whether `head` is a point of this chain. `None` when it is longer than what is held.
    pub fn contains(&self, head: &Head) -> Option<bool> {
        if head.length > self.length() {
            return None;
        }
        Some(head.length > 0 && self.hashes[head.length as usize - 1] == head.hash)
    }

    /// Refuses a chain that is not the one this release knows.
    pub fn check_pin(&self, pin: &Pin) -> Result<(), VssError> {
        if self.hashes[0] == pin.genesis && self.contains(&pin.checkpoint) == Some(true) {
            return Ok(());
        }
        log::error!("[VSS] the referent chain does not match this release's pin - refused");
        Err(VssError::PinMismatch)
    }

    pub fn dispositif(&self) -> &DispositifId {
        &self.dispositif
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn is_demonstration(&self) -> bool {
        self.demonstration
    }

    pub fn creator(&self) -> &str {
        &self.creator
    }

    /// The hash of the form, resources and acknowledgement published last.
    pub fn form(&self) -> Option<&Bytes32> {
        self.form.as_ref()
    }

    /// What each entry did, for the journal.
    pub fn verdicts(&self) -> &[Verdict] {
        &self.verdicts
    }

    /// Every entry, who wrote it and what it asked: the journal every referent sees.
    pub fn acts(&self) -> &[Act] {
        &self.acts
    }

    /// The proposals an approval could still carry through now. The same test as the approval's
    /// (withdrawn, its phone gone, overtaken by a strong act), so the screen offers only what would stand.
    pub fn open_proposals(&self) -> Vec<OpenProposal> {
        self.proposals
            .iter()
            .filter(|p| {
                !p.withdrawn
                    && self.devices[p.device].until.is_none()
                    && self.last_strong.is_none_or(|s| s < p.seq)
            })
            .map(|p| OpenProposal {
                hash: p.hash,
                seq: p.seq,
                proposer: self.tenures[p.tenure].account.clone(),
                action: p.action.clone(),
            })
            .collect()
    }

    /// The accounts in post that `account`'s devices coopted: a removal shows them, and may take them too.
    pub fn coopted_by(&self, account: &str) -> Vec<String> {
        let length = self.length();
        let mut out: Vec<String> = (0..self.tenures.len())
            .filter(|t| !ended(self.tenures[*t].from, self.tenures[*t].until, length))
            .filter(|t| {
                self.devices.iter().any(|d| {
                    d.tenure == *t
                        && d.from == self.tenures[*t].from
                        // The first voucher is who admitted it; a confirmation adds the root after.
                        && d.vouchers.first().is_some_and(|v| {
                            self.tenures[self.devices[v.device].tenure].account == account
                        })
                })
            })
            .map(|t| self.tenures[t].account.clone())
            .filter(|a| a != account)
            .collect();
        out.dedup();
        out
    }

    /// Whether `device` is in post now.
    pub fn in_post(&self, device: &Bytes32) -> bool {
        self.active_device(device, self.length()).is_some()
    }

    pub(super) fn sign_entry(&self, author: &VssKeys, action: &ChainAction) -> Vec<u8> {
        let mut entry = labelled(CHAIN_LABEL);
        entry.extend_from_slice(&self.dispositif);
        put_u32(&mut entry, self.length());
        entry.extend_from_slice(&self.head().hash);
        entry.extend_from_slice(&author.id());
        entry.push(action.wire_type());
        put_lp(&mut entry, &action.payload());
        let signature = author.sign(&entry);
        entry.extend_from_slice(&signature);
        entry
    }

    /// Writes the next entry, or says why it would be void. A writer that loses the race calls it
    /// again on the new state, so its intent is judged again.
    pub fn write(&self, author: &VssKeys, action: &ChainAction) -> Result<Vec<u8>, VssError> {
        let entry = self.sign_entry(author, action);
        match self.clone().push(&entry)? {
            Verdict::Applied => Ok(entry),
            Verdict::Void(reason) => Err(VssError::WouldBeVoid(reason)),
        }
    }

    /// Opens a dispositif: the first entry, signed by the root's own device.
    pub fn write_genesis(
        dispositif: DispositifId,
        name: &str,
        demonstration: bool,
        creator: &str,
        root: &str,
        keys: &VssKeys,
        platform: u8,
    ) -> Result<Vec<u8>, VssError> {
        if !is_canonical_account(creator) || !is_canonical_account(root) {
            return Err(VssError::Malformed);
        }
        Self::empty(dispositif).write(
            keys,
            &ChainAction::Genesis {
                name: name.to_string(),
                demonstration,
                creator: creator.to_string(),
                root: root.to_string(),
                device: DeviceCard::new(&dispositif, root, keys, platform),
            },
        )
    }
}
