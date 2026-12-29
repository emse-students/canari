pub mod security;

pub mod admission;
pub mod app_ledgers;
pub mod authorship;
pub(crate) mod byte_compat;
pub mod conversation_kind;
pub mod crypto;
pub mod device_trust;
pub mod fork_check;
pub mod graine_run;
pub mod graine_signature;
pub mod group;
pub mod history_seal;
pub mod keystore;
pub mod logging;
pub mod member_sightings;
pub mod members;
pub mod messaging;
pub mod owed_welcome;
pub mod pending_submission;
pub mod self_update;
pub mod state;
pub mod state_blob;
pub mod vss;
pub mod welcome;

#[cfg(test)]
mod external_join_pending_tests;

// Re-export MlsManager at crate root so that `mls_core::MlsManager` continues to work.
pub use admission::{AdmissionPolicy, AdmissionVerdict, judge_external_commit};
pub use app_ledgers::KEPT_FRAME_PREFIX;
pub use device_trust::{DeviceEvent, LeafTrust};
pub use graine_run::{CommitSummary, GraineRun, GraineRunReading};
pub use member_sightings::MembershipEvidence;
pub use messaging::IncomingApplication;
pub use self_update::StagedSelfUpdateResult;
pub use state::DatedKeyPackage;
pub use state::MlsManager;
pub use state::PersistedState;
pub use welcome::ExternalJoinStanding;

// Re-export keystore types for convenience.
pub use keystore::DeviceKeyStore;
pub use keystore::NoopDeviceKeyStore;

use openmls::prelude::KeyPackageVerifyError;
use openmls::treesync::errors::LifetimeError;
use thiserror::Error;

/// Maximum size for incoming MLS messages (1 MiB).
pub const MAX_MLS_MESSAGE_BYTES: usize = 1_048_576;

// --- Error handling ---

#[derive(Error, Debug)]
pub enum MlsError {
    #[error("Crypto/OpenMLS error: {0}")]
    OpenMls(String),
    #[error("CBOR serialization error: {0}")]
    Serialization(String),
    #[error("Group not found: {0}")]
    GroupNotFound(String),
    #[error("Invalid data")]
    InvalidData,
    /// A manager loaded as a partial view of the keystore (`state::StorageView`, the push paths'
    /// read-only load) was asked to write itself. Refused, because the bytes would erase what the
    /// view left out. Reaching it is a caller defect, never a device condition.
    #[error("PARTIAL_STATE_NOT_WRITABLE: {0}")]
    PartialStateNotWritable(String),
    /// Unrecoverable MLS state: storage corruption, inconsistent state, or
    /// persistent failure after several recovery attempts.
    /// The frontend must trigger a full re-bootstrap of the group.
    #[error("UNRECOVERABLE: {0}")]
    Unrecoverable(String),
    /// All KeyPackages passed to `add_members_bulk` match identities already present in the
    /// group tree ("ghost" member: added locally during a previous attempt whose Welcome
    /// delivery failed). Distinct from validation errors to let the frontend trigger
    /// self-repair (remove then re-add) rather than surfacing a raw error to the user.
    #[error("ALREADY_MEMBER: {0}")]
    AlreadyMember(String),
    /// This device is no longer a member: a Remove commit naming its leaf was applied, so the
    /// group is inactive and NOTHING it holds can be sent again. Distinct from every other send
    /// failure because it is PERMANENT and it is not a fault - the group is intact, we are simply
    /// not in it. A caller that reads this as a transient error retries forever against a peer
    /// group that will refuse every attempt (WP-EVICT-1).
    ///
    /// Reaching this on the SEND path is itself a defect: the Remove commit named us when it was
    /// applied, and `is_group_active` reports it from that moment. This variant is the accusing
    /// backstop for a device that never received the commit at all.
    #[error("EVICTED: {0}")]
    Evicted(String),
    /// No leaf in the tree carries any of the named identities, so a Remove has NOTHING TO DO.
    ///
    /// THE MIRROR OF {@link MlsError::AlreadyMember}, AND IT IS NOT A FAILURE. A caller removing a
    /// stale leaf wants the tree to end up without it; a tree that never had it is that outcome
    /// already, and the ONE state that must be told apart is the third one - the leaf is still
    /// there and the Remove was refused. Those two used to be a single
    /// `OpenMls("No member found for identities: ...")`, distinguishable only by reading the prose,
    /// and this repository's rule is that a distinction carried in a message is a distinction
    /// exactly one call site will make.
    ///
    /// It became load-bearing on 2026-09-04, when a device holding a roster seat nobody follows
    /// began serving itself an external-commit join instead of waiting for ever. A caller that
    /// resets the routing row to `pending` after a Remove it BELIEVES succeeded now invites that
    /// device to add a second leaf beside the one still sitting in the tree - which is the
    /// duplicate-leaf race of 2026-08-26 arrived at from the other side. So `kickStaleLeaf` may
    /// only clear the row when the tree is genuinely without the leaf, and this variant is how it
    /// tells "already gone" from "still there".
    #[error("NO_SUCH_MEMBER: {0}")]
    NoSuchMember(String),
    /// An external join was asked for a group this device ALREADY HOLDS, so nothing was built.
    ///
    /// NOT A FAILURE OF THE JOIN: the group the join was for is here, installed by a Welcome that
    /// landed while the recovery asking for the join was on its way. A caller reads it as "joined"
    /// and stands down. Typed because the caller that used to meet it as
    /// `OpenMls("... already present locally")` read it as a failed build and asked a member to
    /// re-add a device whose leaf was healthy (review of #2466) - and because it is raised BEFORE
    /// `finalize`, which writes the built group into the same storage rows the live one is kept in.
    #[error("GROUP_ALREADY_HELD: {0}")]
    GroupAlreadyHeld(String),
    /// The saved MLS state could not be OPENED: its AEAD tag did not verify, or it is too short to
    /// be an envelope at all.
    ///
    /// **IT NAMES AN OBSERVATION, NOT A CAUSE, AND THAT IS THE WHOLE POINT.** A tag that does not
    /// verify has two explanations the blob alone cannot separate: it was sealed under a DIFFERENT
    /// device key (a PIN rotated on another device - ordinary, and recoverable with the old PIN),
    /// or the ciphertext was ALTERED (corruption - the old PIN is irrelevant and asking for it
    /// sends the user after a credential that never existed). Nothing stored beside the blob says
    /// which; `mls_autosave_ver` is a per-write sequence counter that orders concurrent flushes,
    /// not a key id.
    ///
    /// A FRAMED blob carries a key fingerprint that separates the two (`StateSealedUnderAnotherKey`,
    /// `StateAltered`); this variant is what is left: a LEGACY blob, whose bytes say neither, and a
    /// stub too short to carry a header or a nonce. For those the honest thing is a variant that says
    /// "this did not open" and lets the caller present both possibilities.
    ///
    /// **WHY IT IS A VARIANT AND NOT A MESSAGE.** It used to be
    /// `OpenMls(format!("Decryption: {..}"))`, and the TypeScript classifier that has to act on it
    /// matched two prose needles for the OTHER case and defaulted everything else - this included -
    /// to "your PIN was changed on another device". Measured on 2026-09-08 (CORRUPT-1, CORRUPT-2):
    /// one flipped byte in an 18.4 MB state, and the user is told the wrong cause, offered a
    /// recovery that cannot work, and refused by the PIN they actually hold. A distinction carried
    /// in prose is a distinction exactly one call site will make, and the default arm of a prose
    /// match is where every unrecognised failure silently acquires someone else's diagnosis.
    #[error("STATE_UNDECRYPTABLE: {0}")]
    StateUndecryptable(String),
    /// The saved MLS state OPENED cleanly and carries a credential for a different user or device.
    ///
    /// The opposite situation from {@link MlsError::StateUndecryptable} and it must never share a
    /// recovery with it: this blob decrypted, so the key was right, so **no PIN can repair it** -
    /// pausing to ask for an old one strands the user with nothing to try. What it needs is an
    /// identity rotation, which the caller performs without destroying anything reachable.
    ///
    /// Typed for the same reason as its sibling: it was `OpenMls("Credential identity mismatch:
    /// ..")`, and the two were told apart in TypeScript by matching that prose. Both throws are
    /// this crate's own - neither is an OpenMLS message - so there was never anything to match.
    #[error("IDENTITY_MISMATCH: {0}")]
    StateIdentityMismatch(String),
    /// The saved MLS state is FRAMED and its header names a key that is not the one in hand.
    ///
    /// This is the half of `StateUndecryptable` that a fingerprint can finally separate: the blob was
    /// sealed under a different device key, so the PIN really was rotated on another device and the
    /// OLD one recovers it. Without the header these bytes are indistinguishable from corruption, and
    /// naming them apart is the entire purpose of [`crate::state_blob`].
    ///
    /// It fires on every blob written since step 2 flipped the writer (2026-10-17); a blob an older
    /// build wrote still reads as legacy and answers `StateUndecryptable` until its first rewrite.
    #[error("STATE_KEY_MISMATCH: {0}")]
    StateSealedUnderAnotherKey(String),
    /// The saved MLS state is FRAMED, its header names THE KEY IN HAND, and its tag does not verify:
    /// the bytes were altered after they were sealed (a flipped byte, a truncation).
    ///
    /// The other half of `StateUndecryptable` the fingerprint separates, and the one that decides a
    /// recovery: the key is provably right, so **no PIN can open this state, ever** - asking for an
    /// old one sends the user after a credential that never existed (CORRUPT-1, CORRUPT-2,
    /// 2026-09-08). The caller rotates the device identity, which needs no PIN and destroys nothing
    /// that could still be opened. Never inferred from a failed tag alone: a legacy blob has no header
    /// and stays `StateUndecryptable`.
    #[error("STATE_ALTERED: {0}")]
    StateAltered(String),
    /// Biometric mode, and the platform keystore handed back no key: nothing enrolled yet, the
    /// entry was wiped, or the user cancelled (or could not pass) the biometric sheet.
    ///
    /// **IT SAYS NOTHING ABOUT THE SAVED STATE**, which is why it must never share a recovery with
    /// the three variants above: no blob was opened, so nothing may be rotated or paused for an old
    /// PIN - the caller hands the user to the PIN modal and destroys nothing. It was
    /// `OpenMls("No keystore key and no device_key_b64 provided")`, recognised in TypeScript by a
    /// regex over that sentence at two call sites, and every refused fingerprint also printed the
    /// state classifier's "Unrecognised state-load failure" warning for a failure it had no business
    /// classifying (Mi 9T, 2026-09-28).
    #[error("KEYSTORE_KEY_UNAVAILABLE: {0}")]
    KeystoreKeyUnavailable(String),
    /// Biometric mode, and the user dismissed the biometric sheet (cancel, negative button, system or
    /// app cancel): the key IS in the keystore, it was simply not read. Like
    /// [`Self::KeystoreKeyUnavailable`] it says nothing about the saved state and destroys nothing -
    /// the caller hands the user to the PIN keypad - but it is its own code so no log or reader is
    /// sent looking for a wiped keystore (owner's Android log, 2026-11-25).
    #[error("KEYSTORE_PROMPT_DISMISSED: {0}")]
    KeystorePromptDismissed(String),
    /// Biometric mode, and the keystore READ ITSELF failed: a lockout after too many refused fingers,
    /// a hardware or sensor error, or a decrypt failure. The key may well be there - the read ended
    /// before it could be given - so it is NOT [`Self::KeystoreKeyUnavailable`] (a real "nothing stored"),
    /// and not a dismissal either (the user did not close the sheet). Like both it says nothing about
    /// the saved state and destroys nothing: the caller hands the user to the PIN keypad. It exists so
    /// that a REFUSED READ is never called an empty keystore (owner's Android log, 2026-12-25, where a
    /// refused finger was). `keystore_empty` still has other producers, listed in the wiki
    /// (`auth.md`, "A fingerprint the sensor did not recognise"): a resolved null, a stale key found
    /// and deleted (`resolve_at_rest_key`), a re-key under way, an empty session key after init.
    #[error("KEYSTORE_READ_FAILED: {0}")]
    KeystoreReadFailed(String),
    /// An EXTERNAL commit whose Remove proposals reach beyond the joiner's own prior leaf, refused
    /// before it merged (RFC 9420 section 12.4.3.2; `messaging.rs`, `refuse_foreign_external_remove`).
    ///
    /// Permanent for these bytes: the commit was processed at exactly our epoch, and the tree it
    /// was judged against cannot change. So it is a same-epoch refusal for every caller - typed here
    /// for [`MlsError::decrypt_kind`], and carrying that marker in its text for the two FFI
    /// boundaries that classify on it (`classifyIncomingDecryptError`), so it is ACKed and never
    /// queued or answered with a heal.
    ///
    /// The payload is `group=<id> removed_leaf=<n>` and nothing else: the identities are bytes the
    /// committer chose, and a substring classifier reading them could be steered to another kind.
    /// They go to the ERROR line only.
    #[error("FOREIGN_EXTERNAL_REMOVE: same-epoch refusal {0}")]
    ForeignExternalRemove(String),

    /// A commit carrying a GroupContextExtensions proposal that adds, changes or removes the
    /// conversation-kind marker (`conversation_kind`), refused before the merge: Canari never issues
    /// one, so any such proposal is a member rewriting what the creator signed. Same-epoch refusal,
    /// like [`MlsError::ForeignExternalRemove`]; the payload is `group=<id>` and nothing else (the
    /// marker bytes are the committer's).
    #[error("CONVERSATION_KIND_REWRITE: same-epoch refusal {0}")]
    ConversationKindRewrite(String),

    /// A conversation kind the caller handed over cannot be built (an unknown shape, the same user
    /// twice, an empty or over-long id). Typed, so no caller reads it from prose.
    #[error("invalid conversation kind: {0}")]
    InvalidConversationKind(crate::conversation_kind::ConversationKindError),

    /// A frame naming an epoch AHEAD of the group's (`msg_epoch > group_epoch`), refused before
    /// `process_message` runs: this device missed at least one commit. Typed at the throw
    /// (`messaging.rs`) so no consumer reads it from prose; the text keeps the `epoch gap` wording
    /// the web classifier (`classifyIncomingDecryptError`) still reads across the WASM boundary.
    ///
    /// Retryable like [`DecryptErrorKind::SenderRatchetGap`] - a catch-up closes it - but a kind of
    /// its own, SEPARATE from the native `EpochAhead` answer (read from the frame header before MLS
    /// is asked, designed and silent): an `EpochGap` that survives a catch-up means the replay
    /// stopped early, and is a visible defect.
    #[error("Process error: epoch gap [msg_epoch={msg_epoch}, group_epoch={group_epoch}]")]
    EpochGap { msg_epoch: u64, group_epoch: u64 },
}

/// Classification of an incoming decryption error. THE single source of native string-matching on
/// OpenMLS errors (Rust mirror of `classifyIncomingDecryptError` on the TS side), so
/// `recevoir_message_bytes` and `map_decrypt_outcome` in `src-tauri` cannot diverge. [[S5]]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecryptErrorKind {
    /// Ratchet key already consumed. It will never decrypt, so it is always ACKed and never
    /// requeued - but it is NOT necessarily a duplicate: a sender whose ratchet rewound encrypts a
    /// NEW message at a consumed generation. Only the frame's bytes tell the two apart, which is
    /// why this reaches the frontend as an error rather than as "nothing to show".
    SecretReuse,
    /// The generic `Process error:` arm: an OpenMLS error at our own epoch no arm above names, read
    /// as a sender ratchet gap -> queue/retry. A frame naming a LATER epoch is [`Self::EpochGap`].
    SenderRatchetGap,
    /// The frame names an epoch ahead of ours ([`MlsError::EpochGap`]): a catch-up closes it -> queue
    /// and retry, like `SenderRatchetGap`. Never the native `EpochAhead` answer: one that survives a
    /// catch-up is a defect (the replay stopped early) and stays visible.
    EpochGap,
    /// `TooDistantInTheFuture`: the generation is further ahead than OpenMLS will derive forward
    /// (`maximum_forward_distance`), because this device missed a long run of that sender's frames.
    /// Like `SecretReuse` it will NEVER decrypt - queueing it for retry only accumulates dead rows -
    /// but the cause is the opposite end of the ratchet, and only a new epoch clears it.
    GenerationTooFarAhead,
    /// An APPLICATION frame from an epoch older than ours, whose epoch secrets we no longer hold
    /// (`max_past_epochs` is 2, so this is not simply a frame overtaken by a commit - it is a
    /// re-joined group, which starts with no past epochs). Like `SecretReuse` the plaintext is gone
    /// for good and retrying is dead weight, and like it the frame is a REAL MESSAGE rather than
    /// nothing to show - only a member re-sending it at the current epoch recovers it.
    PastEpochApplication,
    /// A frame THIS device sent, re-offered by a history replay of its own mailbox. There is no
    /// plaintext to recover and nothing was lost - the sender's optimistic render already wrote it
    /// (WP-ECHO-1) - so it is ACKed and, unlike `SenderRatchetGap`, never queued: it can never
    /// decrypt, and the queue is for frames a later attempt can still read.
    OwnMessage,
    /// A frame for a group this device has been REMOVED from. Not a failure of any kind: the
    /// Remove commit retired our leaf, and the frame was in flight or routed by a registry the
    /// removal has not finished cleaning. ACKed and dropped - and, unlike every other kind here,
    /// it must NOT trigger recovery: asking to be re-added is asking the server to undo a
    /// moderation action, and the request that follows can only be refused.
    Evicted,
    /// A frame refused at EXACTLY the epoch it names: the residue of the decrypt path, once the
    /// ratchet kinds above have taken what they recognise. Permanent in the strongest sense
    /// available to this layer, and provably so rather than by observation - the epoch pair is
    /// compared before `process_message` is ever called, an epoch's tree never changes afterwards,
    /// and the past-epoch secrets a later attempt would use are the same ones. So the same bytes
    /// are refused identically for ever: never queue it, always ACK it. What recovers the
    /// plaintext, when there is one, is a member re-sending it - never the server handing the
    /// same bytes back.
    SameEpochRefusal,
    /// Unrecoverable MLS state (corruption/inconsistency): the frontend must re-bootstrap.
    Unrecoverable,
    /// Unclassified.
    Other,
}

impl MlsError {
    /// The CODE of a state-load failure that is a verdict ABOUT THE BYTES - `STATE_ALTERED`,
    /// `STATE_KEY_MISMATCH`, `STATE_UNDECRYPTABLE`, `IDENTITY_MISMATCH` - or `None` for every other
    /// variant (an engine fault, a codec error, anything this reader cannot vouch for).
    ///
    /// Decided HERE, on the variant, so no caller has to recognise a verdict by reading prose: the
    /// web asks it of this reader when WebCrypto refused a v2 blob (`state_blob_verdict` in
    /// `mls-wasm`), and an answer that is not one of these four must stay "unreadable right now"
    /// rather than acquire someone else's recovery. The Tauri `initialiser_mls` command and the
    /// WASM constructor carry the same code as a FIELD ([`StateLoadRefusal`]), so both boundaries
    /// name a verdict with the same word and neither is read out of prose. Each code is also the
    /// prefix of the variant's `Display`, for a reader of the logs - pinned by
    /// `state_load_failure_is_typed.rs`.
    pub fn state_verdict_code(&self) -> Option<&'static str> {
        match self {
            MlsError::StateAltered(_) => Some("STATE_ALTERED"),
            MlsError::StateSealedUnderAnotherKey(_) => Some(STATE_KEY_MISMATCH),
            MlsError::StateUndecryptable(_) => Some("STATE_UNDECRYPTABLE"),
            MlsError::StateIdentityMismatch(_) => Some("IDENTITY_MISMATCH"),
            _ => None,
        }
    }

    /// The CODE a state-LOAD failure carries across a boundary: a verdict about the bytes
    /// ([`Self::state_verdict_code`]) or `KEYSTORE_KEY_UNAVAILABLE` (biometric mode found no key -
    /// not a verdict about the bytes, but a failure the caller answers with the PIN modal), and
    /// `None` for everything else. It is the closed set the frontend's `classifyStateLoadFailure`
    /// reads by TYPE; anything outside it is "unknown" there, accused and never guessed from text.
    pub fn state_load_code(&self) -> Option<&'static str> {
        match self {
            MlsError::KeystoreKeyUnavailable(_) => Some(KEYSTORE_KEY_UNAVAILABLE),
            MlsError::KeystorePromptDismissed(_) => Some(KEYSTORE_PROMPT_DISMISSED),
            MlsError::KeystoreReadFailed(_) => Some(KEYSTORE_READ_FAILED),
            other => other.state_verdict_code(),
        }
    }
}

/// What a failed state load hands a frontend: its CODE ([`MlsError::state_load_code`], decided on
/// the variant) and its message, a sentence for the logs only. Serialized as `{ code, message }` -
/// the Tauri `initialiser_mls` command rejects with it, and `mls-wasm`'s `WasmMlsClient` constructor
/// rejects with the same two fields - so the TypeScript side builds a TYPED error from `code` at the
/// boundary and never reads a recovery out of `message`.
///
/// `code` is `None` for a failure `mls-core` does not type (a codec error, a poisoned lock, an IPC
/// fault): the frontend classifies it `unknown`, explicitly.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct StateLoadRefusal {
    /// One of `STATE_ALTERED`, `STATE_KEY_MISMATCH`, `STATE_UNDECRYPTABLE`, `IDENTITY_MISMATCH`,
    /// `KEYSTORE_KEY_UNAVAILABLE`, `KEYSTORE_PROMPT_DISMISSED`, `KEYSTORE_READ_FAILED`, `SLOT_MOVE_UNFINISHED`, `SLOT_OWNER_UNRECORDED`, `RESET_UNSETTLED`,
    /// or `None`.
    pub code: Option<&'static str>,
    /// The failure's own text - evidence for a reader of the logs, never a discriminator. For a
    /// coded refusal it is the variant's DETAIL, without the code its `Display` leads with: the
    /// code already crosses as its own field and the frontend's typed error puts it back in front,
    /// so carrying it here too printed it twice (`STATE_ALTERED: STATE_ALTERED: ...`). An untyped
    /// refusal keeps the whole `Display`, the only text it has.
    pub message: String,
}

/// The code of [`MlsError::KeystoreKeyUnavailable`] across a boundary - one constant, so the code
/// written ([`MlsError::state_load_code`]) and the code tested
/// ([`StateLoadRefusal::is_keystore_key_unavailable`]) cannot drift apart.
const KEYSTORE_KEY_UNAVAILABLE: &str = "KEYSTORE_KEY_UNAVAILABLE";

/// The code of [`MlsError::KeystorePromptDismissed`], written and tested through this one constant.
const KEYSTORE_PROMPT_DISMISSED: &str = "KEYSTORE_PROMPT_DISMISSED";

/// The code of [`MlsError::KeystoreReadFailed`], written and tested through this one constant.
const KEYSTORE_READ_FAILED: &str = "KEYSTORE_READ_FAILED";

/// The code of [`MlsError::StateSealedUnderAnotherKey`] - one constant for the code written
/// ([`MlsError::state_verdict_code`]) and the code tested
/// ([`StateLoadRefusal::is_sealed_under_another_key`]).
const STATE_KEY_MISMATCH: &str = "STATE_KEY_MISMATCH";

/// The code of a sign-in refused because a move of a local state between two accounts' places on
/// the install (the per-account slot of the native app) was cut part-way and cannot be finished.
/// NOT a verdict about any state's bytes - nothing was opened - so the frontend destroys nothing,
/// offers no reset, and tells the user a restart retries the move.
const SLOT_MOVE_UNFINISHED: &str = "SLOT_MOVE_UNFINISHED";

/// The code of a sign-in that opened its state but could not record, beside it, which account the
/// state is (the per-account slot's owner record - every later switch, push join and save is bound by
/// it). NOT a verdict about the state - it opened - and nothing was installed or destroyed: the cause is
/// the device's storage, and the next sign-in records it again.
const SLOT_OWNER_UNRECORDED: &str = "SLOT_OWNER_UNRECORDED";

/// The code of a sign-in refused because a "forgot PIN" reset of the account is staged and not settled:
/// its state is set apart, and only the server's answer says whether the PIN was reset. NOT a verdict
/// on any state - nothing was opened - so the frontend destroys nothing and asks the user to go online
/// and retry; the retry settles the reset first.
const RESET_UNSETTLED: &str = "RESET_UNSETTLED";

impl StateLoadRefusal {
    /// True when the load found no keystore key (biometric mode: a cancelled or refused sheet, a
    /// wiped entry) - an EXPECTED outcome the caller answers with the PIN modal, read from the
    /// `code` field, never from `message`.
    pub fn is_keystore_key_unavailable(&self) -> bool {
        self.code == Some(KEYSTORE_KEY_UNAVAILABLE)
    }

    /// True when the user dismissed the biometric sheet (`KEYSTORE_PROMPT_DISMISSED`): the key is
    /// there, unread. The same recovery as [`Self::is_keystore_key_unavailable`], a different fact.
    pub fn is_keystore_prompt_dismissed(&self) -> bool {
        self.code == Some(KEYSTORE_PROMPT_DISMISSED)
    }

    /// True when the keystore read itself failed (`KEYSTORE_READ_FAILED`: a lockout, a hardware error,
    /// a decrypt failure). Never an empty keystore: the same keypad, a different fact.
    pub fn is_keystore_read_failed(&self) -> bool {
        self.code == Some(KEYSTORE_READ_FAILED)
    }

    /// True when the saved state is framed under ANOTHER device key (`STATE_KEY_MISMATCH`): the PIN
    /// was changed on another device and the OLD one opens it - an EXPECTED outcome the caller
    /// answers with the old-PIN recovery, read from the `code` field, never from `message`.
    pub fn is_sealed_under_another_key(&self) -> bool {
        self.code == Some(STATE_KEY_MISMATCH)
    }

    /// A sign-in refused because a move between two accounts' state places is unfinished
    /// ([`SLOT_MOVE_UNFINISHED`]); `message` says which, for the logs.
    pub fn slot_move_unfinished(message: String) -> Self {
        Self {
            code: Some(SLOT_MOVE_UNFINISHED),
            message,
        }
    }

    /// True for a [`Self::slot_move_unfinished`] refusal, read from the `code` field.
    pub fn is_slot_move_unfinished(&self) -> bool {
        self.code == Some(SLOT_MOVE_UNFINISHED)
    }

    /// A sign-in refused because a PIN reset of the account waits for the server's answer
    /// ([`RESET_UNSETTLED`]); `message` says so, for the logs.
    pub fn reset_unsettled(message: String) -> Self {
        Self {
            code: Some(RESET_UNSETTLED),
            message,
        }
    }

    /// True for a [`Self::reset_unsettled`] refusal, read from the `code` field.
    pub fn is_reset_unsettled(&self) -> bool {
        self.code == Some(RESET_UNSETTLED)
    }

    /// A sign-in refused because the owner record of the state it opened could not be written
    /// ([`SLOT_OWNER_UNRECORDED`]); `message` says why, for the logs.
    pub fn slot_owner_unrecorded(message: String) -> Self {
        Self {
            code: Some(SLOT_OWNER_UNRECORDED),
            message,
        }
    }

    /// True for a [`Self::slot_owner_unrecorded`] refusal, read from the `code` field.
    pub fn is_slot_owner_unrecorded(&self) -> bool {
        self.code == Some(SLOT_OWNER_UNRECORDED)
    }

    /// True when the saved state OPENED and its credential names another `user:device` than the one
    /// signing in (`IDENTITY_MISMATCH`), read from the `code` field. It does NOT say which half
    /// differs: under the account's own key it is the account's own state with an older device id;
    /// under a legacy PIN-only envelope it may be another account's. The caller decides by the key that
    /// opened it (`load_state_with_key`, `src-tauri/src/commands/mls.rs`).
    pub fn is_identity_mismatch(&self) -> bool {
        self.code == Some("IDENTITY_MISMATCH")
    }
}

impl From<MlsError> for StateLoadRefusal {
    fn from(e: MlsError) -> Self {
        let code = e.state_load_code();
        let message = match e {
            MlsError::StateAltered(detail)
            | MlsError::StateSealedUnderAnotherKey(detail)
            | MlsError::StateUndecryptable(detail)
            | MlsError::StateIdentityMismatch(detail)
            | MlsError::KeystoreKeyUnavailable(detail)
            | MlsError::KeystorePromptDismissed(detail)
            | MlsError::KeystoreReadFailed(detail) => detail,
            other => other.to_string(),
        };
        Self { code, message }
    }
}

impl From<String> for StateLoadRefusal {
    /// A failure that never was an [`MlsError`] (a lock, a path, a join): untyped, by construction.
    fn from(message: String) -> Self {
        Self {
            code: None,
            message,
        }
    }
}

impl MlsError {
    /// Classifies an incoming decryption error from its variant / its OpenMLS message.
    /// Centralizes the substring matching previously duplicated in `src-tauri`. [[S5]]
    pub fn decrypt_kind(&self) -> DecryptErrorKind {
        match self {
            MlsError::Unrecoverable(_) => DecryptErrorKind::Unrecoverable,
            MlsError::Evicted(_) => DecryptErrorKind::Evicted,
            MlsError::EpochGap { .. } => DecryptErrorKind::EpochGap,
            MlsError::ForeignExternalRemove(_) => DecryptErrorKind::SameEpochRefusal,
            MlsError::ConversationKindRewrite(_) => DecryptErrorKind::SameEpochRefusal,
            MlsError::OpenMls(s) if s.contains("SecretReuseError") => DecryptErrorKind::SecretReuse,
            // Before the generic `Process error:` arm: a too-far-ahead generation IS a process
            // error, and reading it as a retryable ratchet gap is what queued a frame that could
            // never decrypt (WP-PENDING-2).
            MlsError::OpenMls(s) if s.contains("TooDistantInTheFuture") => {
                DecryptErrorKind::GenerationTooFarAhead
            }
            // Also before the generic `Process error:` arm, and for the same reason: a past-epoch
            // application frame IS a process error, and reading it as a retryable ratchet gap
            // queues a frame whose epoch secrets are gone - it can never decrypt, however often
            // it is retried.
            MlsError::OpenMls(s) if s.contains("past epoch application frame") => {
                DecryptErrorKind::PastEpochApplication
            }
            // Before the generic `Process error:` arm, and this one is why the rule above is a rule
            // rather than a habit: our own frame IS a process error, and without an arm here it read
            // as a retryable ratchet gap - so native queued a frame it had itself encrypted, then
            // retried it three times before the sweeper removed it. Nothing was lost, but nothing
            // could ever be gained either.
            MlsError::OpenMls(s) if s.contains("CannotDecryptOwnMessage") => {
                DecryptErrorKind::OwnMessage
            }
            // THE LAST SPECIFIC ARM, and the only one whose ORDER is load-bearing rather than
            // merely tidy: `mls-core` emits this marker from the SAME return as
            // `TooDistantInTheFuture` and `SecretReuseError`, so one frame carries two markers and
            // the specific one has to win. It asserts only that the frame's epoch and the group's
            // epoch matched - which is exactly what makes it permanent, and what the generic arm
            // below gets wrong: that one queues the frame in SQLite to be retried against a state
            // that cannot change.
            MlsError::OpenMls(s) if s.contains("same-epoch refusal") => {
                DecryptErrorKind::SameEpochRefusal
            }
            MlsError::OpenMls(s) if s.contains("Process error:") => {
                DecryptErrorKind::SenderRatchetGap
            }
            _ => DecryptErrorKind::Other,
        }
    }
}

/// Result of `add_members_bulk` (stage-only, C7-A unified):
/// `(commit, welcome, added_indices, skipped)`.
///
/// The commit is *staged* (not merged): the caller validates it server-side THEN calls
/// `merge_pending_commit_for` (accepted) or `clear_pending_commit_for` (rejected), so a rejected
/// ADD never leaves the local epoch ahead (no fork). The ratchet tree is exported separately by
/// `export_ratchet_tree_for` AFTER the merge (it requires the post-commit epoch N+1 state the new
/// member joins).
///
/// - `added_indices` gives, in order, the positions (within the input slice `key_packages_bytes`)
///   of the KeyPackages actually included in the commit.
/// - `skipped` gives, for every KeyPackage that is **invalid or unreadable**, its position AND the
///   typed reason it was refused ([`SkippedKeyPackage`]). These are potentially recoverable losses
///   that the caller must surface instead of letting them disappear silently. [[C5]]
///   Positions matching an **already-present** member are NOT counted here: that is intentional
///   deduplication (the device is already - or ghosted - in the tree), reported globally via
///   `MlsError::AlreadyMember` when nothing else was added.
pub type AddMembersBulkResult = (Vec<u8>, Option<Vec<u8>>, Vec<u32>, Vec<SkippedKeyPackage>);

/// Why `add_members_bulk` refused one KeyPackage - a closed set, classified at the throw from the
/// openmls error variant, never from its message.
///
/// THE REASON IS THE WHOLE POINT OF THE SKIP. A skip that carries only an id collapses causes that
/// want opposite fixes: a package that is genuinely unusable (re-mint it) and one that is only
/// stale (wait for the owner to reconnect). The match in [`SkippedKeyPackageReason::from_verify`]
/// is exhaustive on purpose, so an openmls upgrade that adds a refusal fails to compile here rather
/// than landing in a catch-all nobody reads.
///
/// What this CANNOT say: whether the refused package was the owner's last-resort one or a one-time
/// one. The `LastResort` extension lives in the payload `KeyPackageIn` keeps private until it
/// validates, and a refused package never validates; the server, which chose which row to serve,
/// logs `[KP] one-time pool EMPTY` when it fell back to the last-resort one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SkippedKeyPackageReason {
    /// The bytes are not a TLS-encoded KeyPackage at all (empty, truncated, corrupted).
    Undecodable,
    /// Its leaf lifetime ended before now (`LifetimeError::Expired`).
    Expired,
    /// Its leaf lifetime starts after now - the minting device's clock is ahead of ours.
    NotYetValid,
    /// The leaf carries no lifetime at all, which a KeyPackage leaf must.
    MissingLifetime,
    /// The KeyPackage or its leaf node signature does not verify against the key it names.
    InvalidSignature,
    /// It is not an MLS 1.0 KeyPackage.
    UnsupportedProtocolVersion,
    /// Structurally invalid in a way no client of ours mints: a non-KeyPackage leaf source, an init
    /// key equal to the encryption key, or an extension the leaf does not declare or a KeyPackage
    /// may not carry.
    Malformed,
    /// openmls failed internally (`LibraryError`), or the local clock is before the UNIX epoch -
    /// a fault of THIS device, not of the package.
    Internal,
    /// The package is valid, but its credential does not name the device it was fetched for (or
    /// names it with more than one ':'). The bytes came from the delivery service, which chose them;
    /// a package for somebody else, or a malformed identity, is never added under the requested name.
    IdentityMismatch,
    /// The package names the right device, under a signature key this device has NOT pinned for it
    /// (`crate::device_trust`). Nothing today can prove such a change legitimate, so it is refused.
    SignatureKeyChanged,
    /// The group is MARKED (its signed context carries the conversation kind, 0xF1CA) and the
    /// package's leaf capabilities do not list that type: openmls would refuse the whole Add, so the
    /// package is left out and TYPED instead (`conversation_kind.rs`). A device that is not yet on
    /// the build advertising the capability; it is added once it republishes. Never reached while
    /// `CONVERSATION_KIND_MARKER_OPEN` is shut, because no group is marked.
    ConversationKindUnsupported,
}

impl SkippedKeyPackageReason {
    /// The stable wire name, identical in WASM, Tauri (serde) and TypeScript. Kebab-case.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Undecodable => "undecodable",
            Self::Expired => "expired",
            Self::NotYetValid => "not-yet-valid",
            Self::MissingLifetime => "missing-lifetime",
            Self::InvalidSignature => "invalid-signature",
            Self::UnsupportedProtocolVersion => "unsupported-protocol-version",
            Self::Malformed => "malformed",
            Self::Internal => "internal",
            Self::IdentityMismatch => "identity-mismatch",
            Self::SignatureKeyChanged => "signature-key-changed",
            Self::ConversationKindUnsupported => "conversation-kind-unsupported",
        }
    }

    /// Classifies a refusal of `KeyPackageIn::validate` by its variant.
    pub fn from_verify(error: &KeyPackageVerifyError) -> Self {
        match error {
            KeyPackageVerifyError::LifetimeError(LifetimeError::Expired { .. }) => Self::Expired,
            KeyPackageVerifyError::LifetimeError(LifetimeError::NotValidYet { .. }) => {
                Self::NotYetValid
            }
            KeyPackageVerifyError::LifetimeError(LifetimeError::SystemTimeBeforeUnixEpoch)
            | KeyPackageVerifyError::LibraryError(_) => Self::Internal,
            KeyPackageVerifyError::MissingLifetime => Self::MissingLifetime,
            KeyPackageVerifyError::InvalidSignature
            | KeyPackageVerifyError::InvalidLeafNodeSignature => Self::InvalidSignature,
            KeyPackageVerifyError::InvalidProtocolVersion => Self::UnsupportedProtocolVersion,
            KeyPackageVerifyError::InvalidLeafNodeSourceType
            | KeyPackageVerifyError::InitKeyEqualsEncryptionKey
            | KeyPackageVerifyError::UnsupportedExtension
            | KeyPackageVerifyError::ExtensionTypeNotValidInKeyPackage(_) => Self::Malformed,
        }
    }
}

/// Serialised as its [`SkippedKeyPackageReason::as_str`] name, so the Tauri command and the WASM
/// binding hand TypeScript the same string from one table.
impl serde::Serialize for SkippedKeyPackageReason {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

/// One KeyPackage `add_members_bulk` refused: its position in the input slice and why.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct SkippedKeyPackage {
    /// Position within the `key_packages_bytes` slice the caller passed.
    pub index: u32,
    /// The typed cause, classified where openmls refused the package.
    pub reason: SkippedKeyPackageReason,
}

/// Result of `add_member`: `(commit, welcome)`. Staged like [`AddMembersBulkResult`].
pub type AddMemberResult = (Vec<u8>, Option<Vec<u8>>);

/// Result of `add_members_bulk_with_base`: the [`AddMembersBulkResult`] and the external-join base
/// (a GroupInfo in `MlsMessageOut` wire form, ratchet tree included) for the epoch the staged commit
/// CREATES.
///
/// The base is what the caller submits WITH the commit, so the server stores it in the same
/// transaction as the epoch advance (COMM-22, `docs/wiki/protocols/mls-protocol.md`). It describes
/// epoch N+1 while this device is still at N, so it must never be published on its own: only the
/// commit gate accepting the commit makes it true.
pub type AddMembersWithBaseResult = (AddMembersBulkResult, Vec<u8>);

/// Result of `remove_members_for_users` / `remove_members_for_devices`: `(commit, group_info)` -
/// the staged commit and the external-join base for the epoch it creates, under the same rule as
/// [`AddMembersWithBaseResult`].
pub type StagedRemovalResult = (Vec<u8>, Vec<u8>);

/// Result of `replace_device_with_base`: `(commit, welcome, group_info)` - ONE staged commit that
/// removes a device's leaf and adds it back from a fresh KeyPackage, the Welcome for that device, and
/// the external-join base for the epoch the commit creates (same rule as
/// [`AddMembersWithBaseResult`]).
pub type ReplaceDeviceResult = (Vec<u8>, Vec<u8>, Vec<u8>);

#[cfg(test)]
mod skipped_key_package_tests {
    use super::*;

    /// Each reachable openmls refusal lands in its own reason; the two lifetime ends in particular
    /// stay apart, because "expired" and "the minter's clock is ahead" want different fixes.
    #[test]
    fn every_verify_error_is_classified_by_its_variant() {
        let cases = [
            (
                KeyPackageVerifyError::LifetimeError(LifetimeError::Expired {
                    not_after: 1,
                    now: 2,
                }),
                SkippedKeyPackageReason::Expired,
            ),
            (
                KeyPackageVerifyError::LifetimeError(LifetimeError::NotValidYet {
                    not_before: 2,
                    now: 1,
                }),
                SkippedKeyPackageReason::NotYetValid,
            ),
            (
                KeyPackageVerifyError::LifetimeError(LifetimeError::SystemTimeBeforeUnixEpoch),
                SkippedKeyPackageReason::Internal,
            ),
            (
                KeyPackageVerifyError::MissingLifetime,
                SkippedKeyPackageReason::MissingLifetime,
            ),
            (
                KeyPackageVerifyError::InvalidSignature,
                SkippedKeyPackageReason::InvalidSignature,
            ),
            (
                KeyPackageVerifyError::InvalidLeafNodeSignature,
                SkippedKeyPackageReason::InvalidSignature,
            ),
            (
                KeyPackageVerifyError::InvalidProtocolVersion,
                SkippedKeyPackageReason::UnsupportedProtocolVersion,
            ),
            (
                KeyPackageVerifyError::InvalidLeafNodeSourceType,
                SkippedKeyPackageReason::Malformed,
            ),
            (
                KeyPackageVerifyError::InitKeyEqualsEncryptionKey,
                SkippedKeyPackageReason::Malformed,
            ),
            (
                KeyPackageVerifyError::UnsupportedExtension,
                SkippedKeyPackageReason::Malformed,
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(
                SkippedKeyPackageReason::from_verify(&error),
                expected,
                "{error:?}"
            );
        }
    }

    /// The serde form IS the wire name, so the Tauri command and the WASM binding cannot drift.
    #[test]
    fn serialises_as_its_wire_name() {
        let skipped = SkippedKeyPackage {
            index: 3,
            reason: SkippedKeyPackageReason::NotYetValid,
        };
        assert_eq!(
            serde_json::to_string(&skipped).unwrap(),
            r#"{"index":3,"reason":"not-yet-valid"}"#
        );
    }
}
