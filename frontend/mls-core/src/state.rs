use ciborium::{de::from_reader, ser::into_writer};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::OpenMlsProvider;
use openmls_traits::storage::StorageProvider;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap};
use tls_codec::{Deserialize as TlsDeserialize, Serialize as TlsSerialize};

use crate::MlsError;
use crate::graine_run::GraineRun;

// --- 1. Persistence model (on disk) ---

/// The on-disk snapshot.
///
/// Every byte-buffer field goes through [`crate::byte_compat`], which writes a CBOR byte string
/// and reads EITHER a byte string or the legacy array of integers. Without that, serde's generic
/// `Vec<u8>` path parses one CBOR header per byte - 58.6 s of CPU on a 2.67 MB file, enough to ANR
/// the app from the boot receiver (WP-ANR-1). The read side of the pair is what lets an existing
/// install survive the change and MUST NOT be removed; see the module docs for the rollback
/// consequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedState {
    #[serde(with = "crate::byte_compat::bytes")]
    pub identity_bundle: Vec<u8>,
    #[serde(with = "crate::byte_compat::storage_map")]
    pub storage_values: HashMap<Vec<u8>, Vec<u8>>,
    #[serde(with = "crate::byte_compat::bytes_vec")]
    pub group_ids: Vec<Vec<u8>>,
    /// Minimum epoch to accept per group after a forget_group() call.
    /// #[serde(default)] ensures compatibility with states saved before this field was added.
    #[serde(default)]
    pub forgotten_group_min_epochs: HashMap<String, u64>,
    /// The submission of each group's staged commit, by group id (`pending_submission.rs`). Only
    /// those whose staged commit is still pending are written. `#[serde(default)]`: a state saved
    /// before this field reads as none, and a build before it ignores the field.
    #[serde(default, with = "crate::byte_compat::bytes_map")]
    pub pending_submissions: HashMap<Vec<u8>, Vec<u8>>,
    /// The Welcome each settled Add still owes, by group id (`owed_welcome.rs`).
    /// `#[serde(default)]`, like the field above.
    #[serde(default, with = "crate::byte_compat::bytes_map")]
    pub owed_welcomes: HashMap<Vec<u8>, Vec<u8>>,
    /// The signature key each device identity was first seen with (`crate::device_trust`).
    /// `#[serde(default)]`: a state written before pins existed loads with none, and its trees are
    /// pinned at that load. An older build reading this state ignores the field and drops it on its
    /// next write - the pins are then re-seeded from the trees at the next upgrade.
    #[serde(default)]
    pub device_pins: Vec<crate::device_trust::PersistedPin>,
    /// Device admissions seen in merged commits and not yet taken (`crate::device_trust`).
    #[serde(default)]
    pub device_events: Vec<crate::device_trust::DeviceEvent>,
    /// Users seen leaving a group's tree in merged commits (`crate::device_trust::Departure`).
    #[serde(default)]
    pub device_departures: Vec<crate::device_trust::Departure>,
    /// Identities whose pin was pruned: a later pin for one is unanchored (`crate::device_trust`).
    #[serde(default)]
    pub device_pins_pruned: Vec<String>,
    /// Who this device saw hold a leaf of each conversation's tree, and from which epoch
    /// (`crate::member_sightings`). `#[serde(default)]`: a state written before it loads with none,
    /// and the trees it holds are recorded at that load. A build that predates the field drops it on
    /// its next write; the held trees are recorded again at the next upgrade, the departures kept.
    #[serde(default)]
    pub member_sightings: Vec<crate::member_sightings::MemberSighting>,
    /// Groups joined by an external commit not yet merged: their tree came from a GroupInfo the
    /// server served, and is pinned only at the merge - across a restart too.
    #[serde(default)]
    pub pending_external_joins: Vec<String>,
    /// Graine's departure tracker, one clean run per group (`graine_run.rs`). Kept in THIS blob so
    /// it is written by the same checkpoint as the tree it describes. `#[serde(default)]`: a state
    /// written before the field has no runs, so its first sends rotate exactly as before. A build
    /// that predates the field ignores it on read and drops it on its next write - the fail-safe
    /// direction, since no run means rotate.
    #[serde(default)]
    pub graine_runs: HashMap<String, GraineRun>,
    /// The app's ledgers that describe this state (`app_ledgers.rs`): opaque values by key, kept in
    /// THIS blob so they reach disk with the ratchets they describe. `#[serde(default)]`: a state
    /// written before the field reads as none, and the app migrates its old copies at the next load.
    /// A build that predates the field ignores it on read and drops it on its next write.
    #[serde(default)]
    pub app_ledgers: HashMap<String, String>,
    /// How each classified group treats an external commit from a user who holds no leaf
    /// (`crate::admission`). `#[serde(default)]`: a state written before it has no classified group,
    /// and every group keeps the behaviour it had until a session classifies it. A build that
    /// predates the field ignores it on read and drops it on its next write.
    #[serde(default)]
    pub admission: HashMap<String, crate::admission::AdmissionPolicy>,
    /// The conversation-kind marker each held group carried the first time this device held it
    /// (`crate::conversation_kind`, "held kind"): the marker's bytes, EMPTY for a group held with
    /// none. `#[serde(default)]`: a state written before it holds none, and every held group is
    /// adopted at the next load. A build that predates the field ignores it on read and drops it on
    /// its next write.
    #[serde(default)]
    pub held_kinds: HashMap<String, Vec<u8>>,
    /// The epoch each group was FIRST joined at by this device: 0 for a creator, the Welcome's epoch,
    /// or the epoch an accepted external commit created (`MlsManager::record_join_epoch`). A frame
    /// sealed under an earlier epoch predates the membership, so its loss is no loss (no past for a
    /// new member). `JOIN_EPOCH_UNKNOWN` (`u64::MAX`) marks a group already held, or awaiting a heal,
    /// with no record: the load and `forget_group` write it, and it never demotes anything.
    /// `#[serde(default)]`: a state without the field loads every held group as UNKNOWN. A build that
    /// predates the field ignores it on read and drops it on its next write; the next load marks the
    /// held and forgotten groups UNKNOWN again.
    #[serde(default)]
    pub joined_epochs: HashMap<String, u64>,
}

/// Borrowed view of [`PersistedState`] for CBOR encoding without cloning OpenMLS storage.
///
/// The field encodings must match [`PersistedState`] exactly - this is the WRITER of the same
/// bytes that struct reads, and nothing in the type system ties the two together.
#[derive(Serialize)]
pub(crate) struct PersistedStateSer<'a> {
    #[serde(with = "crate::byte_compat::bytes")]
    pub(crate) identity_bundle: &'a [u8],
    #[serde(with = "crate::byte_compat::bytes_map")]
    pub(crate) storage_values: &'a HashMap<Vec<u8>, Vec<u8>>,
    #[serde(with = "crate::byte_compat::bytes_vec")]
    pub(crate) group_ids: &'a [Vec<u8>],
    pub(crate) forgotten_group_min_epochs: &'a HashMap<String, u64>,
    #[serde(with = "crate::byte_compat::bytes_map")]
    pub(crate) pending_submissions: &'a HashMap<Vec<u8>, Vec<u8>>,
    #[serde(with = "crate::byte_compat::bytes_map")]
    pub(crate) owed_welcomes: &'a HashMap<Vec<u8>, Vec<u8>>,
    pub(crate) device_pins: &'a [crate::device_trust::PersistedPin],
    pub(crate) device_events: &'a [crate::device_trust::DeviceEvent],
    pub(crate) device_departures: &'a [crate::device_trust::Departure],
    pub(crate) device_pins_pruned: &'a [String],
    pub(crate) member_sightings: &'a [crate::member_sightings::MemberSighting],
    pub(crate) pending_external_joins: &'a [String],
    pub(crate) graine_runs: &'a HashMap<String, GraineRun>,
    pub(crate) app_ledgers: &'a HashMap<String, String>,
    pub(crate) admission: &'a HashMap<String, crate::admission::AdmissionPolicy>,
    pub(crate) held_kinds: &'a HashMap<String, Vec<u8>>,
    pub(crate) joined_epochs: &'a HashMap<String, u64>,
}

// Struct request wrapper for serialization
#[derive(Serialize)]
pub(crate) struct IdentityBundleRef<'a> {
    #[serde(with = "crate::byte_compat::bytes")]
    pub(crate) keypair: &'a [u8], // Serialized bytes
    #[serde(with = "crate::byte_compat::bytes")]
    pub(crate) credential: &'a [u8], // Serialized bytes
}

#[derive(Serialize, Deserialize)]
pub(crate) struct IdentityBundle {
    #[serde(with = "crate::byte_compat::bytes")]
    pub(crate) keypair: Vec<u8>,
    #[serde(with = "crate::byte_compat::bytes")]
    pub(crate) credential: Vec<u8>,
}

// --- 2. Manager (in memory) ---

/// In-memory CBOR snapshot cache for `save_state` / `save_encrypted`.
/// Uses interior mutability so `generate_key_package` (`&self`) can invalidate it.
pub(crate) struct StateSnapshotCache {
    pub(crate) dirty: bool,
    pub(crate) cached_cbor: Option<Vec<u8>>,
    /// A ratchet generation was consumed or issued since the last serialisation (see
    /// [`MlsManager::has_unsaved_ratchet_advance`]). Implies `dirty`; NOT implied by it, because a
    /// freshly loaded manager is `dirty` (its cache is empty) while holding exactly what is on disk.
    pub(crate) ratchet_unsaved: bool,
}

impl StateSnapshotCache {
    pub(crate) fn new_dirty() -> Self {
        Self {
            dirty: true,
            cached_cbor: None,
            ratchet_unsaved: false,
        }
    }

    pub(crate) fn invalidate(&mut self) {
        self.dirty = true;
    }

    /// [`Self::invalidate`] for a mutation that MOVED A RATCHET (a send, a burn, a decrypted
    /// application frame), which a reload from an older file would put back.
    pub(crate) fn invalidate_ratchet(&mut self) {
        self.dirty = true;
        self.ratchet_unsaved = true;
    }

    pub(crate) fn get_or_build<F>(&mut self, build: F) -> Result<Vec<u8>, MlsError>
    where
        F: FnOnce() -> Result<Vec<u8>, MlsError>,
    {
        if !self.dirty
            && let Some(ref cached) = self.cached_cbor
        {
            log::debug!(
                "save_state: returning cached CBOR snapshot ({} bytes)",
                cached.len()
            );
            return Ok(cached.clone());
        }

        let bytes = build()?;
        log::debug!("save_state: rebuilt CBOR snapshot ({} bytes)", bytes.len());
        self.cached_cbor = Some(bytes.clone());
        self.dirty = false;
        self.ratchet_unsaved = false;
        Ok(bytes)
    }
}

/// A key package about to be published, and the instant it stops being usable.
///
/// **THE TWO TRAVEL TOGETHER BECAUSE ONLY ONE PLACE KNOWS BOTH.** `not_after` lives inside the
/// serialized package, and the only thing in this estate that can parse an MLS KeyPackage is this
/// crate: the delivery service stores an opaque base64 string, so it has never been able to answer
/// "is this package still usable" and has served elapsed ones. Measured on production 2026-09-16,
/// that is not theoretical - a peer's last-resort package was handed out 48 hours past its
/// `not_after`, the joiner refused it with `LifetimeError(Expired)`, and the invitation retried
/// every launch for ever because nothing on either side could see why.
///
/// **AND IT CANNOT BE DERIVED FROM A ROW'S AGE.** The obvious shortcut - the server stamps
/// `createdAt + 84 days`, openmls's default lifetime - is sound only for the one-time pool, whose
/// rows are inserted once and deleted as they are served. The static row is UPDATED in place on
/// every re-registration, and the client REPUBLISHES the last-resort package it already holds
/// rather than minting a new one, so that row can carry today's date and a package that elapses in
/// four days. Carrying the real value is the only honest answer.
///
/// Seconds since the UNIX epoch, which is openmls's own unit for `Lifetime`.
#[derive(Clone, Debug)]
pub struct DatedKeyPackage {
    /// The serialized PUBLIC key package, exactly as it is published.
    pub public: Vec<u8>,
    /// The instant it stops being usable, from the package's own `Lifetime`.
    pub not_after: u64,
}

/// The share of a last-resort package's lifetime that must REMAIN for a round to republish it
/// rather than mint a new one: one half, so the row a round publishes always outlives the next
/// 42 days of its device's absence (openmls mints 84-day packages).
///
/// A FRACTION OF THE PACKAGE'S OWN LIFETIME, NOT A NUMBER OF DAYS, so the rule holds whatever
/// lifetime openmls mints with. See [`MlsManager::existing_last_resort_key_package`].
pub const LAST_RESORT_REPUBLISH_MIN_REMAINING: (u64, u64) = (1, 2);

/// Whether a last-resort package with this lifetime still has enough left at `now_secs` to be
/// republished ([`LAST_RESORT_REPUBLISH_MIN_REMAINING`]). Integer arithmetic, so the boundary is
/// exact and the same on wasm and native.
pub fn life_left_to_republish(not_before: u64, not_after: u64, now_secs: u64) -> bool {
    let (num, den) = LAST_RESORT_REPUBLISH_MIN_REMAINING;
    let total = not_after.saturating_sub(not_before);
    let left = not_after.saturating_sub(now_secs);
    // left / total >= num / den, without a division that would round.
    left.saturating_mul(den) >= total.saturating_mul(num)
}

pub struct MlsManager {
    // OpenMlsRustCrypto owns the MemoryStorage internally and implements OpenMlsProvider
    pub(crate) provider: OpenMlsRustCrypto,

    pub(crate) keypair: SignatureKeyPair,
    pub(crate) credential: BasicCredential,

    pub(crate) groups: HashMap<String, MlsGroup>,

    /// Minimum epoch required to accept a Welcome (per groupId).
    /// Set by forget_group to prevent a stale Welcome (from a device itself behind on epoch)
    /// from putting this device back on the wrong branch.
    pub(crate) forgotten_group_min_epochs: HashMap<String, u64>,

    /// The submission of each group's staged commit, kept with it (`pending_submission.rs`).
    pub(crate) pending_submissions: HashMap<String, Vec<u8>>,

    /// The Welcome each settled Add still owes (`owed_welcome.rs`), encoded.
    pub(crate) owed_welcomes: HashMap<String, Vec<u8>>,

    /// Pinned device signature keys and pending device events - see [`crate::device_trust`].
    pub(crate) device_trust: crate::device_trust::DeviceTrust,

    /// Groups joined by an external commit not yet merged. Their tree is pinned at the MERGE - once
    /// the server accepted the join - never at the join: a refused join's tree came from a GroupInfo
    /// nobody vouched for. PERSISTED in the sealed state (`PersistedState::pending_external_joins`),
    /// so a checkpoint and a restart before the merge keep it, and the load-time seed skips the
    /// group. Clearing the join's commit forgets the group (`clear_pending_commit_for`).
    pub(crate) pending_external_joins: std::collections::HashSet<String>,
    /// Graine's departure tracker, persisted with the state (`graine_run.rs`).
    pub(crate) graine_runs: HashMap<String, GraineRun>,
    /// The app's ledgers that describe this state, persisted with it (`app_ledgers.rs`).
    pub(crate) app_ledgers: HashMap<String, String>,
    /// The admission policy of each classified group, persisted with the state (`crate::admission`).
    pub(crate) admission: HashMap<String, crate::admission::AdmissionPolicy>,
    /// The first conversation-kind marker this device held for each group (`PersistedState::held_kinds`).
    /// NEVER pruned by a forget: a forget is the first half of a heal, and the heal's base is exactly
    /// what this ledger judges.
    pub(crate) held_kinds: HashMap<String, Vec<u8>>,
    /// The epoch this device first joined each group at (`PersistedState::joined_epochs`). Never
    /// pruned by a forget, for the same reason as `held_kinds`: a heal is a re-join, and what was
    /// readable before it was never "before this device's time".
    pub(crate) joined_epochs: HashMap<String, u64>,
    /// Groups whose past-epoch-before-join frame was already said this session (process memory only).
    pub(crate) predates_join_said: RefCell<std::collections::HashSet<String>>,
    /// Groups whose held-vs-context mismatch was already said this session (process memory only).
    pub(crate) mismatch_said: RefCell<std::collections::HashSet<String>>,

    pub(crate) state_snapshot: RefCell<StateSnapshotCache>,

    /// Fork findings recorded by the decrypt path and not yet taken (`fork_check.rs`). Process
    /// memory only: a finding is reported by the caller that takes it, never persisted here.
    pub(crate) fork_findings: RefCell<crate::fork_check::ForkFindings>,

    /// How much of the stored keystore this manager holds - see [`StorageView`]. A manager that
    /// does not hold all of it refuses to be written ([`MlsManager::save_state`]).
    pub(crate) storage_view: StorageView,
}

/// How much of the persisted keystore a load kept.
///
/// `Whole` is every load that may be written back. `WithoutKeyPackages` is the push paths' read-only
/// view ([`MlsManager::load_for_push`]): every group, secret and ratchet, and NONE of the stored key
/// packages, which only a Welcome consumes and which were 80% of a 31 MB state that got the iOS
/// notification extension killed at its 65 MB limit on every push (iPhone 12, 2026-12-01). Writing
/// such a manager would erase every key package this device published, so `serialize_state` refuses
/// it at run time (`MlsError::PartialStateNotWritable`) - a checked refusal, not a type-level one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageView {
    /// Every stored entry: the only view that may be persisted.
    Whole,
    /// Every stored entry except the `KeyPackage` ones; never persisted.
    WithoutKeyPackages,
}

impl StorageView {
    /// The storage-key prefix this view drops while reading, or nothing.
    fn skipped_prefix(self) -> &'static [u8] {
        match self {
            StorageView::Whole => b"",
            StorageView::WithoutKeyPackages => b"KeyPackage",
        }
    }
}

/// Every label `openmls_memory_storage` prefixes its storage keys with.
///
/// A key is `label || serde_json(id) || u16 version`, built by that crate's `build_key_from_vec`,
/// so the label is a plain byte PREFIX and a scan can attribute every entry to exactly one owner.
/// Longest match wins when one label is a prefix of another - `Tree` must not swallow
/// `ApplicationExportTree`, and `Psk` must not swallow `ResumptionPsk`.
pub(crate) const STORAGE_LABELS: &[&str] = &[
    "KeyPackage",
    "EncryptionKeyPair",
    "SignatureKeyPair",
    "EpochKeyPairs",
    "Psk",
    "Tree",
    "GroupContext",
    "ApplicationExportTree",
    "InterimTranscriptHash",
    "ConfirmationTag",
    "MlsGroupJoinConfig",
    "OwnLeafNodes",
    "GroupState",
    "QueuedProposal",
    "ProposalQueueRefs",
    "OwnLeafNodeIndex",
    "EpochSecrets",
    "ResumptionPsk",
    "MessageSecrets",
];

/// Which [`STORAGE_LABELS`] prefix a raw storage key belongs to - longest match wins.
///
/// ONE COPY, because two callers ask different questions about the SAME rows: `state_composition`
/// counts them and `key_package_keys` names them. A label rule written twice is those two drifting
/// apart, and the second one deciding a reload is safe when the first would have said otherwise.
/// Longest-match matters: several labels share a prefix, and the shortest would swallow the rest.
fn storage_label(key: &[u8]) -> String {
    STORAGE_LABELS
        .iter()
        .filter(|l| key.starts_with(l.as_bytes()))
        .max_by_key(|l| l.len())
        .map(|l| (*l).to_string())
        .unwrap_or_else(|| "UNKNOWN".to_string())
}

/// One storage label's share of the state: how many entries, and how many bytes they occupy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoragePortion {
    pub label: String,
    pub entries: usize,
    pub bytes: usize,
}

/// WHAT THE STORED KEY PACKAGES ARE, which is the axis that decides what may be reclaimed.
///
/// [`MlsManager::state_composition`] says `KeyPackage 3050x7211906B` and stops there - two thirds
/// of a 10.7 MB state on a Mi 9T, 2026-09-09, against a pool the protocol sizes at FIFTY. A count
/// that large is not one fact, it is several stacked, and they do not have the same remedy:
///
/// - an EXPIRED bundle is already reclaimable and [`MlsManager::prune_key_packages_expired_at`]
///   takes it, so any of these still present are debt with time left to run;
/// - a LAST-RESORT bundle is superseded only by its owner. The server keeps exactly one and never
///   hands it out-and-deletes it, so every earlier one died by an action this device took and
///   nothing can be racing it;
/// - a ONE-TIME bundle absent from the server is ambiguous, and that ambiguity is the whole reason
///   the prune uses expiry alone: the delivery service DELETES the row as it hands it out, so
///   "the server no longer has it" means either "a peer is about to send a Welcome built on it" or
///   "its owner revoked it", and the two want opposite treatment.
///
/// `mint_instants` and `largest_batch` separate the last two from outside. A pool topped up
/// incrementally carries many instants; a pool purged and reminted wholesale carries one instant
/// per round, fifty bundles deep - the signature already measured server-side, where the harness
/// account's fifty prekeys all shared a single timestamp to the microsecond.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyPackageCensus {
    /// Entries proven to be key packages. `last_resort + one_time`, and `undecodable` is beside it.
    pub total: usize,
    /// Bundles carrying the `LastResort` extension - the static fallback, one live at a time.
    pub last_resort: usize,
    /// Bundles without it - the one-time pool, which the protocol sizes at fifty.
    pub one_time: usize,
    /// Of `total`, how many have a `not_after` already elapsed at the instant asked about.
    pub expired: usize,
    /// Entries under a `KeyPackage` key this build could not prove were key packages. Never
    /// counted as either kind, and never deleted - see `for_each_proven_key_package`.
    pub undecodable: usize,
    /// Of `total`, how many leaf capabilities lack the conversation-kind type (built before phase 1
    /// of the signed marker, `conversation_kind.rs`). The measurement the phase 2 gate reads: it
    /// must be zero on every device, and it is deterministic from the package's own bytes.
    pub without_kind: usize,
    /// How many DISTINCT `not_before` instants the bundles carry - one per mint round.
    pub mint_instants: usize,
    /// The most bundles sharing a single `not_before`. Fifty means a wholesale remint.
    pub largest_batch: usize,
}

/// What [`MlsManager::forget_key_packages`] did, split so a caller can tell three things apart.
///
/// A single count would conflate "the purge and the keystore agreed" with "this device never held
/// what the server just deleted for it" - and the second is the shape `reconcilePublishedKeyPackages`
/// exists to catch, arriving from the other direction. A sweep that reports clean while every entry
/// was `not_held` is a device whose keystore has diverged from what it published, which is worth
/// far more than the bytes this reclaimed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ForgetOutcome {
    /// Private bundles found and deleted.
    pub forgotten: usize,
    /// Payloads this device held no private bundle for - it had already lost or spent them.
    pub not_held: usize,
    /// Payloads that would not deserialise, validate, or hash. Never deleted, always counted.
    pub unreadable: usize,
}

impl MlsManager {
    /// What this device's persisted state is MADE OF, heaviest first.
    ///
    /// ## Why this exists, and why it is product code rather than a test helper
    ///
    /// `mls.bin` has been a P1 twice - a phone reached 20 812 360 bytes with a checkpoint costing
    /// 48 s and a PIN unlock 22 s - and BOTH investigations were slowed by the same gap: nothing
    /// could ask a device what its state was made of. The composition had to be inferred from
    /// synthetic states and arithmetic, and on 2026-09-06 that inference was wrong twice in one
    /// evening. A 12.8 MB drop was then attributed to abandoned groups on the strength of a
    /// division, while a bounded per-epoch cost measured minutes later refuted the mechanism that
    /// division implied.
    ///
    /// A number nobody can read off the running system is a number that gets guessed. This makes it
    /// readable: it is the same scan `prune_expired_key_packages` uses, over the same map, exposed
    /// rather than reimplemented - `tests/state_weight.rs` calls THIS instead of carrying its own
    /// copy of the label list, so the measurement and the product can never disagree.
    ///
    /// Bytes are `key.len() + value.len()`, which is the entry's weight in the map rather than in
    /// the CBOR that wraps it - close enough to attribute a megabyte, and it needs no serialisation.
    pub fn state_composition(&self) -> Result<Vec<StoragePortion>, MlsError> {
        let storage = self.provider.storage();
        let values = storage
            .values
            .read()
            .map_err(|e| MlsError::OpenMls(format!("Storage lock poisoned: {e}")))?;

        let mut by_label: HashMap<String, StoragePortion> = HashMap::new();
        for (k, v) in values.iter() {
            let label = storage_label(k);
            let e = by_label.entry(label.clone()).or_insert(StoragePortion {
                label,
                entries: 0,
                bytes: 0,
            });
            e.entries += 1;
            e.bytes += k.len() + v.len();
        }

        let mut rows: Vec<StoragePortion> = by_label.into_values().collect();
        // Heaviest first, then by label so the order is stable for a reader comparing two runs.
        rows.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.label.cmp(&b.label)));
        Ok(rows)
    }

    /// How many leaves of the held trees carry a LEGACY BARE credential (`userId`, no device - builds
    /// before device identities). The measurement that retires the bare reading of
    /// `device_trust::canonical_user_of` (docs/wiki/legacy-compatibility.md): it is printed in every
    /// load's state-composition line, and the shim goes once it reads 0 everywhere.
    pub fn legacy_bare_leaves(&self) -> usize {
        self.groups
            .values()
            .flat_map(|group| group.members())
            .filter(|member| {
                crate::members::credential_identity(&member.credential)
                    .is_ok_and(|id| crate::device_trust::is_legacy_bare_identity(&id))
            })
            .count()
    }

    /// One compact line naming the three heaviest parts of the state, for the load-time log.
    ///
    /// THREE, not all nineteen: a line nobody reads to the end is a line that hides the next defect,
    /// and every composition measured so far has had one part carrying most of the weight. The total
    /// is always printed, so a reader can see at once whether the three explain it.
    pub fn state_composition_summary(&self) -> String {
        match self.state_composition() {
            Ok(rows) => {
                let total: usize = rows.iter().map(|r| r.bytes).sum();
                let head = rows
                    .iter()
                    .take(3)
                    .map(|r| format!("{} {}x{}B", r.label, r.entries, r.bytes))
                    .collect::<Vec<_>>()
                    .join(", ");
                // THE PILE'S SIZE IS ALWAYS PRINTED, not only when it is among the three heaviest:
                // a bounded pile and an unbounded one read the same on a line that omits it (a Mi 9T
                // 2026-12-26 showed no KeyPackage row at all, which proves "under 187 KB" and no more).
                let key_packages = rows
                    .iter()
                    .find(|r| r.label == "KeyPackage")
                    .map_or(0, |r| r.entries);
                format!(
                    "{total}B total; {head}; {} key packages; {}, {} legacy bare leaves; app ledgers {}",
                    key_packages,
                    self.device_trust.pin_summary(),
                    self.legacy_bare_leaves(),
                    self.app_ledgers_weight()
                )
            }
            // NOT SWALLOWED INTO AN EMPTY STRING: a caller logging this would print a line that
            // reads as "the state is made of nothing", which is a worse answer than none.
            Err(e) => format!("unavailable ({e})"),
        }
    }

    /// How many key package bundles this keystore holds - THE AXIS THE RELOAD GUARD CANNOT SEE.
    ///
    /// [`Self::reload_is_monotonic`] compares GROUP EPOCHS and nothing else, and the native foreground
    /// resume replaces the live manager on that evidence alone. Key material is not a group epoch, so
    /// a snapshot predating a mint passes that guard unchanged and installs a keystore missing the
    /// bundles the device published seconds earlier. `key_package_has_private` then answers `false`
    /// about this device's own fresh mints, which is exactly the observation
    /// `reconcilePublishedKeyPackages` reads as "the server holds an orphan" before purging the pool.
    ///
    /// A COLUMN IS ONLY EVIDENCE FOR THE QUESTION IT WAS WRITTEN TO ANSWER. This one exists so the
    /// second axis can be STATED at that boundary rather than assumed, and it deliberately reuses
    /// [`Self::state_composition`]'s scan rather than carrying a second copy of the label rule.
    ///
    /// @returns the number of `KeyPackage` entries, or the storage error that prevented counting
    pub fn key_package_count(&self) -> Result<usize, MlsError> {
        Ok(self
            .state_composition()?
            .into_iter()
            .find(|r| r.label == "KeyPackage")
            .map_or(0, |r| r.entries))
    }

    /// WHICH key package bundles this keystore holds - the axis a COUNT cannot answer.
    ///
    /// [`Self::key_package_count`] says HOW MANY, and the resume guard in `recharger_mls_au_resume`
    /// compared cardinalities: a candidate holding FEWER than the live manager was accused, and one
    /// holding the same number was waved through. Measured on the Mi 9T on 2026-09-08, and it is why
    /// this exists: `REFUSED to purge 6/50 prekey(s) this session published itself` - six of the
    /// device's own fresh mints unbacked by the installed keystore - while
    /// `[RESUME] reload DROPS KEY MATERIAL` did not print once. A reload that drops six bundles and a
    /// mint that adds six leave the cardinality untouched, so the detector written for exactly this
    /// loss was blind to the shape it took.
    ///
    /// A COLUMN IS ONLY EVIDENCE FOR THE QUESTION IT WAS WRITTEN TO ANSWER, and "how many" is not
    /// "which ones". These are the identities, so a caller can name the bundles a reload would LOSE
    /// instead of inferring a loss from a smaller number - and a substitution, which is what the
    /// hardware actually showed, stops being invisible.
    ///
    /// @returns the raw storage keys of every `KeyPackage` entry, or the error that prevented reading
    pub fn key_package_keys(&self) -> Result<BTreeSet<Vec<u8>>, MlsError> {
        let storage = self.provider.storage();
        let values = storage
            .values
            .read()
            .map_err(|e| MlsError::OpenMls(format!("Storage lock poisoned: {e}")))?;
        Ok(values
            .keys()
            .filter(|k| storage_label(k) == "KeyPackage")
            .cloned()
            .collect())
    }

    /// Visits every storage entry under a `KeyPackage` key that this build can DECODE, proof not
    /// yet taken.
    ///
    /// ONE COPY OF THE DECODE, one copy of the proof ([`Self::key_names_bundle`]), and they are
    /// separate because the two callers do not need them in the same proportion. Both still see
    /// the same rows and apply the same proof to anything they act on - that invariant is the
    /// point and is asserted in the tests - but a caller that will only ever act on a HANDFUL of
    /// these rows should not pay a per-row cryptographic proof for all of them.
    ///
    /// @returns how many entries under a `KeyPackage` key could not be DECODED - never visited,
    ///          never deleted, and counted so a reader sees that this build did not understand them
    fn for_each_key_package_bundle<F>(
        &self,
        values: &HashMap<Vec<u8>, Vec<u8>>,
        mut visit: F,
    ) -> usize
    where
        F: FnMut(&[u8], &KeyPackageBundle),
    {
        let mut undecodable = 0usize;
        for (k, v) in values.iter() {
            if !k.starts_with(b"KeyPackage") {
                continue;
            }
            let Ok(bundle) = serde_json::from_slice::<KeyPackageBundle>(v) else {
                undecodable += 1;
                continue;
            };
            visit(k, &bundle);
        }
        undecodable
    }

    /// Whether this stored key really names the bundle it holds - THE proof, in one place.
    ///
    /// The prefix and the decode both LOOK like discrimination and neither is, because serde
    /// ignores unknown fields, so the stored key must be shown to contain the RECOMPUTED hash
    /// reference. The key is `label || json(hash_ref) || version` by construction, which makes the
    /// containment exact.
    ///
    /// It costs a `hash_ref` over the key package plus a serialisation, which is why the callers
    /// choose WHEN to take it rather than having it taken for them: at a thousand-package pool this
    /// proof is most of the walk ([backlog](../../docs/wiki/backlog.md)).
    fn key_names_bundle(&self, k: &[u8], bundle: &KeyPackageBundle) -> bool {
        let Ok(hash_ref) = bundle.key_package().hash_ref(self.provider.crypto()) else {
            return false;
        };
        let Ok(named) = serde_json::to_vec(&hash_ref) else {
            return false;
        };
        k.windows(named.len()).any(|w| w == named.as_slice())
    }

    /// Visits every storage entry this build can PROVE is the key package its own key names.
    ///
    /// [`Self::key_package_census_at`] describes EVERY row, so it takes the proof on every row and
    /// this wrapper is what that reads like. [`Self::prune_key_packages_expired_at`] deletes a
    /// subset, so it walks with [`Self::for_each_key_package_bundle`] and proves only what it is
    /// about to delete - the same proof, on strictly fewer rows, never on a row it acts on without.
    ///
    /// @returns how many entries under a `KeyPackage` key could not be decoded OR could not be
    ///          proven - never visited, and counted so a reader sees this build did not understand
    ///          them
    fn for_each_proven_key_package<F>(
        &self,
        values: &HashMap<Vec<u8>, Vec<u8>>,
        mut visit: F,
    ) -> usize
    where
        F: FnMut(&[u8], &KeyPackageBundle),
    {
        let mut unproven = 0usize;
        let undecodable = self.for_each_key_package_bundle(values, |k, bundle| {
            if self.key_names_bundle(k, bundle) {
                visit(k, bundle);
            } else {
                unproven += 1;
            }
        });
        undecodable + unproven
    }

    /// [`KeyPackageCensus`] for this keystore, at the instant given.
    ///
    /// THE CLOCK IS A PARAMETER FOR THE REASON [`Self::prune_key_packages_expired_at`] TAKES ONE,
    /// and it matters more here: this number is meant to be compared against what the prune WILL
    /// take, and a census that read its own clock could not be asked "what will be reclaimable in
    /// a hundred days" - which is the question the 84-day bound makes a reader ask first.
    ///
    /// Reads only. Nothing here deletes, and nothing here may: the census is the evidence a reclaim
    /// is argued from, and a measurement that mutates its subject cannot be that.
    pub fn key_package_census_at(&self, now_secs: u64) -> Result<KeyPackageCensus, MlsError> {
        let storage = self.provider.storage();
        let values = storage
            .values
            .read()
            .map_err(|e| MlsError::OpenMls(format!("Storage lock poisoned: {e}")))?;

        let mut total = 0usize;
        let mut last_resort = 0usize;
        let mut expired = 0usize;
        let mut without_kind = 0usize;
        // A count per `not_before`, which is what tells a wholesale remint from an incremental
        // top-up without asking the server anything.
        let mut by_instant: HashMap<u64, usize> = HashMap::new();

        let undecodable = self.for_each_proven_key_package(&values, |_k, bundle| {
            let kp = bundle.key_package();
            total += 1;
            if kp.extensions().contains(ExtensionType::LastResort) {
                last_resort += 1;
            }
            if kp.life_time().not_after() < now_secs {
                expired += 1;
            }
            if !crate::conversation_kind::capabilities_list_kind(kp.leaf_node().capabilities()) {
                without_kind += 1;
            }
            *by_instant.entry(kp.life_time().not_before()).or_insert(0) += 1;
        });

        Ok(KeyPackageCensus {
            total,
            last_resort,
            one_time: total - last_resort,
            expired,
            undecodable,
            without_kind,
            mint_instants: by_instant.len(),
            largest_batch: by_instant.values().copied().max().unwrap_or(0),
        })
    }

    /// [`Self::key_package_census_at`] with the clock read rather than given.
    ///
    /// **NOT COMPILED FOR wasm32**, for the reason [`Self::prune_expired_key_packages`] is not:
    /// `std`'s clock is unimplemented there and PANICS rather than erroring, which took down every
    /// web login in v0.16.4. A target that cannot read a clock must not be offered a function that
    /// reads one - callers on wasm have a clock of their own and pass it to the `_at` form.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn key_package_census(&self) -> Result<KeyPackageCensus, MlsError> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .map_err(|e| {
                MlsError::OpenMls(format!("System clock is before the UNIX epoch: {e}"))
            })?;
        self.key_package_census_at(now)
    }

    /// One compact line for the load-time log, beside the composition summary, at the instant given.
    ///
    /// The composition line already prints `KeyPackage 3050x7211906B`, and that is the number that
    /// sent two investigations looking for a mechanism. This says which of them it could be.
    ///
    /// COMPILED FOR EVERY TARGET, and that is the whole point of the parameter. The formatter used
    /// to carry the native-only gate that belongs to the CLOCK, not to the formatting - so the
    /// platform that produced the measurement everybody reasons from could print `KeyPackage 1013x`
    /// and not one word about which of three reclaims applies. A browser has a clock; it passes it.
    pub fn key_package_census_summary_at(&self, now_secs: u64) -> String {
        Self::format_census(self.key_package_census_at(now_secs))
    }

    /// [`Self::key_package_census_summary_at`] with the clock read rather than given.
    ///
    /// **NOT COMPILED FOR wasm32**, for the reason [`Self::key_package_census`] is not: `std`'s
    /// clock is unimplemented there and PANICS rather than erroring. Both wrappers hand their
    /// `Result` to the same formatter, so there is ONE clock read on this target and ONE line
    /// format for every target - the two cannot drift into saying different things.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn key_package_census_summary(&self) -> String {
        Self::format_census(self.key_package_census())
    }

    /// The one rendering of a census, shared by both wrappers above.
    fn format_census(census: Result<KeyPackageCensus, MlsError>) -> String {
        match census {
            Ok(c) => format!(
                "{} proven ({} one-time, {} last-resort); {} expired, {} undecodable; \
                 {} mint instant(s), largest batch {}; {} without the kind type",
                c.total,
                c.one_time,
                c.last_resort,
                c.expired,
                c.undecodable,
                c.mint_instants,
                c.largest_batch,
                c.without_kind
            ),
            // NOT SWALLOWED INTO AN EMPTY STRING, for the reason `state_composition_summary` says:
            // a line reading as "there are no key packages" is a worse answer than none.
            Err(e) => format!("unavailable ({e})"),
        }
    }

    /// Marks the CBOR snapshot stale after any MLS state mutation.
    ///
    /// INVARIANT: every method that mutates `self.provider` storage, `self.groups`,
    /// `self.keypair`, or `forgotten_group_min_epochs` MUST call this (or invalidate the
    /// snapshot directly, as `process_incoming_on_group` does). Forgetting it makes
    /// `save_state` persist a stale snapshot - silent state loss / ratchet desync.
    /// Over-invalidating only costs a rebuild and is always safe.
    pub(crate) fn mark_state_dirty(&self) {
        self.state_snapshot.borrow_mut().invalidate();
    }

    /// Marks the snapshot stale AND records that a ratchet moved. Every path that sends, burns or
    /// decrypts an application frame calls this instead of [`Self::mark_state_dirty`].
    pub(crate) fn mark_ratchet_advanced(&self) {
        self.state_snapshot.borrow_mut().invalidate_ratchet();
    }

    /// True when this manager has sent, burnt or decrypted a frame whose ratchet advance no
    /// serialisation has captured yet - i.e. the newest `mls.bin` is BEHIND this manager.
    ///
    /// **THE QUESTION A RELOAD MUST ASK, AND ONE THE EPOCH CANNOT ANSWER.** `reload_is_monotonic`
    /// compares group epochs; a send or a decrypted application frame moves a GENERATION inside one
    /// epoch, so a snapshot older by a few messages passes it and installs a secret tree behind the
    /// live one: spent generations are re-derived (a frame already read decrypts a second time and
    /// vanishes), and the next send re-issues a generation the peers consumed. Read under the
    /// manager lock, it cannot be crossed by a message arriving between the check and the swap,
    /// which a counter kept by the caller could.
    ///
    /// It is cleared by serialisation, not by the write that follows it: a failed write leaves the
    /// file behind with the flag down, so a writer that read the flag up before serialising and
    /// then failed to write puts it back with [`Self::restore_unsaved_ratchet_advance`].
    pub fn has_unsaved_ratchet_advance(&self) -> bool {
        self.state_snapshot.borrow().ratchet_unsaved
    }

    /// Re-raises [`Self::has_unsaved_ratchet_advance`] after a serialisation whose WRITE failed.
    ///
    /// The serialisation cleared the flag on the assumption that the file would hold what it
    /// exported. When the seal or the write then fails, the file is still behind the live ratchet
    /// with the flag down, and the next resume reload would install it - re-deriving generations
    /// this device already spent. Only a writer that observed the flag UP before serialising may
    /// call this; raising it otherwise refuses reloads for an advance that does not exist.
    pub fn restore_unsaved_ratchet_advance(&self) {
        self.mark_ratchet_advanced();
    }

    /// Invalidates the in-memory CBOR snapshot so the next [`Self::save_state`] rebuilds it.
    /// Exposed for benchmarks and integration tests measuring cold serialization cost.
    pub fn invalidate_persisted_snapshot(&self) {
        self.mark_state_dirty();
    }
    // --- A. INITIALIZATION (Load or Create) ---

    /**
     * Gives a HELD group the message padding once, on load: a group made before the padding persisted
     * `padding_size = 0` and would send unpadded for ever. Idempotent (a group already padded is left
     * alone, nothing is written), and a STATE WRITE when it acts, so it says so. A failure is logged and
     * the group keeps working unpadded: the size is a privacy property, never a reason to lose a group.
     */
    ///
    /// Returns whether a configuration was written. It says nothing per group on the quiet path (a push
    /// decrypt loads every group): the caller prints ONE summary line per load, and only a failure is
    /// said per group.
    fn apply_message_padding(
        provider: &OpenMlsRustCrypto,
        group: &mut MlsGroup,
        group_id: &str,
    ) -> bool {
        let padded = match crate::group::padded_configuration(group.configuration()) {
            Ok(Some(padded)) => padded,
            Ok(None) => return false,
            Err(e) => {
                log::warn!(
                    "apply_message_padding: group={group_id} config unreadable, left unpadded: {e}"
                );
                return false;
            }
        };
        match group.set_configuration(provider.storage(), &padded) {
            Ok(()) => true,
            Err(e) => {
                log::warn!(
                    "apply_message_padding: group={group_id} could not store the padding, left unpadded: {e:?}"
                );
                false
            }
        }
    }

    pub fn load_or_create(
        user_id: &str,
        device_id: &str,
        decrypted_state: Option<Vec<u8>>,
    ) -> Result<Self, MlsError> {
        Self::load_or_create_viewed(user_id, device_id, decrypted_state, StorageView::Whole)
    }

    /// [`Self::load_or_create`] keeping only the part of the keystore `view` names - the one body
    /// both the writable load and the push paths' read-only one ([`Self::load_for_push`]) go through.
    pub(crate) fn load_or_create_viewed(
        user_id: &str,
        device_id: &str,
        decrypted_state: Option<Vec<u8>>,
        view: StorageView,
    ) -> Result<Self, MlsError> {
        let provider = OpenMlsRustCrypto::default();

        if let Some(state_bytes) = decrypted_state {
            // CAS 1 : Restauration
            let state: PersistedState =
                crate::byte_compat::skipping_storage_prefix(view.skipped_prefix(), || {
                    from_reader(state_bytes.as_slice())
                })
                .map_err(|e| MlsError::Serialization(e.to_string()))?;
            // THE PLAINTEXT IS RELEASED HERE, NOT AT THE END OF THE LOAD: everything below reads
            // `state`, and holding both kept a second copy of the whole state alive while the groups
            // were built - the difference between one and two copies of `mls.bin` in a process
            // the OS bounds (the iOS notification extension: 65 MB).
            drop(state_bytes);

            let bundle: IdentityBundle = from_reader(state.identity_bundle.as_slice())
                .map_err(|e| MlsError::Serialization(e.to_string()))?;

            // Deserialize keypair & credential from bytes
            let keypair = SignatureKeyPair::tls_deserialize(&mut bundle.keypair.as_slice())
                .map_err(|_| MlsError::Serialization("Failed to deserialize keypair".into()))?;

            let credential_enum = Credential::tls_deserialize(&mut bundle.credential.as_slice())
                .map_err(|_| MlsError::Serialization("Failed to deserialize credential".into()))?;

            let credential =
                BasicCredential::try_from(credential_enum).map_err(|_| MlsError::InvalidData)?;

            // Verify that the credential identity matches the expected identity.
            // A corrupted or tampered state could contain a credential for a different user/device.
            let expected_identity = format!("{}:{}", user_id, device_id);
            let loaded_identity = String::from_utf8_lossy(credential.identity()).to_string();
            if loaded_identity != expected_identity {
                log::warn!(
                    "load_or_create: identity mismatch - expected={} loaded={}",
                    expected_identity,
                    loaded_identity
                );
                return Err(MlsError::StateIdentityMismatch(format!(
                    "expected {} but state contains {}",
                    expected_identity, loaded_identity
                )));
            }

            // 2. Restore in-memory storage
            {
                let storage = provider.storage();
                let mut lock = storage.values.write().unwrap();
                *lock = state.storage_values;
            }

            // 3. Restore the groups
            let mut groups = HashMap::new();
            let mut padded_now = 0usize;
            for gid_bytes in state.group_ids {
                let group_id = GroupId::from_slice(&gid_bytes);

                // Load using the provider
                if let Some(mut group) = MlsGroup::load(provider.storage(), &group_id)
                    .map_err(|e| MlsError::OpenMls(format!("{:?}", e)))?
                {
                    let group_id_str = String::from_utf8_lossy(&gid_bytes).to_string();
                    if Self::apply_message_padding(&provider, &mut group, &group_id_str) {
                        padded_now += 1;
                    }
                    groups.insert(group_id_str, group);
                }
            }
            if padded_now > 0 {
                // A STATE WRITE, said once per load in which it acted: the next save carries the padded
                // configurations. A read-only push load never saves, so it can say this again on the
                // next load until a foreground save has persisted them.
                log::info!(
                    "load_or_create: message padding applied to {padded_now} of {} held group(s)",
                    groups.len()
                ); // log-safe: two counts of groups, no content
            }

            let mut device_trust = crate::device_trust::DeviceTrust::from_persisted(
                state.device_pins,
                state.device_pins_pruned,
                state.device_events,
                state.device_departures,
                state.member_sightings,
            );
            let pending_external_joins: std::collections::HashSet<String> =
                state.pending_external_joins.into_iter().collect();
            // THE TREES THIS STATE ALREADY HOLDS ARE FIRST SIGHT. Every leaf in them was admitted by
            // a commit this device merged; a state written before pins existed holds none, and an
            // identity pinned since is left untouched. Cheap - one credential parse per leaf - and
            // idempotent, so it runs on every load rather than behind a version flag.
            // This device's own key first, so a manager with no group yet holds the same pins
            // after a reload as before it.
            device_trust.seed_from_tree(&[(
                0,
                String::from_utf8_lossy(credential.identity()).to_string(),
                keypair.public().to_vec(),
            )]);
            // THE KIND EACH HELD GROUP CARRIES IS ADOPTED ONCE (`crate::conversation_kind`): a group held
            // before the ledger existed, or created by a path that does not record it, is held now.
            let mut held_kinds = state.held_kinds;
            for (group_id, group) in &groups {
                if pending_external_joins.contains(group_id) || group.pending_commit().is_some() {
                    continue;
                }
                held_kinds.entry(group_id.clone()).or_insert_with(|| {
                    crate::conversation_kind::marker_bytes(group.extensions())
                        .map(<[u8]>::to_vec)
                        .unwrap_or_default()
                });
            }
            // THE FIRST JOIN OF A GROUP ALREADY HELD (or awaiting its heal) IS UNKNOWN, never guessed: a
            // heal would otherwise write the heal's epoch as the "first" join and demote real losses.
            let mut joined_epochs = state.joined_epochs;
            for group_id in groups.keys() {
                if !pending_external_joins.contains(group_id) {
                    joined_epochs
                        .entry(group_id.clone())
                        .or_insert(crate::welcome::JOIN_EPOCH_UNKNOWN);
                }
            }
            for group_id in state.forgotten_group_min_epochs.keys() {
                joined_epochs
                    .entry(group_id.clone())
                    .or_insert(crate::welcome::JOIN_EPOCH_UNKNOWN);
            }
            let mut seeded = 0usize;
            for (group_id, group) in &groups {
                // A GROUP WITH A COMMIT NOT YET MERGED IS NOT A TREE THIS DEVICE ACCEPTED: an external
                // join's tree is the GroupInfo the server served, and the server may still refuse the
                // join. It is pinned at the merge (`merge_pending_commit_for`), never here.
                if pending_external_joins.contains(group_id) || group.pending_commit().is_some() {
                    log::info!(
                        "load_or_create: {group_id} has a commit not yet merged - its tree is seeded at the first commit merged on it, not now"
                    );
                    device_trust.mark_unseeded(group_id);
                    continue;
                }
                let leaves = crate::device_trust::leaf_keys(group);
                if device_trust.seed_from_tree(&leaves) {
                    seeded += 1;
                }
                // A held tree is one this device accepted: its users were members at its epoch.
                // Idempotent - a user seen earlier keeps the earlier epoch. A key group records none.
                let door = state.admission.get(group_id).copied();
                device_trust.record_sightings(group_id, group.epoch().as_u64(), &leaves, door);
            }
            if seeded > 0 {
                log::info!(
                    "load_or_create: pinned the device keys of {seeded} group tree(s) seen before pins existed"
                );
            }
            {
                let held_leaves: Vec<_> = groups
                    .values()
                    .flat_map(crate::device_trust::leaf_keys)
                    .collect();
                let own = String::from_utf8_lossy(credential.identity()).to_string();
                let mut held: std::collections::HashSet<&str> =
                    held_leaves.iter().map(|(_, id, _)| id.as_str()).collect();
                held.insert(own.as_str());
                device_trust.prune_absent(&held);
                let held_groups: std::collections::HashSet<&str> =
                    groups.keys().map(String::as_str).collect();
                device_trust.prune_departures(&held_groups);
                device_trust.prune_sightings(&held_groups);
            }

            let mut manager = Self {
                provider,
                keypair,
                credential,
                groups,
                forgotten_group_min_epochs: state.forgotten_group_min_epochs,
                pending_submissions: state
                    .pending_submissions
                    .into_iter()
                    .map(|(id, s)| (String::from_utf8_lossy(&id).to_string(), s))
                    .collect(),
                owed_welcomes: state
                    .owed_welcomes
                    .into_iter()
                    .map(|(id, w)| (String::from_utf8_lossy(&id).to_string(), w))
                    .collect(),
                device_trust,
                pending_external_joins,
                graine_runs: state.graine_runs,
                app_ledgers: state.app_ledgers,
                admission: state.admission,
                held_kinds,
                joined_epochs,
                predates_join_said: RefCell::default(),
                mismatch_said: RefCell::default(),
                // Deliberately NOT `from_loaded(state_bytes)`, which would hand the bytes we just
                // read straight back to the first `save_state`. That is a sound optimisation while
                // the encoding is fixed, and exactly wrong across a format change: a device
                // carrying a legacy `mls.bin` would re-persist it verbatim and keep paying the
                // per-byte decode for ever, migrating only if some mutation happened to dirty the
                // cache first. Rebuilding once per session makes the migration deterministic
                // instead of dependent on what the user does next, and the cost is one
                // serialization - never the decode this change exists to remove.
                state_snapshot: RefCell::new(StateSnapshotCache::new_dirty()),
                fork_findings: RefCell::default(),
                storage_view: view,
            };

            // SHED WHAT THIS DEVICE CAN NO LONGER USE, ONCE PER LOAD.
            //
            // Nothing else ever deletes a key package bundle, and two callers mint them without
            // bound - a fresh last-resort package on every connection, and up to 50 more per
            // `republishKeyMaterial`. See `prune_expired_key_packages` for the measurement and for
            // why an elapsed lifetime is the only signal that cannot race a join.
            //
            // HERE rather than on a timer: a load is the one moment that happens exactly once per
            // session, needs no scheduling, and already has the whole state in hand. A clock would
            // add a second path to the same state for no gain, and the rule this repository keeps
            // is that termination comes from a proof and never from a timer.
            //
            // A FAILURE HERE MUST NOT FAIL THE LOAD. Pruning is maintenance: a device that cannot
            // shed old bundles still works, where a device that refuses to load has lost
            // everything. It is logged at a level that accuses, because a prune that never succeeds
            // is the leak coming back and nothing else would say so.
            // AND NOT ON THE WEB, BECAUSE THE GUARD ABOVE CANNOT HOLD THERE. This crate compiles to
            // `wasm32-unknown-unknown`, where `std::time::SystemTime::now()` is not implemented and
            // does not return an error - it PANICS. A panic is not an `Err`, so the `match` below
            // never saw it: `load_or_create` unwound, MLS init failed for every web user on every
            // login, and the login path reported it as `auth_pin_mismatch` - a correct PIN refused,
            // account-wide, in v0.16.4. The clock is a parameter on the function that does the work
            // for exactly this reason; the convenience wrapper that reads a clock is the part that
            // has no business in a crate targeting wasm.
            //
            // Native only is not a compromise here: the 2 338 accumulated bundles that motivated
            // this were measured on a handset, and a browser profile does not live long enough to
            // reach the horizon. When the web needs it, the caller passes `Date.now()/1000` to
            // `prune_key_packages_expired_at` - no clock inside this crate, on any target.
            // A `closed` classification left by an earlier build is dropped once, here, for the same
            // reason a load is the place for the prune below: it happens once per session, with the
            // whole state in hand (`crate::admission`, review of #2817).
            manager.drop_closed_admission_policies();

            #[cfg(not(target_arch = "wasm32"))]
            match manager.prune_expired_key_packages() {
                Ok(0) => {}
                Ok(n) => log::info!("load_or_create: pruned {} expired key package(s)", n),
                Err(e) => log::warn!(
                    "load_or_create: could not prune expired key packages: {}",
                    e
                ),
            }

            // WHAT THE STATE IS MADE OF, ONCE PER LOAD.
            //
            // One line per session, on the one seam every platform loads through, and it is here
            // because the alternative has been paid for twice: `mls.bin` has been a P1 on SIZE
            // alone, and both investigations had to INFER the composition from synthetic states
            // because nothing could ask the running device. That inference was wrong twice in one
            // evening on 2026-09-06 - once blaming key packages for a drop that deleting groups
            // caused, once blaming epochs for a per-group cost a later measurement showed to be
            // bounded.
            //
            // Nobody watches this line. It is the one a reader needs the moment a checkpoint starts
            // costing seconds, and it costs one pass over a map already in memory.
            log::info!(
                "load_or_create: state composition - {}",
                manager.state_composition_summary()
            );
            // THE LEDGERS' BOUND, WITNESSED WHERE THEIR WEIGHT IS READ (`app_ledgers.rs`). The app
            // keeps them under the budget at every write; a state that opens over it means that
            // bound is broken, and every checkpoint of this session pays for it.
            let ledger_bytes = manager.app_ledgers_bytes();
            if ledger_bytes > crate::app_ledgers::APP_LEDGERS_BYTE_BUDGET {
                log::error!(
                    // log-safe: two byte counts, the ledgers' weight and its compile-time budget
                    "load_or_create: the app ledgers weigh {ledger_bytes}B, over their {}B budget - the seen-ledger bound is broken, and every checkpoint writes the excess",
                    crate::app_ledgers::APP_LEDGERS_BYTE_BUDGET
                );
            }

            // THE CENSUS IS NOT PRINTED HERE, AND THAT IS THE ONE THING THIS FUNCTION USED TO DO
            // THAT NOBODY COULD MEASURE.
            //
            // It used to be a `log::info!` on this line, native only. `log::info!` expands to
            // `if level_enabled { ... }`, so with no logger installed its ARGUMENT is never
            // evaluated - and `key_package_census_summary()` deserialises every stored bundle,
            // recomputes its `hash_ref` and scans its key. Every test and every bench in this
            // repository runs with no logger, so all of them measured a load that skipped it while
            // a device, running `tauri-plugin-log` at info, paid for it in full.
            //
            // Criterion on the workstation, 5 groups, 2026-09-17: a cold load at a 1000-package pool is
            // 24.5 ms with a logger installed and 12.9 ms without. **HALF of a cold load was a
            // diagnostic line on the critical path of the first screen**, and that path is the one
            // the user's own cold-start target is about.
            //
            // It is not deleted, it MOVED to where the web has always called it - once MLS is
            // ready, after the first screen, through `logKeyPackageCensus`. That call site's
            // docblock already said in as many words that a thousand deserialised bundles do not
            // belong in front of the connected badge; native was the platform doing exactly that,
            // and the asymmetry (a `!isTauriRuntime()` guard) went with it. One census, one place,
            // both platforms.
            //
            // The COMPOSITION line above stays: 0.2 ms at the same pool, measured in the same run.

            Ok(manager)
        } else {
            // Case 2: First creation
            let ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
            let keypair = SignatureKeyPair::new(ciphersuite.signature_algorithm())
                .map_err(|e| MlsError::OpenMls(format!("{:?}", e)))?;

            let credential =
                BasicCredential::new(format!("{}:{}", user_id, device_id).into_bytes());

            // This device's own key is the first one it pins - see `crate::device_trust`.
            let mut device_trust = crate::device_trust::DeviceTrust::default();
            device_trust.seed_from_tree(&[(
                0,
                format!("{}:{}", user_id, device_id),
                keypair.public().to_vec(),
            )]);

            Ok(Self {
                provider,
                keypair,
                credential,
                groups: HashMap::new(),
                forgotten_group_min_epochs: HashMap::new(),
                pending_submissions: HashMap::new(),
                owed_welcomes: HashMap::new(),
                device_trust,
                pending_external_joins: Default::default(),
                graine_runs: HashMap::new(),
                app_ledgers: HashMap::new(),
                admission: HashMap::new(),
                held_kinds: HashMap::new(),
                joined_epochs: HashMap::new(),
                predates_join_said: RefCell::default(),
                mismatch_said: RefCell::default(),
                state_snapshot: RefCell::new(StateSnapshotCache::new_dirty()),
                fork_findings: RefCell::default(),
                storage_view: StorageView::Whole,
            })
        }
    }

    // --- E. SAVE (CBOR serialization) ---

    pub fn save_state(&self) -> Result<Vec<u8>, MlsError> {
        let mut cache = self.state_snapshot.borrow_mut();
        cache.get_or_build(|| self.serialize_state())
    }

    fn serialize_state(&self) -> Result<Vec<u8>, MlsError> {
        // A VIEW THAT DROPPED PART OF THE KEYSTORE IS NEVER WRITTEN: the bytes would be a state
        // without the key packages this device published, and the first peer to consume one would
        // meet `NoMatchingKeyPackage`. Every caller holding such a view is read-only by contract
        // (`load_for_push`); this is what makes the contract a refusal rather than a comment.
        if self.storage_view != StorageView::Whole {
            log::error!(
                // log-safe: a fixed enum name (Whole / WithoutKeyPackages)
                "serialize_state: REFUSED - this manager was loaded as {:?} and does not hold the whole keystore",
                self.storage_view
            );
            return Err(MlsError::PartialStateNotWritable(format!(
                "{:?}",
                self.storage_view
            )));
        }
        // 1. Serialize the identity (using Ref wrapper to avoid cloning keypair)
        let keypair_bytes = self
            .keypair
            .tls_serialize_detached()
            .map_err(|e| MlsError::OpenMls(format!("Keypair serialization: {:?}", e)))?;

        // Credential is an enum, we convert BasicCredential to Credential for serialization
        let cred_enum: Credential = self.credential.clone().into();
        let credential_bytes = cred_enum
            .tls_serialize_detached()
            .map_err(|e| MlsError::OpenMls(format!("Credential serialization: {:?}", e)))?;

        let bundle = IdentityBundleRef {
            keypair: &keypair_bytes,
            credential: &credential_bytes,
        };

        let mut bundle_bytes = Vec::new();
        into_writer(&bundle, &mut bundle_bytes)
            .map_err(|e| MlsError::Serialization(e.to_string()))?;

        // 2. Snapshot OpenMLS storage under a read lock (no HashMap::clone).
        let storage = self.provider.storage();
        let storage_lock = storage.values.read().unwrap();

        // 3. Collect active group IDs (sorted for stable order; note: storage_values is
        //    an unordered HashMap, so the overall CBOR is not deterministic)
        let mut group_ids: Vec<Vec<u8>> = self
            .groups
            .keys()
            .map(|gid_str| gid_str.as_bytes().to_vec())
            .collect();
        group_ids.sort();

        // 4. Encode the global state without copying storage_values. The submissions are filtered
        //    to the groups still holding their staged commit, so the two cannot disagree on disk.
        let pending_submissions = self.live_pending_submissions();
        let owed_welcomes: HashMap<Vec<u8>, Vec<u8>> = self
            .owed_welcomes
            .iter()
            .map(|(id, w)| (id.as_bytes().to_vec(), w.clone()))
            .collect();
        let device_pins = self.device_trust.persisted_pins();
        let device_events = self.device_trust.persisted_events();
        let device_departures = self.device_trust.persisted_departures();
        let device_pins_pruned = self.device_trust.persisted_pruned();
        let member_sightings = self.device_trust.persisted_sightings();
        let mut pending_external_joins: Vec<String> =
            self.pending_external_joins.iter().cloned().collect();
        pending_external_joins.sort();
        let persisted = PersistedStateSer {
            identity_bundle: &bundle_bytes,
            storage_values: &storage_lock,
            group_ids: &group_ids,
            forgotten_group_min_epochs: &self.forgotten_group_min_epochs,
            pending_submissions: &pending_submissions,
            owed_welcomes: &owed_welcomes,
            device_pins: &device_pins,
            device_events: &device_events,
            device_departures: &device_departures,
            device_pins_pruned: &device_pins_pruned,
            member_sightings: &member_sightings,
            pending_external_joins: &pending_external_joins,
            graine_runs: &self.graine_runs,
            app_ledgers: &self.app_ledgers,
            admission: &self.admission,
            held_kinds: &self.held_kinds,
            joined_epochs: &self.joined_epochs,
        };

        let mut final_bytes = Vec::new();
        into_writer(&persisted, &mut final_bytes)
            .map_err(|e| MlsError::Serialization(e.to_string()))?;

        Ok(final_bytes)
    }

    // --- E. GÉNÉRER MON KEY PACKAGE ---

    /// Builds, persists and serialises one KeyPackage.
    ///
    /// `last_resort` decides the ONE thing that separates the two kinds this device publishes, and
    /// it decides it in the crypto rather than in a convention: `into_group` deletes the private
    /// bundle after a Welcome built on the package is processed *unless* the package carries the
    /// `last_resort` extension (openmls 0.8.1, `group/mls_group/creation.rs:605`). A pool prekey is
    /// claimed once and its server row deleted with it, so it must be forgettable; the static
    /// fallback is served to every peer that finds the pool empty, so it must not be.
    ///
    /// The leaf capabilities have to declare `LastResort` as well - a leaf validates locally that
    /// its capabilities cover the extensions it uses, and a peer re-runs that validation on the
    /// KeyPackage it was handed.
    fn build_key_package(&self, last_resort: bool) -> Result<DatedKeyPackage, MlsError> {
        self.build_key_package_with(last_resort, true)
    }

    /// [`Self::build_key_package`], where `advertise_kind` false builds the package as a client from
    /// before the conversation-kind capability did (only the unit tests ask for that).
    pub(crate) fn build_key_package_with(
        &self,
        last_resort: bool,
        advertise_kind: bool,
    ) -> Result<DatedKeyPackage, MlsError> {
        let ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;

        let credential_with_key = CredentialWithKey {
            credential: self.credential.clone().into(),
            signature_key: self.keypair.public().into(),
        };

        // EVERY leaf advertises the conversation-kind extension type (phase 1 of the signed marker,
        // `conversation_kind.rs`); the fallback also declares `LastResort`.
        let mut builder = KeyPackage::builder();
        if advertise_kind {
            builder = builder
                .leaf_node_capabilities(crate::conversation_kind::leaf_capabilities(last_resort));
        } else if last_resort {
            builder = builder.leaf_node_capabilities(Capabilities::new(
                None,
                None,
                Some(&[ExtensionType::LastResort]),
                None,
                None,
            ));
        }
        if last_resort {
            builder = builder.mark_as_last_resort();
        }

        let key_package_bundle = builder
            .build(
                ciphersuite,
                &self.provider,
                &self.keypair,
                credential_with_key,
            )
            .map_err(|e| MlsError::OpenMls(format!("KeyPackage creation error: {:?}", e)))?;

        // 2. IMPORTANT: Persist the bundle (private key) in the provider's storage
        let key_package = key_package_bundle.key_package();
        let hash_ref = key_package
            .hash_ref(self.provider.crypto())
            .map_err(|e| MlsError::OpenMls(format!("HashRef error: {:?}", e)))?;

        self.provider
            .storage()
            .write_key_package(&hash_ref, &key_package_bundle)
            .map_err(|e| MlsError::OpenMls(format!("Storage error: {:?}", e)))?;

        self.mark_state_dirty();

        // 3. Return the serialized public KeyPackage, WITH the instant it stops being usable.
        //    Read here because here is where it is free and exact: the bundle is in hand, and
        //    recovering it later costs a deserialize plus a signature validation per package.
        let not_after = key_package.life_time().not_after();
        let public = key_package
            .tls_serialize_detached()
            .map_err(|e| MlsError::OpenMls(format!("Serialization error: {:?}", e)))?;
        Ok(DatedKeyPackage { public, not_after })
    }

    /// A one-time prekey for the server-side pool: consumed by the first Welcome built on it.
    pub fn generate_key_package(&self) -> Result<Vec<u8>, MlsError> {
        Ok(self.build_key_package(false)?.public)
    }

    /// Deletes every stored `KeyPackage` bundle whose lifetime has ELAPSED. Returns how many went.
    ///
    /// ## The leak this closes, measured rather than assumed
    ///
    /// Minting a key package writes its private bundle to the provider's storage, and until now
    /// NOTHING ever deleted one that was not consumed by a Welcome. The reconciliation that exists
    /// runs the other way - `reconcilePublishedKeyPackages` purges the SERVER of prekeys whose
    /// private key is gone locally - so a bundle the server has stopped publishing is kept for
    /// ever. Two callers make that unbounded:
    ///
    /// - `generateKeyPackageImpl` republishes a FRESH last-resort package on every connection, and
    /// - `republishKeyMaterial` calls `deleteAllOneTimePrekeys()` and mints up to 50 more, once per
    ///   30 s, on every `NoMatchingKeyPackage` storm.
    ///
    /// `tests/state_weight.rs` weighs the result: a bundle is 1 936 bytes, and 200 of them are
    /// 60% of a state that also holds 41 groups. A phone through the 2026-09 healing campaign
    /// reached a 19 548 753-byte `mls.bin` that took 17 s to checkpoint and 22 s to unlock - about
    /// ten thousand accumulated bundles, which is ~200 purge-and-remint rounds.
    ///
    /// ## Why EXPIRY is the discriminator, and not "the server no longer publishes it"
    ///
    /// "Unpublished" is not the same as "dead": the delivery service DELETES a one-time prekey as
    /// it hands it out, so a bundle can be absent from the server precisely because a peer is about
    /// to send the Welcome built on it. Deleting on that signal would race a join and lose it.
    ///
    /// An elapsed lifetime carries no such ambiguity. `not_after` is set at mint time and openmls
    /// defaults it to 84 days; a Welcome that referenced an expired KeyPackage is invalid under
    /// RFC 9420 and every joiner is entitled to refuse it. So this deletes only what could not have
    /// been used anyway, needs no server round-trip, and cannot race anything - which is what makes
    /// it safe to run unattended at load. It BOUNDS the leak at (mint rate x 84 days) rather than
    /// letting it grow with the life of the install.
    ///
    /// A bundle that fails to decode is LEFT ALONE and counted in the log: it is a byte pattern
    /// this build does not understand, and deleting what one cannot read is how a state gets lost.
    ///
    /// Reads the clock ONCE and hands it to [`Self::prune_key_packages_expired_at`], which is where
    /// the decision actually lives - see there for why the two are separate.
    ///
    /// **NOT COMPILED FOR wasm32**, and the `cfg` is the fix rather than a limitation. `std`'s clock
    /// is unimplemented there and PANICS instead of erroring, which took down every web login in
    /// v0.16.4; a target that cannot read a clock must not be offered a function that reads one.
    /// Callers on wasm have a clock of their own and pass it to
    /// [`Self::prune_key_packages_expired_at`].
    #[cfg(not(target_arch = "wasm32"))]
    pub fn prune_expired_key_packages(&self) -> Result<usize, MlsError> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            // A clock before the epoch cannot say anything is expired, and guessing would delete
            // key material. Prune nothing and say so.
            .map_err(|e| {
                MlsError::OpenMls(format!("System clock is before the UNIX epoch: {e}"))
            })?;
        self.prune_key_packages_expired_at(now)
    }

    /// [`Self::prune_expired_key_packages`] with the current time given rather than read.
    ///
    /// THE CLOCK IS A PARAMETER SO THE RULE CAN BE TESTED WITHOUT ASSERTING ON ONE. `Lifetime`'s own
    /// `is_valid()` consults `SystemTime::now()` internally, so a test written against it could only
    /// prove "nothing minted a moment ago is expired" - it could never reach the branch that
    /// deletes, which is the entire point of this function. Passing `now` in lets a test mint
    /// normally and then ask what the state will look like in a hundred days, which is a statement
    /// about the RULE and not about the machine it ran on.
    ///
    /// Compares against `not_after` alone. `is_valid()` also refuses a package whose `not_before`
    /// is still in the future, and that is a package this device minted moments ago on a machine
    /// with a skewed clock - the one thing that must NOT be deleted.
    pub fn prune_key_packages_expired_at(&self, now_secs: u64) -> Result<usize, MlsError> {
        let storage = self.provider.storage();
        let mut values = storage
            .values
            .write()
            .map_err(|e| MlsError::OpenMls(format!("Storage lock poisoned: {e}")))?;

        // THE ENTRY MUST PROVE IT IS THE KEY PACKAGE ITS OWN KEY NAMES, AND NOT MERELY DECODE -
        // `key_names_bundle` owns that proof, and nothing is deleted without it.
        //
        // **THE PROOF IS TAKEN ON THE DOOMED ROWS AND ON NOTHING ELSE, AND THAT IS THE WHOLE COST
        // OF THIS PASS.** It recomputes a hash reference over the key package and serialises it,
        // per row; the expiry test needs the decoded lifetime and nothing more. On the ordinary
        // load - a device with a large pool and nothing to reclaim - the old order proved a
        // thousand rows to delete none of them, which measured 11.49 ms at a pool of 1000
        // (criterion, workstation, 2026-09-17) on the awaited path of the first screen.
        //
        // The set this deletes is unchanged: expired AND proven, exactly the rows the census
        // counts as expired. What changed is that a row nothing will touch is no longer asked to
        // prove itself - which is why `unproven` below is reported apart from `undecodable`, since
        // it is now a count over CANDIDATES rather than over the whole pool. A column is only
        // evidence for the question it was written to answer.
        let mut doomed: Vec<Vec<u8>> = Vec::new();
        let mut unproven = 0usize;
        let undecodable = self.for_each_key_package_bundle(&values, |k, bundle| {
            if bundle.key_package().life_time().not_after() >= now_secs {
                return;
            }
            if self.key_names_bundle(k, bundle) {
                doomed.push(k.to_vec());
            } else {
                unproven += 1;
            }
        });

        for key in &doomed {
            values.remove(key);
        }
        let pruned = doomed.len();
        drop(values);

        if pruned > 0 || undecodable > 0 || unproven > 0 {
            log::info!(
                "prune_expired_key_packages: removed {} expired bundle(s), left {} undecodable \
                 and {} expired entr(ies) whose key does not name them",
                pruned,
                undecodable,
                unproven
            );
        }
        if pruned > 0 {
            self.mark_state_dirty();
        }
        Ok(pruned)
    }

    /// The PUBLIC key packages this device holds whose leaf capabilities lack the conversation-kind
    /// type (one-time and fallback alike): the pre-phase-1 pool. Decided from each package's own
    /// bytes. It only LISTS them: retiring one is the purge-then-forget path, fed by what the server
    /// confirms it deleted (`forget_key_packages`), never by a delete here, because a peer may hold a
    /// served copy and a Welcome built on a forgotten bundle is lost. **A legacy FALLBACK is never fed
    /// to that path**: the server hands it out without deleting it, so it only expires on its own
    /// (84 days); only one-time packages are retired this way.
    pub fn key_packages_lacking_kind(&self) -> Result<Vec<Vec<u8>>, MlsError> {
        let storage = self.provider.storage();
        let values = storage
            .values
            .read()
            .map_err(|e| MlsError::OpenMls(format!("Storage lock poisoned: {e}")))?;
        let mut lacking = Vec::new();
        self.for_each_proven_key_package(&values, |_k, bundle| {
            let kp = bundle.key_package();
            if !crate::conversation_kind::capabilities_list_kind(kp.leaf_node().capabilities())
                && let Ok(public) = kp.tls_serialize_detached()
            {
                lacking.push(public);
            }
        });
        log::debug!("key_packages_lacking_kind: {} held", lacking.len());
        Ok(lacking)
    }

    /// The device's static fallback, served by the delivery service to every peer that finds the
    /// one-time pool empty. Reusable by construction - see [`Self::build_key_package`].
    pub fn generate_last_resort_key_package(&self) -> Result<DatedKeyPackage, MlsError> {
        self.build_key_package(true)
    }

    /// The one-time pool, each package carrying its own `not_after`.
    ///
    /// They are minted within microseconds of each other and therefore all elapse together, but
    /// each carries its own value rather than one for the batch: the caller publishes them one row
    /// at a time, and a row is only ever evidence for the package it holds.
    pub fn generate_key_packages(&self, count: usize) -> Result<Vec<DatedKeyPackage>, MlsError> {
        (0..count).map(|_| self.build_key_package(false)).collect()
    }

    /// Checks whether the private key for the provided public KeyPackage is still held locally.
    ///
    /// Recomputes the `hash_ref` of the KeyPackage (the key under which its private bundle
    /// was stored at generation time) then queries the keystore. Lets the client detect
    /// KeyPackages published to the server whose local private key has been lost (state reset
    /// or restored from an older backup) - the root cause of `NoMatchingKeyPackage` loops.
    /// These orphan KeyPackages can then be pruned from the server before a peer consumes them.
    pub fn key_package_has_private(&self, kp_bytes: &[u8]) -> Result<bool, MlsError> {
        let kp_in = KeyPackageIn::tls_deserialize(&mut &kp_bytes[..])
            .map_err(|e| MlsError::OpenMls(format!("KeyPackage deserialize error: {:?}", e)))?;
        let key_package = kp_in
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(|e| MlsError::OpenMls(format!("KeyPackage validate error: {:?}", e)))?;
        let hash_ref = key_package
            .hash_ref(self.provider.crypto())
            .map_err(|e| MlsError::OpenMls(format!("HashRef error: {:?}", e)))?;

        let bundle: Option<KeyPackageBundle> = self
            .provider
            .storage()
            .key_package(&hash_ref)
            .map_err(|e| MlsError::OpenMls(format!("Storage read error: {:?}", e)))?;
        Ok(bundle.is_some())
    }

    /// Whether a PUBLIC key package lists the conversation-kind type in its leaf capabilities.
    ///
    /// Decided from the package's own bytes (never a clock or a flag), so the one-time pool remint
    /// can tell a pre-phase-1 package the SERVER still holds from a current one. It reads no
    /// private state and changes nothing.
    pub fn key_package_lists_conversation_kind(&self, kp_bytes: &[u8]) -> Result<bool, MlsError> {
        let kp_in = KeyPackageIn::tls_deserialize(&mut &kp_bytes[..])
            .map_err(|e| MlsError::OpenMls(format!("KeyPackage deserialize error: {:?}", e)))?;
        let key_package = kp_in
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(|e| MlsError::OpenMls(format!("KeyPackage validate error: {:?}", e)))?;
        let lists = crate::conversation_kind::capabilities_list_kind(
            key_package.leaf_node().capabilities(),
        );
        log::debug!("key_package_lists_conversation_kind: {lists}"); // log-safe: a boolean verdict
        Ok(lists)
    }

    /// Forgets the private bundles for key packages the SERVER HAS CONFIRMED IT DELETED.
    ///
    /// ## Why this is the one signal that is safe, when "absent from the server" is not
    ///
    /// [`Self::prune_key_packages_expired_at`] uses an elapsed lifetime and nothing else, and its
    /// docblock says why: the delivery service DELETES a one-time prekey row as it hands it out
    /// (`devices.controller.ts`), so a bundle missing from the server may be missing precisely
    /// because a peer is about to send the Welcome built on it. Deleting on that signal races a
    /// join and loses it.
    ///
    /// A row the server deletes *on its owner's instruction* carries no such ambiguity. It was
    /// still in the pool at that instant, which is the same as saying it had NOT been handed to
    /// anybody - the hand-out is what would have removed it. So nothing can hold it, nothing can
    /// build a Welcome on it, and its private half is dead the moment the purge commits. The caller
    /// passes exactly what the server reported deleting; this forgets exactly that.
    ///
    /// ## The debt this repays, measured
    ///
    /// `republishKeyMaterial` purges the server pool and mints up to 50 more, once per 30 s during
    /// a `NoMatchingKeyPackage` storm. Nothing local ever dropped the previous pool, so every round
    /// orphaned fifty bundles for 84 days. Measured on a Mi 9T on 2026-09-09: **3051 bundles, 2782
    /// of them one-time, against a pool of fifty** - about fifty-six such rounds - and `0 expired`,
    /// so not one of them was reclaimable that day. 7 214 310 bytes of a 10 676 363-byte state.
    ///
    /// ## What it deliberately does NOT do
    ///
    /// It never derives the set itself. A version of this that scanned for "one-time bundles the
    /// server no longer lists" would be the racing delete above wearing a different name, and it
    /// would also reach the bundles a hand-out removed - the exact ones that must survive. The
    /// argument for safety is entirely in WHERE the list comes from, so the list is a parameter.
    ///
    /// Deletion goes through the provider's own `delete_key_package`, not the raw map, so it is
    /// confined to key packages by the API rather than by a prefix test this code would have to get
    /// right.
    ///
    /// A payload that will not deserialise, will not validate, or names a bundle this device does
    /// not hold is COUNTED AND SKIPPED, never fatal: this is maintenance running behind a purge
    /// that already succeeded, and a device that cannot forget one stale bundle still works.
    ///
    /// @param publics serialized public KeyPackages the server reported deleting
    /// @returns how many private bundles were forgotten, and how many entries were skipped
    pub fn forget_key_packages(&self, publics: &[Vec<u8>]) -> Result<ForgetOutcome, MlsError> {
        let mut outcome = ForgetOutcome::default();

        for bytes in publics {
            let Ok(kp_in) = KeyPackageIn::tls_deserialize(&mut &bytes[..]) else {
                outcome.unreadable += 1;
                continue;
            };
            let Ok(key_package) = kp_in.validate(self.provider.crypto(), ProtocolVersion::Mls10)
            else {
                outcome.unreadable += 1;
                continue;
            };
            let Ok(hash_ref) = key_package.hash_ref(self.provider.crypto()) else {
                outcome.unreadable += 1;
                continue;
            };

            // ASKED BEFORE DELETING, so the three outcomes stay distinguishable. `delete_key_package`
            // succeeds on a key that was never there, which would let "the purge and the keystore
            // disagree" - the shape `reconcilePublishedKeyPackages` exists to catch - report as a
            // clean sweep.
            let held: Option<KeyPackageBundle> = self
                .provider
                .storage()
                .key_package(&hash_ref)
                .map_err(|e| MlsError::OpenMls(format!("Storage read error: {:?}", e)))?;
            if held.is_none() {
                outcome.not_held += 1;
                continue;
            }

            self.provider
                .storage()
                .delete_key_package(&hash_ref)
                .map_err(|e| MlsError::OpenMls(format!("Storage delete error: {:?}", e)))?;
            outcome.forgotten += 1;
        }

        if outcome.forgotten > 0 {
            self.mark_state_dirty();
        }
        Ok(outcome)
    }

    /// A last-resort key package this device ALREADY HOLDS and can still publish, if there is one.
    ///
    /// ## The mint this replaces, and why the old one was unbounded
    ///
    /// `generer_key_packages_et_persister` calls [`Self::generate_last_resort_key_package`]
    /// UNCONDITIONALLY on every connection, while the one-time pool beside it is topped up
    /// incrementally (`needed = 50 - existing`, so nothing is minted when the pool is full). The
    /// asymmetry has no reason behind it: a last-resort package is REUSABLE BY CONSTRUCTION - that
    /// is the entire meaning of the extension, and why the delivery service can serve the same one
    /// to every peer that finds the pool empty. Minting a fresh one per connection writes a 2 364-byte
    /// bundle that nothing deletes for 84 days, to replace a package that was still perfectly good.
    ///
    /// Measured on a Mi 9T on 2026-09-09: **269 last-resort bundles**, one per connection since the
    /// store was last empty, 9% of a 3051-bundle keystore.
    ///
    /// Republishing the one already held makes the rotation cadence a property of the package -
    /// instead of every time the socket comes back. That is a cadence a reader can state, which is
    /// what the previous one was not.
    ///
    /// ## Why HALF its lifetime, and not the end of it (2026-12-03)
    ///
    /// The server serves the row a device last published until that device publishes again, which
    /// it does only when it runs a round - on a connection. Republishing a package until it ELAPSED
    /// therefore guaranteed that every published row died before its device replaced it, and the
    /// row stayed dead for as long as the device was away: rotation was triggered by the very event
    /// it should have prevented. Measured on production 2026-12-03 (read-only): 109 of the 541
    /// devices that published that week had republished a package with under 14 days left, and
    /// three current-build rows had elapsed while their devices were away, one of them published
    /// with 12 days to live and not seen for 13.
    ///
    /// So a held package is offered only while AT LEAST HALF its lifetime remains
    /// ([`LAST_RESORT_REPUBLISH_MIN_REMAINING`]). Every row a round publishes then lives at least 42
    /// more days, and a row elapses only when its device has run no round for that long - an
    /// absence, which the server answers with the `expired` refusal, never a package served dead. The
    /// package that is no longer republished is kept until it elapses: a peer may have been served
    /// it, and the prune deletes it on its own lifetime. So a device holds at most two.
    ///
    /// ## Why the newest, and why validity is checked here
    ///
    /// The store may hold many, and they are not interchangeable: an expired one would be published
    /// to a server that will serve it to peers who are all entitled to refuse the Welcome built on
    /// it. So only a package valid at `now_secs` is offered, and of those the newest, so the one
    /// published has the most life left before this has to mint again.
    ///
    /// THE CLOCK IS A PARAMETER for the reason it is on the prune and the census: `SystemTime::now()`
    /// panics on wasm and took every web login down in v0.16.4.
    ///
    /// @returns the PUBLIC key package to republish and the instant it elapses, or `None` if the
    /// device must mint. **The date is the whole reason this is not simply bytes**: a republished
    /// package keeps the `not_after` of the day it was minted, which can be months before the row
    /// the server writes for it, so nothing downstream may derive one from the other.
    pub fn existing_last_resort_key_package(
        &self,
        now_secs: u64,
    ) -> Result<Option<DatedKeyPackage>, MlsError> {
        let storage = self.provider.storage();
        let values = storage
            .values
            .read()
            .map_err(|e| MlsError::OpenMls(format!("Storage lock poisoned: {e}")))?;

        let mut best: Option<(u64, DatedKeyPackage)> = None;
        self.for_each_proven_key_package(&values, |_k, bundle| {
            let kp = bundle.key_package();
            if !kp.extensions().contains(ExtensionType::LastResort) {
                return;
            }
            // A FALLBACK BUILT BEFORE PHASE 1 IS NOT REPUBLISHED, so a fresh one (with the type) is
            // minted: decided from the package's own capabilities, never from a clock or a flag.
            if !crate::conversation_kind::capabilities_list_kind(kp.leaf_node().capabilities()) {
                // Debug: it repeats every round until the fallback expires; `without_kind` of the census carries the fact.
                log::debug!("existing_last_resort_key_package: a held fallback lacks the conversation-kind type, not reused");
                return;
            }
            let life = kp.life_time();
            // BOTH ENDS, not just `not_after`. A package whose `not_before` is still ahead was
            // minted moments ago on a skewed clock, and publishing it would have peers refuse it
            // for being from the future - the same asymmetry the prune documents from the other
            // side, where that package is the one thing that must not be deleted.
            if life.not_after() < now_secs || life.not_before() > now_secs {
                return;
            }
            // HALF ITS LIFETIME LEFT, or it is not republished - see the docblock: a package
            // republished closer to its end dies on the server before its device's next round.
            if !life_left_to_republish(life.not_before(), life.not_after(), now_secs) {
                return;
            }
            let Ok(public) = kp.tls_serialize_detached() else {
                return;
            };
            if best
                .as_ref()
                .is_none_or(|(seen, _)| life.not_before() > *seen)
            {
                best = Some((
                    life.not_before(),
                    DatedKeyPackage {
                        public,
                        not_after: life.not_after(),
                    },
                ));
            }
        });

        Ok(best.map(|(_, dated)| dated))
    }
}
