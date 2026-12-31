//! Background MLS operations shared by Android (JNI) and iOS (C FFI).
//!
//! Every entry point here is key-based: callers hold the raw device key (base64) read from
//! `push_context.json`, never the user's PIN. The on-disk `mls.bin` wire format is
//! `[nonce (12) || ciphertext]` (ChaCha20-Poly1305 direct, no Argon2id, no salt prefix) --
//! always load and save through `MlsManager::load_with_key` / `save_encrypted_with_key`
//! so the format stays defined in exactly one place (`mls_core::security`).

use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use mls_core::crypto::decode_base64_to_32_bytes;
use mls_core::device_trust::{canonical_user_id, canonical_user_of};
use mls_core::MlsManager;

use super::proto_fields::extract_full_message_info;
use super::push_text::PushLanguage;

/// Decodes a base64 device key and loads the MLS manager from the encrypted `mls.bin` bytes.
///
/// Single choke point for the background paths: it keeps the `[nonce || ciphertext]` layout
/// knowledge inside `mls_core` and returns the decoded key so callers can re-encrypt with it.
fn load_manager_with_key_b64(
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
) -> Result<(MlsManager, [u8; 32]), String> {
    let key = decode_base64_to_32_bytes(key_b64.trim())?;
    let manager = MlsManager::load_with_key(user_id, device_id, Some(state_bytes.to_vec()), &key)
        .map_err(|e| e.to_string())?;
    Ok((manager, key))
}

/// A refusal that NAMES ITSELF, for the push-decrypt contract shared by the JNI and the iOS FFI.
///
/// `{"ok": false}` was returned from eleven distinct places - six JNI marshalling faults, an
/// unreadable state, a control frame, an MLS refusal, and an unrenderable plaintext - and every one
/// of them reached the phone's log as the single sentence `decryptProto: ok=false -> decryption
/// failed`. A line that cannot say which of eleven things happened sends its reader nowhere, and it
/// sat in the cross-client campaign's dirt on NOTIF-4 and NOTIF-10 for exactly that reason.
///
/// The reason is a STABLE TOKEN, never prose: the caller decides what to do with it - a control
/// frame is expected and a refused ratchet is not - and a distinction carried in a sentence is a
/// distinction exactly one call site will make.
fn refused(reason: &str) -> serde_json::Value {
    serde_json::json!({ "ok": false, "reason": reason })
}

/// The refusal an MLS decrypt error becomes, split by the one question the native callers ask of
/// it: can a LATER state of this group read the same bytes?
///
/// `mls-refused` - perhaps: the frame names an epoch ahead of ours (`EpochGap` carries the
/// gap fast-fail; on the direct path that case is read from the header first and answered
/// `kind: EpochAhead` without asking MLS, see `MlsManager::frame_epoch_ahead`), or nothing
/// classified it. The commit catch-up and the worker are answers to that.
///
/// `mls-refused-for-good` - no: the frame was refused at an epoch this device already holds, so
/// applying commits builds the NEXT epoch and leaves this one's secrets exactly as they were. It
/// used to come back as `mls-refused` too, and the phone paid `fetchCommitsFromBackend` and a
/// `MlsBackgroundWorker` enqueue per message to learn `catchup: no commit to catch up` - learning
/// by failing what `mls-core` had already said (backlog, 2026-09-05).
///
/// The match is exhaustive on purpose: a new kind must be placed on one side, never defaulted.
fn refused_by_mls(error: &mls_core::MlsError) -> serde_json::Value {
    use mls_core::DecryptErrorKind as K;
    let kind = error.decrypt_kind();
    let reason = match kind {
        K::SenderRatchetGap | K::EpochGap | K::Other => "mls-refused",
        K::SecretReuse
        | K::GenerationTooFarAhead
        | K::PastEpochApplication
        | K::OwnMessage
        | K::Evicted
        | K::SameEpochRefusal
        | K::Unrecoverable => "mls-refused-for-good",
    };
    log::debug!("[PushBG] MLS refusal kind={kind:?} -> {reason}");
    let mut out = refused(reason);
    out["kind"] = serde_json::Value::String(format!("{kind:?}"));
    out
}

/// The push-decrypt paths' loader, `Option`-returning because they degrade to a generic
/// notification rather than surfacing an error.
///
/// THE READ-ONLY VIEW (`MlsManager::load_for_push`): the state is borrowed, never copied, and its key
/// packages are dropped as they are read - the three callers decrypt, read an epoch or replay commits
/// in memory and never write, so they never needed them. That is what keeps the iOS notification
/// extension under its 65 MB jetsam limit on a state that is mostly key packages (measured: 31 MB,
/// killed in the `decrypt` stage of every push, iPhone 12, 2026-12-01). The manager refuses to be
/// written, so a caller added here that persists fails loudly instead of erasing the pool.
fn load_manager_for_push(
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
) -> Option<(MlsManager, [u8; 32])> {
    let loaded = decode_base64_to_32_bytes(key_b64.trim()).and_then(|key| {
        MlsManager::load_for_push(user_id, device_id, state_bytes, &key)
            .map(|manager| (manager, key))
            .map_err(|e| e.to_string())
    });
    match loaded {
        Ok(pair) => Some(pair),
        Err(e) => {
            log::error!("[PushBG] load mls.bin with device key failed: {e}");
            None
        }
    }
}

/// Decodes a JSON array of base64-encoded commit bytes (`["b64","b64",...]`, ordered by ascending
/// base epoch as the server returns them) into raw commit byte vectors for the in-memory catch-up.
/// Malformed entries are skipped rather than aborting the whole set. Shared by the Android JNI and
/// iOS FFI wrappers so both platforms decode commits identically.
pub fn decode_commits_b64_json(json: &str) -> Vec<Vec<u8>> {
    let arr: Vec<String> = serde_json::from_str(json).unwrap_or_default();
    arr.iter().filter_map(|s| STANDARD.decode(s).ok()).collect()
}

/// Decodes the queued epochs the delivery service named: a JSON array of numbers (`[1,2]`). `None` is NOT KNOWN: an empty string (the queue was not read) or anything that
/// is not an array of epochs - a bound that cannot be read is never a bound of none.
pub fn decode_queued_epochs_json(json: &str) -> Option<Vec<u64>> {
    if json.trim().is_empty() {
        return None;
    }
    match serde_json::from_str::<Vec<u64>>(json) {
        Ok(epochs) => Some(epochs),
        Err(e) => {
            log::warn!("[BG_WELCOME] queued epochs unreadable ({e}) - the bound is unknown");
            None
        }
    }
}

/// Decrypts a channel-message push (AES-256-GCM) and returns the message metadata JSON.
///
/// Channel messages are NOT MLS: they are AES-256-GCM encrypted with a per-epoch key the client
/// already holds (mirrored to `graine_seeds.json` by the foreground). The push carries the inline
/// ciphertext (`ciphertext||tag`) and 12-byte nonce; the raw 32-byte epoch key is looked up natively
/// so the plaintext never transits Google/FCM. The decrypted bytes are the same encoded AppMessage
/// proto as MLS, so `extract_full_message_info` parses them identically.
///
/// TEST-ONLY since 2026-11-04: the production path is [`open_graine_push`], which opens with
/// [`open_channel_ciphertext`] and names WHICH step failed; this keeps the plain "opened and
/// renderable, or nothing" shape the cross-version push tests pin the cipher and the proto with.
#[cfg(test)]
pub fn decrypt_channel_message(
    raw_key: &[u8],
    nonce: &[u8],
    ciphertext: &[u8],
    language: PushLanguage,
) -> Option<serde_json::Value> {
    let plaintext = open_channel_ciphertext(raw_key, nonce, ciphertext)?;
    let info = extract_full_message_info(&plaintext, language);
    if info["ok"].as_bool().unwrap_or(false) {
        Some(info)
    } else {
        None
    }
}

/// AES-256-GCM-opens a salon ciphertext (`ciphertext||tag`) - the one cipher step of the v1 half of
/// [`open_graine_push`] (and of the test-only `decrypt_channel_message`), which tells the caller
/// WHICH step failed. None, said at error, when the key or nonce is malformed or the tag does not verify.
fn open_channel_ciphertext(raw_key: &[u8], nonce: &[u8], ciphertext: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::aead::{Aead, KeyInit};
    use aes_gcm::{Aes256Gcm, Key, Nonce};

    if raw_key.len() != 32 {
        log::error!(
            "[ChannelBG] invalid key length: {} (want 32)",
            raw_key.len()
        );
        return None;
    }
    if nonce.len() != 12 {
        log::error!(
            "[ChannelBG] invalid nonce length: {} (want 12)",
            nonce.len()
        );
        return None;
    }
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(raw_key));
    match cipher.decrypt(Nonce::from_slice(nonce), ciphertext) {
        Ok(p) => Some(p),
        Err(e) => {
            log::error!("[ChannelBG] AES-GCM decrypt failed: {e}");
            None
        }
    }
}

/// A salon push as a native service hands it over: the cleartext fields it read off the payload.
///
/// `signature_b64` is empty when the push carried none - a v1 row, or a v2 row the server stripped,
/// which the session's version tells apart.
#[derive(Debug, Clone, Copy)]
pub struct GrainePush<'a> {
    pub channel_id: &'a str,
    pub session_id: &'a str,
    pub index: u32,
    /// The author the server named. Under a v2 session it must be the session's minter.
    pub sender_id: &'a str,
    pub nonce_b64: &'a str,
    pub ciphertext_b64: &'a str,
    pub signature_b64: &'a str,
}

/// Opens a salon push against the seed mirror, and returns the message metadata JSON of
/// `extract_full_message_info` or a `refused` with its reason. An opened answer carries
/// `authorProven`: `true` under a v2 session (minter and signature checked), `false` under v1, whose
/// rows carry no author proof - the one fact a banner needs before it names the push's `senderId`.
///
/// ONE IMPLEMENTATION FOR BOTH PLATFORMS (channel-encryption section 21.5): Android's
/// `nativeOpenGrainePush` and the iOS `canari_native_open_graine_push` hand it the push's fields and
/// the data directory, and every rule the web reader applies to a row is applied here, in the order
/// it applies them:
///
/// - the session is looked up under the push's OWN channel, so a row moved to another salon finds
///   nothing to open with;
/// - an index below the session's floor is refused, as the app refuses it;
/// - under a v2 session the named author must be the minter, the signature must be there, and it
///   must verify against the endorsed session key BEFORE AES-GCM runs with the header as AAD.
///
/// What it cannot do is refuse a REPLAY: a notification path holds no record of the rows it has
/// opened. A replayed push re-shows a banner the device already showed; the app, which does hold
/// that record, shows the row once.
///
/// `language` words what the scanner composes itself ([`PushLanguage`]). `cache_key` is the
/// install's native cache key the platform read (`native_cache`), which opens the sealed mirror;
/// `None` reads only an older build's plaintext mirror and refuses a sealed one as unreadable.
pub fn open_graine_push(
    data_dir: &Path,
    cache_key: Option<&crate::native_cache::CacheKey>,
    push: &GrainePush<'_>,
    language: PushLanguage,
) -> serde_json::Value {
    let held = match crate::commands::push::read_graine_seed(
        data_dir,
        cache_key,
        push.channel_id,
        push.session_id,
    ) {
        Ok(Some(held)) => held,
        Ok(None) => {
            log::debug!(
                "[GraineBG] session {} of channel {} is not mirrored",
                push.session_id,
                push.channel_id
            );
            return refused("seed-not-mirrored");
        }
        Err(e) => {
            log::error!("[GraineBG] mirror unreadable: {e}");
            return refused("mirror-unreadable");
        }
    };
    if push.index < held.first_index {
        log::warn!(
            "[GraineBG] index {} is below session {}'s floor {} - refused, as the app refuses it",
            push.index,
            push.session_id,
            held.first_index
        );
        return refused("below-floor");
    }
    let decode = |name: &str, b64: &str| {
        let bytes = STANDARD.decode(b64.trim()).ok();
        if bytes.is_none() {
            log::error!("[GraineBG] push field {name} is not base64");
        }
        bytes
    };
    let (Some(seed), Some(nonce), Some(ciphertext)) = (
        decode("seed", &held.seed_b64),
        decode("nonce", push.nonce_b64),
        decode("ciphertext", push.ciphertext_b64),
    ) else {
        return refused("push-field-malformed");
    };

    let Some((minter, signing_pk_b64)) = &held.v2 else {
        return open_graine_push_v1(&seed, push, &nonce, &ciphertext, language);
    };
    if canonical_user_id(push.sender_id) != canonical_user_id(minter) {
        log::error!(
            "[GraineBG] REFUSED: push names {} as the author of session {}, minted by {minter}",
            push.sender_id,
            push.session_id
        );
        return refused("author-mismatch");
    }
    if push.signature_b64.is_empty() {
        log::error!(
            "[GraineBG] REFUSED: a row of v2 session {} carries no signature",
            push.session_id
        );
        return refused("signature-missing");
    }
    let (Some(signature), Some(signing_pk)) = (
        decode("signature", push.signature_b64),
        decode("signingPk", signing_pk_b64),
    ) else {
        return refused("push-field-malformed");
    };
    let header = crate::mobile::graine::GraineHeaderV2 {
        channel_id: push.channel_id,
        session_id: push.session_id,
        minter_user_id: minter,
        index: push.index,
    };
    // `open_graine_message_v2` logs which check refused it.
    let plaintext = match crate::mobile::graine::open_graine_message_v2(
        &seed,
        &header,
        &nonce,
        &ciphertext,
        &signature,
        &signing_pk,
    ) {
        Ok(p) => p,
        Err(crate::mobile::graine::GraineV2Error::Signature(_)) => {
            return refused("signature-refused")
        }
        Err(_) => return refused("graine-open-failed"),
    };
    let mut info = extract_full_message_info(&plaintext, language);
    if info["ok"].as_bool().unwrap_or(false) {
        // THE OPEN PROVED THE AUTHOR: the minter check and the signature above both passed, so a
        // banner may NAME the push's `senderId` (`ChannelBannerAuthor`, `channelBannerAuthor`).
        info["authorProven"] = serde_json::Value::Bool(true);
        info
    } else {
        log::debug!(
            "[GraineBG] v2 row of session {} opened and is not renderable",
            push.session_id
        );
        unrenderable_salon_row(&info)
    }
}

/// The refusal an OPENED salon row with nothing to draw becomes - a silent token when the row is
/// deliberately never news (a withdrawn reaction, an event silenced by name), so the push posts
/// nothing; `plaintext-not-renderable` otherwise, which the push draws as the generic line and
/// reports (`libs/contracts/blind-banner-terms.json`, `silent` and `refused`).
fn unrenderable_salon_row(info: &serde_json::Value) -> serde_json::Value {
    use super::proto_fields::{KIND_REACTION_WITHDRAWN, KIND_SILENT_EVENT};
    match info["kind"].as_str() {
        Some(KIND_REACTION_WITHDRAWN) => refused("reaction-withdrawn"),
        Some(KIND_SILENT_EVENT) => refused("silent-event"),
        _ => refused("plaintext-not-renderable"),
    }
}

/// The v1 half of [`open_graine_push`]: no author, no signature, no AAD - what v1 is.
fn open_graine_push_v1(
    seed: &[u8],
    push: &GrainePush<'_>,
    nonce: &[u8],
    ciphertext: &[u8],
    language: PushLanguage,
) -> serde_json::Value {
    let key = match crate::mobile::graine::derive_message_key(seed, push.session_id, push.index) {
        Ok(k) => k,
        Err(e) => {
            log::error!(
                "[GraineBG] cannot derive key for session {} index {}: {e:?}",
                push.session_id,
                push.index
            );
            return refused("graine-open-failed");
        }
    };
    // TWO DIFFERENT FAILURES, NAMED APART (2026-11-04): a ciphertext the key does not open is
    // `graine-open-failed`; a row that opened and has nothing to draw is the v2 half's token. Both
    // used to read `graine-open-failed`, so a withdrawn reaction looked like a broken seed.
    let Some(plaintext) = open_channel_ciphertext(&key, nonce, ciphertext) else {
        return refused("graine-open-failed");
    };
    let mut info = extract_full_message_info(&plaintext, language);
    if !info["ok"].as_bool().unwrap_or(false) {
        log::debug!(
            "[GraineBG] v1 row of session {} opened and is not renderable",
            push.session_id
        );
        return unrenderable_salon_row(&info);
    }
    // A v1 row opens WHOEVER the push names, so the answer says the author is NOT proven: a banner
    // shows the text and names nobody (`ChannelBannerAuthor`) - the server's `senderId` is a claim.
    info["authorProven"] = serde_json::Value::Bool(false);
    info
}

/// Decrypts an end-to-end-encrypted media blob (AES-256-GCM) for a notification thumbnail (WP-XP-3).
///
/// The CEK (`raw_key`, 32 bytes) and IV (`iv`, 12 bytes) come from the MLS-decrypted `MediaMsg`
/// (never from the server); `ciphertext` is the opaque `ciphertext||tag` blob the native handler
/// downloaded from the media service by `mediaId`. Identical crypto to the in-app WebCrypto
/// `decryptMediaBuffer` (single-shot GCM, 16-byte tag appended). Returns the plaintext bytes
/// (image/GIF) or None on any validation/decrypt failure.
pub fn decrypt_media_blob(raw_key: &[u8], iv: &[u8], ciphertext: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::aead::{Aead, KeyInit};
    use aes_gcm::{Aes256Gcm, Key, Nonce};

    if raw_key.len() != 32 {
        log::error!("[MediaBG] invalid key length: {} (want 32)", raw_key.len());
        return None;
    }
    if iv.len() != 12 {
        log::error!("[MediaBG] invalid iv length: {} (want 12)", iv.len());
        return None;
    }

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(raw_key));
    match cipher.decrypt(Nonce::from_slice(iv), ciphertext) {
        Ok(plaintext) => Some(plaintext),
        Err(e) => {
            log::error!("[MediaBG] AES-GCM decrypt failed: {e}");
            None
        }
    }
}

// The stale ledger is named where `mls.bin`'s deletion sweeps it.
use crate::commands::storage::{
    BACKGROUND_JOINS_FILE, BACKGROUND_STAGES_FILE, STALE_WELCOME_LEDGER_FILE,
};
use crate::mobile::native_answer::{Failure, SweepCause};

/// The most groups the background-join ledger names - far above the joins of one absence. A
/// capacity, not a clock: a join beyond it is not noted, said at error, and its conversation asks
/// for no register (`registerOwed.ts`) - the loss is the nickname register, never a message.
pub const BACKGROUND_JOINS_CAPACITY: usize = 256;

/// Notes that a background Welcome JOINED `group_id` (`BACKGROUND_JOINS_FILE`). Written BEFORE the
/// `mls.bin` write that installs it: a note whose install was then refused names a group the state
/// does not hold, and the app believes a note only when the tree it loads holds the group - the
/// ledger is a claim, the tree is the fact. The other order could lose a join between the two
/// writes. A failure is said at error and the join goes on: what is lost is the register ask.
///
/// Returns whether THIS call inserted the note - the only note its caller may take back
/// ([`unnote_refused_background_join`]); one already there was written by another engine.
fn note_background_join(files_dir: &Path, group_id: &str) -> bool {
    let short: String = group_id.chars().take(8).collect();
    let noted =
        crate::commands::storage::with_json_ledger(files_dir, BACKGROUND_JOINS_FILE, |map| {
            if map.contains_key(group_id) {
                return (Some(false), false);
            }
            if map.len() >= BACKGROUND_JOINS_CAPACITY {
                return (None, false);
            }
            map.insert(group_id.to_string(), serde_json::Value::Bool(true));
            (Some(true), true)
        });
    match noted {
        Ok(Some(inserted)) => {
            log::info!("[BG_JOIN] group={short} noted as joined in the background");
            inserted
        }
        Ok(None) => {
            log::error!(
                "[BG_JOIN] group={short} NOT noted: the background-join ledger is full ({BACKGROUND_JOINS_CAPACITY}) - the app will not ask its register"
            );
            false
        }
        Err(e) => {
            log::error!(
                "[BG_JOIN] group={short} NOT noted ({e}) - the app will not ask its register"
            );
            false
        }
    }
}

/// Takes back the note THIS engine inserted for `group_id`, its `mls.bin` write having been refused
/// (review of #3777): the page changed the bytes meanwhile - typically by installing the same Welcome
/// itself, its forget having run while the ledger was still empty - so the join this note claims is
/// not the one the device holds, and left there it would re-owe at the next start a register the
/// page took. Said at error when the ledger cannot be edited.
fn unnote_refused_background_join(files_dir: &Path, group_id: &str) {
    let short: String = group_id.chars().take(8).collect();
    match crate::commands::storage::with_json_ledger(files_dir, BACKGROUND_JOINS_FILE, |map| {
        let removed = map.remove(group_id).is_some();
        (removed, removed)
    }) {
        Ok(_) => log::info!(
            "[BG_JOIN] group={short} not installed (mls.bin write refused) - its note taken back"
        ),
        Err(e) => log::error!(
            "[BG_JOIN] group={short} note NOT taken back after a refused install ({e}) - the next start may owe a register already taken"
        ),
    }
}

/// Removes `group_id` from the background-join ledger - the page installed its Welcome itself, so a
/// note for it is stale (`forget_background_join` command). Said at error when the ledger cannot be
/// edited: the next start may then owe a register already taken.
pub fn forget_background_join(files_dir: &Path, group_id: &str) {
    let short: String = group_id.chars().take(8).collect();
    match crate::commands::storage::with_json_ledger(files_dir, BACKGROUND_JOINS_FILE, |map| {
        let removed = map.remove(group_id).is_some();
        (removed, removed)
    }) {
        Ok(true) => log::info!(
            "[BG_JOIN] group={short} installed by the page - its background note is forgotten"
        ),
        Ok(false) => {}
        Err(e) => log::error!(
            "[BG_JOIN] group={short} note NOT forgotten ({e}) - the next start may owe a register already taken"
        ),
    }
}

/// Takes every group the background-join ledger names, and deletes it - the app's start
/// (`take_background_joins` command). From this call on, each join is the app's to own.
pub fn take_background_joins(files_dir: &Path) -> Result<Vec<String>, String> {
    crate::commands::storage::with_json_ledger(files_dir, BACKGROUND_JOINS_FILE, |map| {
        let taken: Vec<String> = map.keys().cloned().collect();
        let changed = !map.is_empty();
        map.clear();
        (taken, changed)
    })
}
/// The most groups the stale ledger names. A capacity, not a clock: a full ledger is emptied before
/// the next entry, which costs each forgotten group ONE more refused answer and nothing else.
pub const STALE_WELCOME_LEDGER_CAPACITY: usize = 64;

/// The intent a background Welcome records beside its staged Add - the client's `CommitIntent`
/// (`src/lib/mls-client/commitSubmission.ts`), which the foreground reads to settle the commit
/// when the background could not: `self` is this device; the requester (`userId:deviceId`) is the
/// one device excluded from the commit's fan-out, and its device id names the Add's one key package.
/// Those are the two fields `commitAdmits` reads the device the commit ADMITS from, so a settle that
/// merges it owes that device its Welcome. Pinned on both sides by
/// `src/lib/mls-client/test/fixtures/background-welcome-intent.json`.
fn background_welcome_intent(group_id: &str, self_identity: &str, requester: &str) -> Vec<u8> {
    // A device id never holds ':' (`commitAdmits.ts`, `parseDeviceIdentity`): the LAST one splits.
    let requester_device = requester.rsplit(':').next().unwrap_or(requester);
    serde_json::json!({
        "groupId": group_id,
        "self": self_identity,
        "excludeDeviceIds": [requester],
        "keyPackageDevices": [requester_device],
    })
    .to_string()
    .into_bytes()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Runs `edit` on the stale ledger ([`crate::commands::storage::with_json_ledger`]).
fn with_stale_ledger<R>(
    files_dir: &Path,
    edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>) -> (R, bool),
) -> Result<R, String> {
    crate::commands::storage::with_json_ledger(files_dir, STALE_WELCOME_LEDGER_FILE, edit)
}

/// The digest naming ONE stage in the stages ledger: the commit it staged, so a settle forgets its
/// own stage and never a later one of the same group.
fn stage_digest(commit: &[u8]) -> String {
    hex(&crate::concurrency::mls_bin_digest(commit))
}

/// Records that `group_id`'s Add of `commit` is staged in `mls.bin` from `base_epoch`, so the
/// foreground's next load reports it whoever settles it
/// ([`crate::commands::storage::report_background_stages`]). Runs UNDER the hold of the `mls.bin`
/// write lock that wrote the stage
/// ([`crate::concurrency::background_write_mls_bin_if_unchanged_and_cold_then`]), so a sign-out's
/// sweep removes both or neither.
fn note_stage_left_held(files_dir: &Path, group_id: &str, base_epoch: u64, commit: &[u8]) {
    let noted =
        crate::commands::storage::edit_json_ledger_held(files_dir, BACKGROUND_STAGES_FILE, |map| {
            map.insert(
                group_id.to_string(),
                serde_json::json!({ "baseEpoch": base_epoch, "commit": stage_digest(commit) }),
            );
            ((), true)
        });
    if let Err(e) = noted {
        log::error!(
            "[BG_WELCOME] stage of group={} not noted ({e}) - the foreground settles it, but will not report it",
            group_id.chars().take(8).collect::<String>()
        );
    }
}

/// Forgets `group_id`'s stage of `commit`: this engine settled it (or found it settled), so nothing
/// is left for the foreground to report. ONLY THAT STAGE: an entry naming another commit is a later
/// stage of the same group, which is still owed its report.
fn forget_stage(files_dir: &Path, group_id: &str, commit: &[u8]) {
    let digest = stage_digest(commit);
    let forgot =
        crate::commands::storage::with_json_ledger(files_dir, BACKGROUND_STAGES_FILE, |map| {
            let ours = map
                .get(group_id)
                .and_then(|e| e.get("commit"))
                .and_then(serde_json::Value::as_str)
                == Some(digest.as_str());
            let removed = ours && map.remove(group_id).is_some();
            ((), removed)
        });
    if let Err(e) = forgot {
        log::warn!(
            "[BG_WELCOME] stage of group={} not forgotten ({e}) - the foreground's load reports it settled",
            group_id.chars().take(8).collect::<String>()
        );
    }
}

/// Whether the server already refused, as stale, a Welcome for `group_id` built from THESE
/// `mls.bin` bytes - and so whether answering again could only be refused again.
///
/// A PROOF, NOT A CLOCK. The gate's answer is a function of the base the commit was built on and
/// of the group's epoch, and the server's epoch only moves forward: the same bytes build a commit on
/// the same base, which the gate refuses again. Any write to `mls.bin` - the foreground's
/// checkpoint, a background Welcome received, an outbox drain - changes the digest and lifts the
/// entry, so the device answers again as soon as it holds anything new. Until then the newcomer's
/// re-ask cadence (`requestReAdd`, every 60 s while its app is open) costs this phone one file read
/// per ask instead of an add-lock, a key-package fetch, a load, a commit and a refusal.
#[cfg(test)]
pub fn welcome_request_known_stale(files_dir: &Path, state_bytes: &[u8], group_id: &str) -> bool {
    welcome_request_known_stale_at(files_dir, state_bytes, group_id, None)
}

/// [`welcome_request_known_stale`], for a caller that knows how far it can reach: `reached` is the
/// epoch of the group this phone would hold after applying every commit it has (`None`: it has not
/// asked). **The proof holds only while the phone has learned nothing newer**: the memo names the
/// epoch the server was at, and a phone whose known commits reach it builds on a base that is no
/// longer the refused one - so the memo is then moot, and the request is answered.
pub fn welcome_request_known_stale_at(
    files_dir: &Path,
    state_bytes: &[u8],
    group_id: &str,
    reached: Option<u64>,
) -> bool {
    let digest = hex(&crate::concurrency::mls_bin_digest(state_bytes));
    let known = with_stale_ledger(files_dir, |map| {
        let entry = map.get(group_id);
        let same_bytes =
            entry.and_then(|e| e.get("digest")).and_then(|d| d.as_str()) == Some(digest.as_str());
        let moot = match (
            reached,
            entry
                .and_then(|e| e.get("serverEpoch"))
                .and_then(|v| v.as_u64()),
        ) {
            (Some(reached), Some(server)) => reached >= server,
            _ => false,
        };
        (same_bytes && !moot, false)
    });
    match known {
        Ok(known) => known,
        Err(e) => {
            log::warn!("[BG_WELCOME] stale ledger unreadable ({e}) - answered as not known");
            false
        }
    }
}

/// The ledger key of a refused TARGET of `group_id`, beside the group's own (stale) entry.
fn refused_target_key(group_id: &str, target: &str) -> String {
    format!("{group_id}|{target}")
}

/// Whether a Welcome for `target` (`userId:deviceId`) in `group_id`, built from THESE `mls.bin`
/// bytes, was already refused - and if so the token saying why: `stale-epoch-known` (the base was
/// behind the server, whoever the target) or `target-refused-known` (the server refused this
/// target: `welcome_target_unknown` / `welcome_target_not_member`).
///
/// The same proof as [`welcome_request_known_stale`]: any write to `mls.bin` lifts both. A target
/// the server admits after the refusal - a grant, a re-registration - is answered from the next
/// bytes this phone holds, or by any other holder or the foreground, which keep no such memo.
pub fn welcome_request_known_refused(
    files_dir: &Path,
    state_bytes: &[u8],
    group_id: &str,
    target: &str,
) -> Option<&'static str> {
    welcome_request_known_refused_at(files_dir, state_bytes, group_id, target, None)
}

/// [`welcome_request_known_refused`] for a caller that knows the epoch its commits reach (see
/// [`welcome_request_known_stale_at`]).
pub fn welcome_request_known_refused_at(
    files_dir: &Path,
    state_bytes: &[u8],
    group_id: &str,
    target: &str,
    reached: Option<u64>,
) -> Option<&'static str> {
    if welcome_request_known_stale_at(files_dir, state_bytes, group_id, reached) {
        return Some("stale-epoch-known");
    }
    let digest = hex(&crate::concurrency::mls_bin_digest(state_bytes));
    let key = refused_target_key(group_id, target);
    let known = with_stale_ledger(files_dir, |map| {
        let entry = map.get(&key);
        let same_bytes =
            entry.and_then(|e| e.get("digest")).and_then(|d| d.as_str()) == Some(digest.as_str());
        let newcomer = entry
            .and_then(|e| e.get("newcomer"))
            .and_then(|n| n.as_bool())
            == Some(true);
        (same_bytes.then_some(newcomer), false)
    });
    match known {
        Ok(Some(true)) => Some("newcomer-known"),
        Ok(Some(false)) => Some("target-refused-known"),
        Ok(None) => None,
        Err(e) => {
            log::warn!("[BG_WELCOME] stale ledger unreadable ({e}) - answered as not known");
            None
        }
    }
}

/// The manager [`welcome_request_refused_before_the_lock`] loaded, HANDED to the prepare that follows
/// in the same push so `mls.bin` is decrypted once: the prepare takes it when - and only when - the
/// bytes it was given under the state lock are the very bytes this manager was loaded from (the
/// `mls_bin_digest` equality is the proof, never a clock), for the same account and device. One
/// slot, replaced by the next read, emptied by the take; a push that stops between the two (no add
/// lock, no KeyPackage) leaves it to the next read, in a process that is the push's own.
struct PreLockLoad {
    digest: [u8; 32],
    user_id: String,
    device_id: String,
    manager: MlsManager,
    key: [u8; 32],
}

fn pre_lock_slot() -> &'static std::sync::Mutex<Option<PreLockLoad>> {
    static SLOT: std::sync::OnceLock<std::sync::Mutex<Option<PreLockLoad>>> =
        std::sync::OnceLock::new();
    SLOT.get_or_init(|| std::sync::Mutex::new(None))
}

/// Keeps `manager`, loaded from `state_bytes`, for the prepare of the same push.
fn keep_pre_lock_load(
    state_bytes: &[u8],
    user_id: &str,
    device_id: &str,
    manager: MlsManager,
    key: [u8; 32],
) {
    let load = PreLockLoad {
        digest: crate::concurrency::mls_bin_digest(state_bytes),
        user_id: user_id.to_string(),
        device_id: device_id.to_string(),
        manager,
        key,
    };
    match pre_lock_slot().lock() {
        Ok(mut slot) => *slot = Some(load),
        Err(e) => {
            log::warn!("[BG_WELCOME] pre-lock manager not kept ({e}) - the prepare loads its own")
        }
    }
}

/// Takes the kept manager when it was loaded from exactly `state_bytes` for this account and device.
/// Otherwise empties the slot and answers `None`: the prepare loads the bytes it holds.
fn take_pre_lock_load(
    state_bytes: &[u8],
    user_id: &str,
    device_id: &str,
) -> Option<(MlsManager, [u8; 32])> {
    let load = pre_lock_slot().lock().ok()?.take()?;
    if load.digest == crate::concurrency::mls_bin_digest(state_bytes)
        && load.user_id == user_id
        && load.device_id == device_id
    {
        return Some((load.manager, load.key));
    }
    log::debug!(
        "[BG_WELCOME] mls.bin moved since the pre-lock read - the prepare loads the bytes it holds"
    );
    None
}

/// Whether a `welcome_request` for `target` in `group_id` is refused BEFORE the add lock and the
/// KeyPackage fetch, cheapest first: the state is someone else's right now (`foreground-active`,
/// `warm-process` - no file is decrypted to learn it), the ledger's answer
/// ([`welcome_request_known_refused`]), or the tree's own: `newcomer` when `target`'s USER holds no
/// leaf in the group as THESE `mls.bin` bytes hold it.
///
/// **A NEW PERSON IS NEVER ADDED FROM A PUSH** ([`prepare_welcome_background_with_key`]), and that
/// verdict needs only the tree - so it is read before the lock, the 2 s retries and the HTTP fetch
/// the prepare would cost to reach the same refusal, and RECORDED against these bytes, so the next
/// ask from the same `mls.bin` is answered from the ledger with one file read (`newcomer-known`).
/// The same proof as every ledger entry: any write to `mls.bin` lifts it, and a member's Add of the
/// person is a commit, which this phone applies and writes. A user who holds a leaf is answered by
/// the prepare, which is handed the manager loaded here ([`PreLockLoad`]). A state or tree that
/// cannot be read decides nothing here (`None`) and is said once, by the prepare's own token.
/// `reached` is the epoch the caller's fetched commits bring the group to, or `None`: a stale memo
/// refuses only while it is not reached ([`welcome_request_known_stale_at`]).
#[allow(clippy::too_many_arguments)]
pub fn welcome_request_refused_before_the_lock(
    files_dir: &Path,
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    group_id: &str,
    target: &str,
    reached: Option<u64>,
) -> Option<&'static str> {
    // The prepare's own first two refusals, read from two flags: nothing is decrypted to learn them.
    if crate::concurrency::foreground_is_active() {
        return Some("foreground-active");
    }
    if crate::concurrency::live_manager_in_process() {
        return Some("warm-process");
    }
    if let Some(known) =
        welcome_request_known_refused_at(files_dir, state_bytes, group_id, target, reached)
    {
        return Some(known);
    }
    let short: String = group_id.chars().take(8).collect();
    let (manager, key) = match load_manager_with_key_b64(state_bytes, key_b64, user_id, device_id) {
        Ok(pair) => pair,
        Err(e) => {
            // SAID ONCE, BY THE PREPARE (`state-unreadable`, at error): here only noted.
            log::debug!("[BG_WELCOME] group={short}: mls.bin unreadable before the lock ({e}) - the prepare says it");
            return None;
        }
    };
    match manager.user_holds_leaf(group_id, target) {
        Ok(false) => {
            record_refusal(
                files_dir,
                group_id,
                state_bytes,
                RefusalMemo::Newcomer { target },
            );
            Some("newcomer")
        }
        Ok(true) => {
            keep_pre_lock_load(state_bytes, user_id, device_id, manager, key);
            None
        }
        Err(e) => {
            log::debug!("[BG_WELCOME] group={short}: tree unreadable before the lock ({e}) - the prepare decides");
            None
        }
    }
}

/// A refusal of [`prepare_welcome_background_with_key`], as the token the native callers branch on.
///
/// THE NATIVE CALLER OWNS THE LINE THAT SAYS IT, at the level the token deserves
/// (`BackgroundWelcomeAnswer.prepareRefusalLevel`: the ordinary refusals - `newcomer`,
/// `foreground-active`, `warm-process`, `commit-pending` - at debug, any other at warn). This
/// crate's log reaches no logger in a killed Android app, where the push runs, so a level decided
/// here would decide nothing; and saying it from both sides printed every refusal twice. Debug here.
fn welcome_refused(reason: &str) -> serde_json::Value {
    log::debug!("[BG_WELCOME] prepare refused reason={reason}");
    refused(reason)
}

/// One `welcome_request` this device answers: the group, the device the request was made for
/// (`userId:deviceId`, the requester the push named), and the KeyPackage fetched FOR that device.
pub struct WelcomeRequest<'a> {
    pub group_id: &'a str,
    /// The device the Welcome is for - the identity the KeyPackage's credential must name.
    pub requester: &'a str,
    pub key_package_b64: &'a str,
    /// The group's commits from this phone's base epoch on, ordered by ascending base epoch, as the
    /// delivery service lists them (empty: the phone is current). Applied IN MEMORY before the Add
    /// by [`catch_up_bounded`], which first checks them against `queued_epochs`.
    pub commits: &'a [Vec<u8>],
    /// The DISTINCT epochs of the application frames still queued, undelivered, for this device in
    /// this group, as the delivery service read them from the queue (`queuedFrames.epochs`):
    /// `Some(&[])` is "nothing queued", `None` is "not known" (an older server, a queue that could not
    /// be read). The bound of the catch-up is derived from it - see [`catch_up_bounded`].
    pub queued_epochs: Option<&'a [u64]>,
}

/// How many past epochs of message secrets a state keeps: openmls `max_past_epochs(2)`
/// (`mls-core/src/group.rs`, `welcome.rs`). A member at epoch `F` opens the frames sealed at `F`,
/// `F-1` and `F-2`, and nothing older. A test pins this number against openmls itself, so it cannot
/// drift silently; the SERVER's twin is `MLS_MAX_PAST_EPOCHS`.
pub const PAST_EPOCHS: u64 = 2;

/// Whether writing a state that ends at epoch `final_epoch` strands a frame still queued for the app:
/// some queued epoch `e` the CURRENT state (at `state_epoch`) still reads - `e + PAST_EPOCHS >=
/// state_epoch` - that the final state no longer would - `e + PAST_EPOCHS < final_epoch`. A frame
/// older than the current window is already lost and blocks nothing.
fn strands_a_queued_frame(state_epoch: u64, final_epoch: u64, queued_epochs: &[u64]) -> bool {
    queued_epochs
        .iter()
        .any(|&e| e + PAST_EPOCHS >= state_epoch && e + PAST_EPOCHS < final_epoch)
}

/// What stopped [`catch_up_bounded`], as the token the prepare answers.
#[derive(Debug, PartialEq, Eq)]
enum CatchUpRefusal {
    /// The write would strand a frame still queued for the app (`catch-up-too-far`): the foreground,
    /// which drains the queue in order, owns that gap.
    TooFar,
    /// The queue was not read: the bound is unknown, with commits or without (the Add's own merge is an
    /// advance), and nothing is prepared on a base nobody checked (`catch-up-unchecked`).
    Unchecked,
    /// No commit to apply, and the Add's own merge would strand a frame still queued for the app
    /// (`queued-frame-would-strand`). Distinct from [`CatchUpRefusal::TooFar`], which is a catch-up.
    WouldStrand,
    /// A commit did not apply (a hole, a commit of this device's own): `catch-up-failed`.
    Failed,
    /// A commit of the list removed THIS device: it left the group, there is nothing to add to
    /// (`evicted-in-catch-up`).
    Evicted,
}

impl CatchUpRefusal {
    fn token(&self) -> &'static str {
        match self {
            CatchUpRefusal::TooFar => "catch-up-too-far",
            CatchUpRefusal::Unchecked => "catch-up-unchecked",
            CatchUpRefusal::WouldStrand => "queued-frame-would-strand",
            CatchUpRefusal::Failed => "catch-up-failed",
            CatchUpRefusal::Evicted => "evicted-in-catch-up",
        }
    }
}

/// Brings `manager`'s `group_id` up to the group's current epoch by applying `commits` in memory, when
/// - and only when - writing the result strands no frame still queued for the app.
///
/// **THE BOUND IS DERIVED FROM A FACT, NEVER FROM A CONSTANT.** The state written with the stage is
/// at `E + k` (the phone's epoch plus the commits applied), and the Add merges on `accepted`, one
/// epoch on: `F = E + k + 1`. It keeps the secrets of its last [`PAST_EPOCHS`] epochs, so a frame
/// sealed at `e` is unreadable from then on when `e + PAST_EPOCHS < F`. The server names the epochs
/// of the frames it still holds for this device (`queued_epochs`); the catch-up runs only when none
/// of them the current state still reads would be stranded ([`strands_a_queued_frame`]). With nothing
/// queued the whole list applies, however long. The same check runs with `k = 0`: the Add's own merge
/// is an advance too.
///
/// A commit that does not apply is [`CatchUpRefusal::Failed`]; one that removes this device is
/// [`CatchUpRefusal::Evicted`]. Nothing is written on a refusal: the caller drops the manager.
///
/// It does NOT use [`apply_catch_up_commits`]: its caller has refused a group holding a staged commit
/// (`prepare_welcome_background_with_key`), so no logged commit can be ours, and settling one would
/// move the epoch by a commit the `F = E + k + 1` bound above did not count.
fn catch_up_bounded(
    manager: &mut MlsManager,
    group_id: &str,
    commits: &[Vec<u8>],
    queued_epochs: Option<&[u64]>,
) -> Result<usize, CatchUpRefusal> {
    let short: String = group_id.chars().take(8).collect();
    let state_epoch = manager.get_epoch(group_id).map_err(|e| {
        log::warn!("[BG_WELCOME] group={short} epoch unreadable before the catch-up: {e}");
        CatchUpRefusal::Failed
    })?;
    let final_epoch = state_epoch + commits.len() as u64 + 1;
    log::debug!(
        // log-safe: epoch numbers and counts of one group, never content.
        "[BG_WELCOME] group={short} at epoch {state_epoch}, {} commit(s) to apply, the Add leaves it at {final_epoch}, queued epochs {queued_epochs:?}",
        commits.len()
    );
    match queued_epochs {
        Some(queued) if strands_a_queued_frame(state_epoch, final_epoch, queued) => {
            log::debug!(
                // log-safe: an epoch number of one group, never content.
                "[BG_WELCOME] group={short} a frame still queued for the app would be unreadable at epoch {final_epoch} - left to the foreground"
            );
            return Err(if commits.is_empty() {
                CatchUpRefusal::WouldStrand
            } else {
                CatchUpRefusal::TooFar
            });
        }
        None => {
            log::debug!(
                "[BG_WELCOME] group={short} the queue was not read - no catch-up is applied on an unchecked bound"
            );
            return Err(CatchUpRefusal::Unchecked);
        }
        _ => {}
    }
    for (i, commit) in commits.iter().enumerate() {
        if let Err(e) = manager.process_incoming_message(group_id, commit) {
            log::warn!(
                // log-safe: a position in a list and its length, then the typed openmls error.
                "[BG_WELCOME] group={short} catch-up commit {} of {} did not apply: {e}",
                i + 1,
                commits.len()
            );
            return Err(CatchUpRefusal::Failed);
        }
        // A Remove naming this device ends its membership: nothing after it can apply, and an Add to
        // a group it left would be refused as a failure of the Add, which it is not.
        if matches!(manager.is_group_active(group_id), Ok(false)) {
            log::info!(
                // log-safe: a position in a list and its length, never content.
                "[BG_WELCOME] group={short} this device was removed by catch-up commit {} of {} - nothing to add to",
                i + 1,
                commits.len()
            );
            return Err(CatchUpRefusal::Evicted);
        }
    }
    if !commits.is_empty() {
        log::info!(
            "[BG_WELCOME] group={short} caught up by {} commit(s) before the Add",
            commits.len()
        );
    }
    Ok(commits.len())
}

/// Builds the Welcome and the commit that add the request's KeyPackage to its group, and writes
/// `mls.bin` with that Add STAGED - a pending commit and, beside it, its submission record - BEFORE
/// anything goes to the server.
///
/// Answers `{"ok": true, "welcome", "ratchetTree", "commit", "groupInfo", "baseEpoch"}` (base64;
/// `groupInfo` is the external-join base of the epoch the commit creates, published by the route
/// in the advance's own transaction - COMM-22), or
/// `{"ok": false, "reason"}` with one of: `foreground-active`, `warm-process`, `stale-epoch-known` (only while the commits this phone knows do not reach the epoch the memo recorded), `catch-up-too-far`, `queued-frame-would-strand`, `catch-up-unchecked`, `catch-up-failed`, `evicted-in-catch-up`,
/// `commit-pending`, `key-package-unreadable`, `state-unreadable`, `group-not-held` (also: the tree
/// cannot be read, so nothing is decided), `newcomer` (the requester's user holds no leaf: a new
/// person, whom only a member's gesture admits), `already-member`, `add-failed`, `stage-failed`, or
/// the [`mls_core::SkippedKeyPackageReason`] wire name the package is refused for
/// (`identity-mismatch`, `signature-key-changed`, `expired`, ...).
///
/// **THE GATE IS ON THE USER, NEVER THE DEVICE** (owner, 2026-10-31, and "aussi en arriere-plan"):
/// a device of a user who holds a leaf in THIS phone's tree of the group is added from the push as
/// the foreground's `automaticAdmission` adds it - the same verdict, read from the tree this engine
/// loaded, failing closed (`group-not-held`) when that tree cannot be read. Only a commit some member
/// signed wrote those leaves; nothing the requester or the delivery service sends feeds the verdict.
///
/// **THE PACKAGE IS BOUND TO THE REQUESTER** as the foreground's Add binds it: the delivery service
/// chose the bytes, so a package whose credential names another device, or the requester under a
/// key this device never pinned for it, is refused before anything is staged
/// ([`mls_core::MlsManager::key_package_verdict`], the check the Add itself then re-runs).
///
/// **THE STAGE IS IN `mls.bin`, SO WHOEVER LOADS THE FILE NEXT CAN SETTLE IT.** The Add is staged
/// with its record in one call (`mls_core::MlsManager::add_members_recorded`, the foreground's
/// recorded stage) and written by compare-and-swap over the very bytes it was built from. The
/// background then merges it on `accepted` or clears it on a refusal
/// ([`settle_background_welcome`]); when it cannot - no answer, a busy lock, a foreground that
/// started meanwhile - nothing is done, and the foreground, at its next load, settles it against the
/// server as it settles its own commits (`settleUnresolvedCommits`): a resubmission of the same
/// bytes answered `duplicate` merges it, a refusal clears it. Nothing waits on that round trip, and
/// a foreground that loads inside it loads the stage.
///
/// **ONE STAGED COMMIT PER GROUP**: a group whose state already holds one is refused
/// (`commit-pending`) - a second stage would replace the first, whose outcome nobody knows yet.
///
/// **IT CATCHES UP FIRST, BUT ONLY WHERE NO QUEUED FRAME IS STRANDED** ([`catch_up_bounded`]): the
/// commits the caller fetched since this phone's base are applied in memory, and the Add is built on
/// the group's CURRENT epoch - so it is not refused `epoch_mismatch`. The caught-up state is written
/// with the stage, by the same compare-and-swap. When the write (and the Add's merge) would leave a
/// frame still queued for the app past the key schedule's window, the prepare refuses
/// (`catch-up-too-far`) and the foreground's commit replay, which drains the queue in order, owns
/// that gap. A stale base the caller could not close is still refused by the gate, cleared, and
/// recorded WITH the server's epoch: the memo holds only while the commits the phone knows do not
/// reach that epoch.
pub fn prepare_welcome_background_with_key(
    files_dir: &Path,
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    request: &WelcomeRequest,
) -> serde_json::Value {
    let WelcomeRequest {
        group_id,
        requester,
        key_package_b64,
        commits,
        queued_epochs,
    } = *request;
    let short: String = group_id.chars().take(8).collect();
    log::info!("[BG_WELCOME] prepare group={short} for {requester}");
    // The foreground answers welcome_requests itself, and owns the state while it runs.
    if crate::concurrency::foreground_is_active() {
        return welcome_refused("foreground-active");
    }
    // A WARM PROCESS WOULD ERASE THE STAGE: its live manager, loaded before the stage was written,
    // persists over `mls.bin` at its next resume (`LiveAhead`, `EpochRegression`) or checkpoint
    // while the server holds this device's commit. Nothing is staged or sent; the app's own load
    // answers the request, and the newcomer re-asks every 60 s.
    if crate::concurrency::live_manager_in_process() {
        return welcome_refused("warm-process");
    }
    let Ok(kp_bytes) = STANDARD.decode(key_package_b64.trim()) else {
        return welcome_refused("key-package-unreadable");
    };
    // THE PRE-LOCK READ'S MANAGER when these are its bytes ([`take_pre_lock_load`]): decrypted once.
    let kept = take_pre_lock_load(state_bytes, user_id, device_id);
    let (mut manager, key) = match kept {
        Some(pair) => pair,
        None => match load_manager_with_key_b64(state_bytes, key_b64, user_id, device_id) {
            Ok(pair) => pair,
            Err(e) => {
                log::error!("[BG_WELCOME] mls.bin unreadable with the device key: {e}");
                return welcome_refused("state-unreadable");
            }
        },
    };
    let state_epoch = match manager.get_epoch(group_id) {
        Ok(e) => e,
        Err(e) => {
            log::warn!("[BG_WELCOME] group={short} not held: {e}");
            return welcome_refused("group-not-held");
        }
    };
    // A MEMO OF A STALE BASE HOLDS ONLY WHILE THE COMMITS THIS PHONE KNOWS DO NOT REACH THE EPOCH THE
    // SERVER WAS AT: the same bytes plus newer commits are a newer base.
    if welcome_request_known_stale_at(
        files_dir,
        state_bytes,
        group_id,
        Some(state_epoch + commits.len() as u64),
    ) {
        return welcome_refused("stale-epoch-known");
    }
    if matches!(manager.has_pending_commit(group_id), Ok(true)) {
        // Ordinary while a stage awaits its settlement: said quietly (`welcome_refused`).
        log::debug!(
            "[BG_WELCOME] group={short} holds a staged commit not yet settled - no second one is staged over it"
        );
        return welcome_refused("commit-pending");
    }
    // CAUGHT UP BEFORE ANY VERDICT: the tree the leaf check below reads, and the epoch the Add is
    // built on, are the group's current ones. A staged commit was refused above, so nothing here
    // is applied over one.
    if let Err(refusal) = catch_up_bounded(&mut manager, group_id, commits, queued_epochs) {
        return welcome_refused(refusal.token());
    }
    // The events already waiting in the state - and those of the commits just applied - are not this
    // Add's; only those after them are.
    let events_before = manager.pending_device_events().len();
    let base_epoch = match manager.get_epoch(group_id) {
        Ok(e) => e,
        Err(e) => {
            log::warn!("[BG_WELCOME] group={short} not held after the catch-up: {e}");
            return welcome_refused("group-not-held");
        }
    };
    // THE USER-LEVEL VERDICT, the foreground's `automaticAdmission` (`actions.ts`): a device of a
    // user holding a leaf in this tree is added, whatever the device; a new person is not added from
    // a push. Everything that brought this request here - the roster row, the relayed request, the
    // KeyPackage - is the delivery service's word; this device's tree is not. A requester whose user
    // holds no leaf is a new person, admitted only by a member's own gesture, which the foreground
    // raises at its next sweep.
    match manager.user_holds_leaf(group_id, requester) {
        Ok(true) => {}
        Ok(false) => {
            log::debug!(
                "[BG_WELCOME] device {requester} belongs to a user with no leaf in group={short} - a new person is not added from a push, a member's approval is owed"
            );
            return welcome_refused("newcomer");
        }
        Err(e) => {
            log::warn!("[BG_WELCOME] tree of group={short} unreadable ({e}) - nothing added");
            return welcome_refused("group-not-held");
        }
    }
    // Bound to the requester BEFORE staging, typed: the refusal travels as its wire name. mls-core
    // has already logged a substitution (`identity-mismatch`, `signature-key-changed`) at ERROR.
    match manager.key_package_verdict(&kp_bytes, requester) {
        Ok(trust) => {
            log::debug!(
                "[BG_WELCOME] key package bound to {requester} ({}) group={short}",
                trust.as_str()
            );
        }
        Err(reason) => {
            log::error!(
                "[BG_WELCOME] key package fetched for {requester} refused ({}) group={short} - nothing staged",
                reason.as_str()
            );
            return welcome_refused(reason.as_str());
        }
    }
    log::debug!(
        "[BG_WELCOME] add_member group={short} kp_len={} base_epoch={base_epoch}",
        kp_bytes.len()
    );
    let intent = background_welcome_intent(group_id, &format!("{user_id}:{device_id}"), requester);
    let record = match manager.add_members_recorded(
        group_id,
        &[kp_bytes.as_slice()],
        &[requester],
        intent,
    ) {
        Ok((record, _)) if !record.welcome.is_empty() => record,
        Ok((_, skipped)) => {
            log::error!(
                "[BG_WELCOME] add produced no welcome group={short} skipped={}",
                skipped.len()
            );
            return welcome_refused("add-failed");
        }
        Err(mls_core::MlsError::AlreadyMember(who)) => {
            log::warn!("[BG_WELCOME] {who} already sits in the tree of group={short}");
            return welcome_refused("already-member");
        }
        Err(e) => {
            log::error!("[BG_WELCOME] add_member failed group={short}: {e}");
            return welcome_refused("add-failed");
        }
    };
    // The STAGED state is sealed first; the tree the newcomer joins is then read from a merge made
    // in memory only, which is never written.
    let staged = match manager.save_encrypted_with_key(&key) {
        Ok(sealed) => sealed,
        Err(e) => {
            log::error!("[BG_WELCOME] staged state not sealed group={short}: {e}");
            return welcome_refused("stage-failed");
        }
    };
    let ratchet_tree = match manager
        .merge_pending_commit_for(group_id)
        .and_then(|()| manager.export_ratchet_tree_for(group_id))
    {
        Ok(tree) => tree,
        Err(e) => {
            log::error!("[BG_WELCOME] post-add tree not exported group={short}: {e}");
            return welcome_refused("stage-failed");
        }
    };
    // Only over the very bytes the Add was built from, and only in a cold process: a foreground
    // write that landed since (a checkpoint, a key change's re-seal), or a foreground manager loaded
    // since, refuses the stage HERE, before the commit goes out. The ledger entry is written under
    // the same hold of the lock as the stage.
    if let Err(reason) = write_stage(files_dir, state_bytes, &staged, || {
        note_stage_left_held(files_dir, group_id, base_epoch, &record.commit)
    }) {
        log::error!("[BG_WELCOME] Add not staged in mls.bin group={short} ({reason})");
        return welcome_refused(reason);
    }
    log::info!(
        "[BG_WELCOME] staged in mls.bin group={short} base_epoch={base_epoch} ({} bytes) - settled on the server's answer, by this engine or the foreground",
        staged.len()
    );
    // The device this Add admitted may be a new device of THIS account - the phone serving its own
    // account's new laptop. Its events ride in the STAGED state, so they reach `mls.bin` (and the
    // app's notices) only with an accepted install, and vanish with a discard. The keys go to the
    // caller for the local notification (`ownDeviceAdded`, as on the decrypt paths), which it raises
    // only once the server ACCEPTED the commit.
    let pending = manager.pending_device_events();
    let added = &pending[events_before.min(pending.len())..];
    let own_alerts = super::device_notice::owner_alert_keys_of(added, user_id, device_id);
    let mut answer = serde_json::json!({
        "ok": true,
        "welcome": STANDARD.encode(&record.welcome),
        "ratchetTree": STANDARD.encode(&ratchet_tree),
        "commit": STANDARD.encode(&record.commit),
        "groupInfo": STANDARD.encode(&record.group_info),
        "baseEpoch": base_epoch,
    });
    if !own_alerts.is_empty() {
        answer["ownDeviceAdded"] = serde_json::json!(own_alerts);
    }
    answer
}

/// Writes the staged state over `loaded` in a COLD process, then `note` under the same hold of the
/// `mls.bin` write lock ([`crate::concurrency::background_write_mls_bin_if_unchanged_and_cold_then`]).
/// A refusal is the token the prepare answers: `warm-process` when a foreground manager was loaded
/// in this process - before the prepare's early check or after it - and `stage-failed` otherwise.
/// Either way `note` did not run and `mls.bin` is untouched.
fn write_stage(
    files_dir: &Path,
    loaded: &[u8],
    staged: &[u8],
    note: impl FnOnce(),
) -> Result<(), &'static str> {
    crate::concurrency::background_write_mls_bin_if_unchanged_and_cold_then(
        &files_dir.join("mls.bin"),
        &crate::concurrency::mls_bin_digest(loaded),
        staged,
        note,
    )
    .map_err(|e| {
        log::error!("[BG_STATE] mls.bin NOT written: {e}");
        // CLASSIFIED WHERE THE WRITE WAS REFUSED, never re-read here: the warm mark is cleared by a
        // sign-out (`end_native_session`), so reading it after the refusal could answer for a
        // process that is no longer the one the write was refused in.
        match e {
            crate::concurrency::BackgroundWriteRefused::WarmProcess => "warm-process",
            // The app owns the state until it persists what the file lacks: the Welcome stays for it.
            // Unreachable in practice on this cold writer: the ahead flag is only ever raised over a
            // loaded manager, and a loaded manager makes `live_manager_in_process` true, which the
            // writer refuses as `WarmProcess` BEFORE it reads the flag. The arm stays so the match is
            // exhaustive and the answer is right if that order ever changes (the app owns the state).
            crate::concurrency::BackgroundWriteRefused::LiveAhead => "foreground-active",
            crate::concurrency::BackgroundWriteRefused::Other(_) => "stage-failed",
        }
    })
}

/// What a discarded Welcome's refusal leaves in the stale ledger, so the same `mls.bin` bytes do not
/// answer a request the server will refuse again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefusalMemo<'a> {
    /// A refusal that says nothing about the next request: a racing commit, a removed requester, an
    /// answer that was no typed refusal.
    Nothing,
    /// `epoch_mismatch`: recorded for the whole group, and only when `server_epoch > base_epoch`.
    Stale { base_epoch: u64, server_epoch: u64 },
    /// `welcome_target_unknown` / `welcome_target_not_member`: recorded for this target alone
    /// (`userId:deviceId`).
    TargetRefused { target: &'a str },
    /// The target's user holds no leaf in the tree these bytes hold: a new person, admitted only by a
    /// member's gesture ([`welcome_request_refused_before_the_lock`]). Recorded for this target alone.
    Newcomer { target: &'a str },
}

/// The server's definitive answer to a background Welcome's commit. An answer nobody read is not
/// one: the stage is then left in `mls.bin` for the foreground to settle, and nothing is called.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WelcomeAnswer<'a> {
    Accepted,
    Refused(RefusalMemo<'a>),
}

/// The staged base epoch the JNI entry was handed, as the `u64` an epoch is. A negative one is the
/// Kotlin side's absent value reaching a call that needs a stage: it is refused as an argument
/// error, never read as epoch 0.
pub fn staged_base_from_jni(base_epoch: i64) -> Result<u64, String> {
    u64::try_from(base_epoch).map_err(|_| {
        log::error!("[BG_WELCOME] settle handed a negative base epoch ({base_epoch}) - refused");
        format!("base epoch {base_epoch}")
    })
}

/// The answer the JNI entry hands [`settle_background_welcome`], from its flat arguments: `accepted`
/// merges; otherwise a refused `target` is recorded for that target alone (it wins over a stale
/// pair), and `stale_base` / `server_epoch` both `>= 0` record a stale base for the group.
pub fn welcome_answer_from_jni(
    accepted: bool,
    stale_base: i64,
    server_epoch: i64,
    target: Option<&str>,
) -> WelcomeAnswer<'_> {
    if accepted {
        return WelcomeAnswer::Accepted;
    }
    WelcomeAnswer::Refused(
        match (
            target,
            u64::try_from(stale_base),
            u64::try_from(server_epoch),
        ) {
            (Some(target), _, _) => RefusalMemo::TargetRefused { target },
            (None, Ok(base_epoch), Ok(server_epoch)) => RefusalMemo::Stale {
                base_epoch,
                server_epoch,
            },
            _ => RefusalMemo::Nothing,
        },
    )
}

/// The background Welcome being settled: its group, the commit as it was submitted (base64), and
/// the epoch it was built on.
pub struct StagedWelcome<'a> {
    pub group_id: &'a str,
    pub commit_b64: &'a str,
    pub base_epoch: u64,
}

/// Settles the Add [`prepare_welcome_background_with_key`] staged in `mls.bin`, on the server's
/// definitive answer: MERGED on `accepted`, CLEARED on a refusal - and written by compare-and-swap
/// over `state_bytes`, the `mls.bin` this call loaded.
///
/// Answers `{"ok": true, "settled": "merged" | "cleared"}`, or `{"ok": false, "reason"}`:
/// - `left-to-foreground`: the write was refused (the foreground started, or wrote, since, or a
///   foreground manager was loaded in this process - the stage is then in the state it loaded), or
///   the merge or clear failed. The stage is still in whatever `mls.bin` now holds, and the foreground
///   settles it against the server at its next load;
/// - `already-settled`: the stage is gone and the group is where the answer puts it - the
///   foreground settled it first;
/// - `accepted-not-held`: the server accepted, and `mls.bin` holds neither the stage nor the epoch
///   it creates. A foreground write that never loaded the stage replaced it
///   (docs/wiki/backlog.md, the blind foreground checkpoint); the foreground's replay meets this
///   device's own commit and recovers through the usual ladder. Said at ERROR;
/// - `commit-unreadable`, `state-unreadable`.
///
/// A refusal is then recorded in the stale ledger against the bytes WRITTEN, which are the bytes
/// the next request is answered from ([`welcome_request_known_refused`]).
pub fn settle_background_welcome(
    files_dir: &Path,
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    staged: &StagedWelcome,
    answer: WelcomeAnswer<'_>,
) -> serde_json::Value {
    let StagedWelcome {
        group_id,
        commit_b64,
        base_epoch,
    } = *staged;
    let short: String = group_id.chars().take(8).collect();
    let verb = match answer {
        WelcomeAnswer::Accepted => "merged",
        WelcomeAnswer::Refused(_) => "cleared",
    };
    log::info!("[BG_WELCOME] settle group={short} base_epoch={base_epoch}: {verb}");
    let Ok(commit) = STANDARD.decode(commit_b64.trim()) else {
        log::error!(
            "[BG_WELCOME] settle group={short}: the commit is not base64 - left to the foreground"
        );
        return refused("commit-unreadable");
    };
    let (mut manager, key) = match load_manager_with_key_b64(
        state_bytes,
        key_b64,
        user_id,
        device_id,
    ) {
        Ok(pair) => pair,
        Err(e) => {
            log::error!(
                    "[BG_WELCOME] settle group={short}: mls.bin unreadable with the device key ({e}) - left to the foreground"
                );
            return refused("state-unreadable");
        }
    };
    let held = matches!(
        manager.pending_submission(group_id),
        mls_core::pending_submission::PendingSubmissionRead::Recorded(ref r) if r.commit == commit
    );
    if !held {
        let epoch = manager.get_epoch(group_id).ok();
        return match (answer, epoch) {
            (WelcomeAnswer::Accepted, Some(e)) if e > base_epoch => {
                log::info!(
                    "[BG_WELCOME] settle group={short}: already merged (epoch {e}) - the foreground settled it first"
                );
                forget_stage(files_dir, group_id, &commit);
                refused("already-settled")
            }
            (WelcomeAnswer::Accepted, _) => {
                log::error!(
                    "[BG_WELCOME] ACCEPTED AND NOT HELD group={short}: mls.bin holds neither the staged Add of base {base_epoch} nor the epoch it creates (epoch {epoch:?}) - a write that never loaded the stage replaced it"
                );
                forget_stage(files_dir, group_id, &commit);
                refused("accepted-not-held")
            }
            (WelcomeAnswer::Refused(_), _) => {
                log::info!(
                    "[BG_WELCOME] settle group={short}: the refused Add is no longer staged - the foreground settled it first"
                );
                forget_stage(files_dir, group_id, &commit);
                refused("already-settled")
            }
        };
    }
    let acted = match answer {
        WelcomeAnswer::Accepted => manager.merge_pending_commit_for(group_id),
        WelcomeAnswer::Refused(_) => manager.clear_pending_commit_for(group_id),
    };
    let sealed = match acted.and_then(|()| manager.save_encrypted_with_key(&key)) {
        Ok(sealed) => sealed,
        Err(e) => {
            log::error!(
                "[BG_WELCOME] settle group={short}: not {verb} ({e}) - the stage stays in mls.bin for the foreground"
            );
            return refused("left-to-foreground");
        }
    };
    // COLD ONLY, as the stage was written: a foreground manager loaded since holds the stage and
    // settles it itself; a settle written under it would be persisted over.
    if let Err(e) = crate::concurrency::background_write_mls_bin_if_unchanged_and_cold(
        &files_dir.join("mls.bin"),
        &crate::concurrency::mls_bin_digest(state_bytes),
        &sealed,
    ) {
        log::warn!(
            "[BG_WELCOME] settle group={short}: {verb} state not written ({e}) - the stage stays in mls.bin, settled by the foreground against the server"
        );
        return refused("left-to-foreground");
    }
    log::info!("[BG_WELCOME] settle group={short}: {verb} and written");
    forget_stage(files_dir, group_id, &commit);
    if let WelcomeAnswer::Refused(memo) = answer {
        record_refusal(files_dir, group_id, &sealed, memo);
    }
    serde_json::json!({ "ok": true, "settled": verb })
}

/// Records what `memo` says against `written`, the `mls.bin` bytes a refusal's clear produced, so
/// those bytes do not answer a request the server would refuse again
/// ([`welcome_request_known_refused`]).
fn record_refusal(files_dir: &Path, group_id: &str, written: &[u8], memo: RefusalMemo<'_>) {
    let short: String = group_id.chars().take(8).collect();
    let digest = hex(&crate::concurrency::mls_bin_digest(written));
    let (key, entry, said) = match memo {
        RefusalMemo::Nothing => return,
        RefusalMemo::Stale {
            base_epoch,
            server_epoch,
        } => {
            // ONLY A BASE BEHIND THE SERVER IS STALE. A base at or ahead of the server's counter (a
            // phone ahead of a lagging counter) is a refusal the same bytes may not meet again, so it
            // is not remembered: the memo must never hold back an answer that could later be valid.
            if server_epoch <= base_epoch {
                log::warn!(
                    "[BG_WELCOME] group={short} refused at base {base_epoch} with the server at {server_epoch} - not behind, not recorded"
                );
                return;
            }
            (
                group_id.to_string(),
                serde_json::json!({ "digest": digest, "baseEpoch": base_epoch, "serverEpoch": server_epoch }),
                format!("stale: base {base_epoch}, server {server_epoch}"),
            )
        }
        RefusalMemo::TargetRefused { target } => (
            refused_target_key(group_id, target),
            serde_json::json!({ "digest": digest, "targetRefused": true }),
            "its target refused".to_string(),
        ),
        RefusalMemo::Newcomer { target } => (
            refused_target_key(group_id, target),
            serde_json::json!({ "digest": digest, "newcomer": true }),
            "a new person, whom only a member's gesture admits".to_string(),
        ),
    };
    let recorded = with_stale_ledger(files_dir, |map| {
        if !map.contains_key(&key) && map.len() >= STALE_WELCOME_LEDGER_CAPACITY {
            log::warn!(
                "[BG_WELCOME] stale ledger full ({STALE_WELCOME_LEDGER_CAPACITY}) - emptied before recording group={short}"
            );
            map.clear();
        }
        map.insert(key, entry);
        ((), true)
    });
    match recorded {
        Ok(()) => log::info!(
            "[BG_WELCOME] group={short} recorded {said} - not answered again from these bytes"
        ),
        Err(e) => log::warn!("[BG_WELCOME] stale ledger not written for group={short}: {e}"),
    }
}

/// Writes a background engine's new state ONLY over the very `mls.bin` it loaded
/// ([`crate::concurrency::background_write_mls_bin_if_unchanged`]) - the one write every background
/// engine makes.
///
/// **THE FOREGROUND GUARD ALONE LET AN OLD KEY BACK IN.** An engine loads the bytes and the key, then
/// works; the foreground can meanwhile re-seal `mls.bin` under another key (the move to the
/// hardware-held key, a PIN change) and go to the background, which drops the guard at once. A plain
/// write then put back the state under the key that no longer opens it. Any foreground write changes
/// the bytes, so the compare refuses it - under the same lock every `mls.bin` writer takes. The
/// refusal is an error: a send batch is discarded and re-encrypted at the next drain, a Welcome stays
/// for the foreground.
fn write_over_loaded_state(
    files_dir: &Path,
    loaded: &[u8],
    data: &[u8],
) -> Result<(), crate::concurrency::BackgroundWriteRefused> {
    crate::concurrency::background_write_mls_bin_if_unchanged(
        &files_dir.join("mls.bin"),
        &crate::concurrency::mls_bin_digest(loaded),
        data,
    )
    .inspect_err(|e| {
        // A refused write is NOT_YET (the foreground has the state; its own load joins/sends): warn.
        log::warn!("[BG_STATE] mls.bin NOT written: {e}");
    })
}

/// Why a background Welcome did not install, CLASSIFIED WHERE IT IS THROWN, from the TYPED
/// `MlsError` and never from the call site that happened to fail (review of #4217: every load error
/// mapped to "never" at one site and every `process_welcome` error at another, while the send path
/// reads the same variants as NOT_YET - a stale `mls.bin` with no matching key package was a false
/// "never"). The join used to answer a bare `false`, so the phone's log read `join failed` with no
/// cause, and the Rust line that told them apart is lost in a killed app (no logger yet).
/// A group the state ALREADY holds is not an error at all: `process_welcome` answers it with `Ok`.
#[derive(Debug)]
pub enum BackgroundJoinError {
    /// The device key does not decode: nothing this call holds can open the state.
    KeyUnreadable(String),
    /// The saved state did not load; read by [`SendProspect::of_state_load`], as the send path does.
    StateLoad(mls_core::MlsError),
    /// The state could not be re-sealed; read by [`SendProspect::of_state_load`].
    Seal(mls_core::MlsError),
    /// The Welcome or the ratchet tree is not valid base64: malformed, so it never installs.
    WelcomeEncoding(String),
    /// MLS refused the Welcome; read by [`SendProspect::of_welcome`].
    Welcome(mls_core::MlsError),
    /// The install was refused (the foreground is active, `mls.bin` moved, a warm process, an I/O or
    /// lock failure). The Welcome stays for the app's own load.
    WriteRefused(crate::concurrency::BackgroundWriteRefused),
    /// A JNI marshalling fault: nothing about the Welcome was judged.
    Jni(String),
}

impl BackgroundJoinError {
    /// EVERY cause token this answer can carry - the closed set the Kotlin reader matches against
    /// (`libs/contracts/background-join-answer.cases.json`, read by both sides' tests). Tests only:
    /// the Android build has no reader of it, and warned it dead.
    #[cfg(test)]
    pub const CAUSES: [&'static str; 5] = [
        "state-unreadable",
        "welcome-malformed",
        "welcome-refused",
        "write-refused",
        "jni",
    ];

    /// The stable cause token the platform logs read, never prose.
    pub fn cause(&self) -> &'static str {
        match self {
            Self::KeyUnreadable(_) | Self::StateLoad(_) | Self::Seal(_) => "state-unreadable",
            Self::WelcomeEncoding(_) => "welcome-malformed",
            Self::Welcome(_) => "welcome-refused",
            Self::WriteRefused(_) => "write-refused",
            Self::Jni(_) => "jni",
        }
    }

    /// Whether a later attempt can succeed, from the typed error.
    pub fn prospect(&self) -> SendProspect {
        match self {
            Self::KeyUnreadable(_) | Self::WelcomeEncoding(_) => SendProspect::Never,
            Self::StateLoad(e) | Self::Seal(e) => SendProspect::of_state_load(e),
            Self::Welcome(e) => SendProspect::of_welcome(e),
            Self::WriteRefused(_) | Self::Jni(_) => SendProspect::NotYet,
        }
    }

    /// The level a platform logs this failure at, CHOSEN FROM THE PROSPECT: a failure a later attempt
    /// can cure (NOT_YET) is expected and said at warn, one no retry from this device can cure
    /// (NEVER) is the visible end of something upstream and accuses at error.
    pub fn log_level(&self) -> log::Level {
        match self.prospect() {
            SendProspect::NotYet => log::Level::Warn,
            SendProspect::Never => log::Level::Error,
        }
    }

    /// Logs the failure at {@link Self::log_level}, for every platform entry point that has no typed
    /// answer channel of its own to carry the cause.
    pub fn log(&self, site: &str) {
        log::log!(self.log_level(), "[BG_JOIN] {site} failed: {self}");
    }

    /// What crosses the JNI as the join's answer: `failed:<cause>:<prospect>` (the success is the
    /// literal `joined`, [`JOINED_TOKEN`]).
    pub fn token(&self) -> String {
        format!("failed:{}:{}", self.cause(), self.prospect().token())
    }
}

impl std::fmt::Display for BackgroundJoinError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::KeyUnreadable(why) | Self::WelcomeEncoding(why) | Self::Jni(why) => {
                write!(f, "{}: {why}", self.cause())
            }
            Self::StateLoad(e) | Self::Seal(e) | Self::Welcome(e) => {
                write!(f, "{}: {e}", self.cause())
            }
            Self::WriteRefused(e) => write!(f, "{}: {e}", self.cause()),
        }
    }
}

/// The JNI answer of a background Welcome that installed.
pub const JOINED_TOKEN: &str = "joined";

/// Applies an MLS Welcome received in the background (receiver side).
/// Key-based variant: uses the pre-derived device key (base64) instead of the PIN.
pub fn process_welcome_background_with_key(
    files_dir: &Path,
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    welcome_b64: &str,
    ratchet_tree_b64: &str,
) -> Result<(), BackgroundJoinError> {
    use BackgroundJoinError::{
        KeyUnreadable, Seal, StateLoad, Welcome, WelcomeEncoding, WriteRefused,
    };
    let welcome_bytes = STANDARD
        .decode(welcome_b64.trim())
        .map_err(|e| WelcomeEncoding(format!("base64 decode welcome: {e}")))?;

    let rt_trimmed = ratchet_tree_b64.trim();
    let ratchet_tree_bytes = if rt_trimmed.is_empty() || rt_trimmed == "null" {
        None
    } else {
        Some(
            STANDARD
                .decode(rt_trimmed)
                .map_err(|e| WelcomeEncoding(format!("base64 decode ratchet tree: {e}")))?,
        )
    };

    let key = decode_base64_to_32_bytes(key_b64.trim()).map_err(KeyUnreadable)?;
    let mut manager =
        MlsManager::load_with_key(user_id, device_id, Some(state_bytes.to_vec()), &key)
            .map_err(StateLoad)?;

    let group_id = manager
        .process_welcome(&welcome_bytes, ratchet_tree_bytes.as_deref())
        .map_err(Welcome)?;

    let enc = manager.save_encrypted_with_key(&key).map_err(Seal)?;
    // Noted before the install, so no join goes unnoted (see `note_background_join`).
    let inserted = note_background_join(files_dir, &group_id);
    if let Err(e) = write_over_loaded_state(files_dir, state_bytes, &enc) {
        // Not installed: the note this call wrote claims a join that did not happen.
        if inserted {
            unnote_refused_background_join(files_dir, &group_id);
        }
        return Err(WriteRefused(e));
    }
    log::info!(
        "[BG_JOIN] joined group via Welcome: {group_id} (mls.bin {} bytes)",
        enc.len()
    );
    Ok(())
}

/// Whether a LATER drain can send what this one could not - classified where the failure is thrown,
/// and handed to the platform drains as a token (`"prospect"`, `OutboxRetry.Prospect` on Android),
/// never as prose they would have to read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendProspect {
    /// A retry may succeed: a refused write, a staged commit, a failure nothing types as permanent.
    NotYet,
    /// No retry from this device's state will: the group is not held here, this device was removed
    /// from it, the entry is malformed, or the key cannot open the state.
    Never,
}

impl SendProspect {
    /// The token the platform drains read.
    pub fn token(self) -> &'static str {
        match self {
            Self::NotYet => "not-yet",
            Self::Never => "never",
        }
    }

    /// What a failed state LOAD means for every entry of the batch. Exhaustive on purpose: a new
    /// variant must be placed on one side, never defaulted.
    ///
    /// NEVER: the key does not open the state (sealed under another key, altered, undecryptable,
    /// another identity's), no key at all, a state that does not parse, or one declared
    /// unrecoverable - only the app, opened, can act on it. NOT_YET: `OpenMls` and `InvalidData`
    /// carry no type that says permanent (they are prose today), and the rest are not load errors
    /// (`PartialStateNotWritable` is a caller defect a later build fixes, never a device condition).
    pub fn of_state_load(error: &mls_core::MlsError) -> Self {
        use mls_core::MlsError as E;
        match error {
            E::StateUndecryptable(_)
            | E::StateIdentityMismatch(_)
            | E::StateSealedUnderAnotherKey(_)
            | E::StateAltered(_)
            | E::KeystoreKeyUnavailable(_)
            | E::KeystorePromptDismissed(_)
            | E::Serialization(_)
            | E::Unrecoverable(_) => Self::Never,
            // A lockout ends; a later drain may read the key.
            E::KeystoreReadFailed(_) => Self::NotYet,
            E::OpenMls(_)
            | E::GroupNotFound(_)
            | E::InvalidData
            | E::AlreadyMember(_)
            | E::Evicted(_)
            | E::NoSuchMember(_)
            | E::GroupAlreadyHeld(_)
            | E::PartialStateNotWritable(_)
            | E::ForeignExternalRemove(_)
            | E::ConversationKindRewrite(_)
            | E::InvalidConversationKind(_)
            | E::EpochGap { .. } => Self::NotYet,
        }
    }

    /// What a refused Welcome means, from the TYPED error (exhaustive on purpose). NEVER: the bytes
    /// are not a Welcome (`InvalidData`, `Serialization`) or the state is declared unrecoverable.
    /// A state-load variant reads as [`Self::of_state_load`]. NOT_YET: `OpenMls` is the untyped
    /// catch-all of openmls (a stale `mls.bin` holding no matching key package lands there, and a
    /// refreshed state may hold it), and the group-membership variants say nothing permanent about
    /// THIS Welcome.
    pub fn of_welcome(error: &mls_core::MlsError) -> Self {
        use mls_core::MlsError as E;
        match error {
            // The held conversation kind refused THIS Welcome's signed context: the same bytes are
            // refused again by the same device, so waiting changes nothing.
            E::InvalidData
            | E::Serialization(_)
            | E::Unrecoverable(_)
            | E::ConversationKindRewrite(_) => Self::Never,
            E::StateUndecryptable(_)
            | E::StateIdentityMismatch(_)
            | E::StateSealedUnderAnotherKey(_)
            | E::StateAltered(_)
            | E::KeystoreKeyUnavailable(_)
            | E::KeystorePromptDismissed(_)
            | E::KeystoreReadFailed(_) => Self::of_state_load(error),
            E::OpenMls(_)
            | E::GroupNotFound(_)
            | E::AlreadyMember(_)
            | E::Evicted(_)
            | E::NoSuchMember(_)
            | E::GroupAlreadyHeld(_)
            | E::PartialStateNotWritable(_)
            | E::ForeignExternalRemove(_)
            | E::InvalidConversationKind(_)
            | E::EpochGap { .. } => Self::NotYet,
        }
    }

    /// What a failed ENCRYPT of one entry means for that entry. Exhaustive on purpose.
    ///
    /// NEVER: the group is not held on this device, or this device was removed from it - the same
    /// state sends nothing to it again. NOT_YET: everything else; `OpenMls` in particular is the
    /// untyped catch-all of openmls, and nothing in it says permanent.
    pub fn of_encrypt(error: &mls_core::MlsError) -> Self {
        use mls_core::MlsError as E;
        match error {
            E::GroupNotFound(_) | E::Evicted(_) | E::Unrecoverable(_) => Self::Never,
            E::OpenMls(_)
            | E::Serialization(_)
            | E::InvalidData
            | E::AlreadyMember(_)
            | E::NoSuchMember(_)
            | E::GroupAlreadyHeld(_)
            | E::StateUndecryptable(_)
            | E::StateIdentityMismatch(_)
            | E::StateSealedUnderAnotherKey(_)
            | E::StateAltered(_)
            | E::KeystoreKeyUnavailable(_)
            | E::KeystorePromptDismissed(_)
            | E::KeystoreReadFailed(_)
            | E::PartialStateNotWritable(_)
            | E::ForeignExternalRemove(_)
            | E::ConversationKindRewrite(_)
            | E::InvalidConversationKind(_)
            | E::EpochGap { .. } => Self::NotYet,
        }
    }
}

/// Why a WHOLE batch failed - nothing may then be posted - with whether a later drain can do better.
#[derive(Debug)]
pub struct SendBatchError {
    pub prospect: SendProspect,
    pub message: String,
}

impl SendBatchError {
    pub fn not_yet(message: impl Into<String>) -> Self {
        Self {
            prospect: SendProspect::NotYet,
            message: message.into(),
        }
    }

    pub fn never(message: impl Into<String>) -> Self {
        Self {
            prospect: SendProspect::Never,
            message: message.into(),
        }
    }

    /// The answer the platform drains read: `{"ok":false,"error":..,"prospect":..}`.
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({ "ok": false, "error": self.message, "prospect": self.prospect.token() })
    }
}

impl std::fmt::Display for SendBatchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.prospect.token())
    }
}

/// One entry of an outbox drain batch, as the platform mirrors store it. `id` is echoed back
/// untouched so a caller can never mis-zip its own list against the results.
#[derive(serde::Deserialize)]
pub struct OutboxEntry {
    #[serde(default)]
    pub id: String,
    #[serde(rename = "groupId")]
    pub group_id: String,
    /// Base64 plaintext `AppMessage` proto.
    pub proto: String,
}

/// Encrypts a WHOLE batch of queued outbound messages against ONE load of `mls.bin`, then persists
/// it ONCE.
///
/// # Why this is a batch and not a loop over the single-message call
///
/// Both platform drains used to call the single-message entry point per queued message, so `N`
/// messages meant `N` full CBOR decodes of the entire MLS keystore plus `N` re-serialise-and-write
/// cycles - `O(N x |mls.bin|)` work inside a `goAsync()` / background-task deadline the OS enforces
/// at 60 s. That is what ANRed the app from `CanariBootReceiver` after a store update, with the
/// per-byte decode of WP-ANR-1 multiplying it. Loading once makes the drain `O(|mls.bin| + N)`, so
/// it holds for a backlog of any size rather than for backlogs under a cap.
///
/// # Ordering, which is load-bearing
///
/// The state is saved BEFORE any ciphertext is returned, and a save failure discards the entire
/// batch. A frame handed to the caller is a frame the caller will POST, so a ciphertext escaping
/// while the ratchet advance that produced it is not durable is exactly WP-LOSS-1 - the sender
/// rewinds and the peer can never decrypt what follows. Undelivered entries simply stay in the
/// mirror and are re-encrypted at a fresh generation on the next drain, which is harmless.
///
/// A per-entry failure (typically `GroupNotFound`: the group is not held on this device) is
/// isolated and reported in its own result, never allowed to abort the rest of the batch.
///
/// EVERY FAILURE SAYS WHETHER A LATER DRAIN CAN DO BETTER ([`SendProspect`]), classified here where
/// it is thrown: an entry's result carries `"prospect"`, a whole-batch failure is a
/// [`SendBatchError`]. A drain that retried on a permanent failure looped for good, and told no one.
pub fn send_messages_background_with_key(
    files_dir: &Path,
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    entries: &[OutboxEntry],
    max_attempts: usize,
) -> Result<serde_json::Value, SendBatchError> {
    if entries.is_empty() {
        return Ok(serde_json::json!({ "ok": true, "results": [] }));
    }

    // The one load for the whole batch, its failure classified by its type.
    let key = decode_base64_to_32_bytes(key_b64.trim())
        .map_err(|e| SendBatchError::never(format!("device key: {e}")))?;
    let mut manager =
        MlsManager::load_with_key(user_id, device_id, Some(state_bytes.to_vec()), &key).map_err(
            |e| SendBatchError {
                prospect: SendProspect::of_state_load(&e),
                message: e.to_string(),
            },
        )?;

    let mut results = Vec::with_capacity(entries.len());
    let mut encrypted = 0usize;
    let mut attempted = 0usize;
    let mut held = 0usize;
    for entry in entries {
        // A GROUP WHOSE STAGED COMMIT IS UNSETTLED takes no slot of the batch: its entries stay
        // queued, and the batch fills from the groups that can seal.
        if matches!(manager.has_pending_commit(&entry.group_id), Ok(true)) {
            held += 1;
            results.push(serde_json::json!({
                "id": entry.id,
                "ok": false,
                "error": "commit-pending: the group's staged commit is not settled - kept queued",
                "prospect": SendProspect::NotYet.token(),
            }));
            continue;
        }
        if attempted >= max_attempts {
            // Not attempted, no result: the caller keeps it queued for the next drain.
            continue;
        }
        attempted += 1;
        match encrypt_one(&mut manager, entry) {
            Ok(frame) => {
                encrypted += 1;
                // `authorProof` rides along for a reader that keeps the sender's own copy; the
                // native drains read `ciphertext` alone today (history-reconciliation, "Restored
                // history carries its author's signature").
                results.push(serde_json::json!({
                    "id": entry.id,
                    "ok": true,
                    "ciphertext": STANDARD.encode(&frame.ciphertext),
                    "authorProof": STANDARD.encode(&frame.author_proof),
                }));
            }
            Err((prospect, e)) => {
                // Isolated on purpose: one unjoined group must not strand the rest of the backlog.
                log::warn!(
                    "[BG_SEND] entry skipped group={} ({}): {e}",
                    entry.group_id.chars().take(8).collect::<String>(),
                    prospect.token()
                );
                results.push(serde_json::json!({
                    "id": entry.id,
                    "ok": false,
                    "error": e,
                    "prospect": prospect.token(),
                }));
            }
        }
    }

    // NOTHING ATTEMPTED, NOTHING ADVANCED: a batch whose every entry was held (or left) moved no
    // ratchet, so `mls.bin` is not rewritten - a write here would only change the digest the stale
    // ledger and a concurrent engine's compare-and-swap read.
    if attempted == 0 {
        log::info!(
            "[BG_SEND] batch encrypted nothing: {held} held behind a staged commit, {} left for the next drain - mls.bin not rewritten",
            entries.len() - held
        );
        return Ok(serde_json::json!({ "ok": true, "results": results }));
    }

    // The one save for the whole batch - and it happens before any ciphertext leaves this function.
    // Both failures are NOT_YET: a serialise that failed carries no type saying permanent, and a
    // refused write (the foreground active, the file moved) is a "later" by construction.
    let enc = manager
        .save_encrypted_with_key(&key)
        .map_err(|e| SendBatchError::not_yet(format!("save: {e}")))?;
    write_over_loaded_state(files_dir, state_bytes, &enc)
        .map_err(|e| SendBatchError::not_yet(format!("write mls.bin: {e}")))?;
    log::info!(
        "[BG_SEND] batch encrypted {encrypted}/{attempted} attempted, {held} held behind a staged commit, {} left for the next drain (mls.bin {} bytes, 1 load, 1 save)",
        entries.len() - attempted - held,
        enc.len()
    );

    Ok(serde_json::json!({ "ok": true, "results": results }))
}

/// Encrypts a single entry against an already-loaded manager, with its author's signature - the
/// same authored send as the foreground, so a message drained here is as relayable as any other.
/// Split out so the batch loop has one obvious failure boundary per entry. The batch loop has
/// already held back a group whose staged commit is unsettled (a background Welcome's Add whose
/// answer nobody read): the group may be one epoch on, and the foreground holds its own sends the
/// same way - refused natively as `StagedCommitPendingError` and settled, or held as
/// `CommitOutcomeUnknownError` while no answer is read.
fn encrypt_one(
    manager: &mut MlsManager,
    entry: &OutboxEntry,
) -> Result<mls_core::authorship::AuthoredFrame, (SendProspect, String)> {
    // A proto that does not decode never will: the entry is malformed.
    let proto_bytes = STANDARD
        .decode(entry.proto.trim())
        .map_err(|e| (SendProspect::Never, format!("base64 decode proto: {e}")))?;
    manager
        .send_authored_message(&entry.group_id, &proto_bytes)
        .map_err(|e| {
            (
                SendProspect::of_encrypt(&e),
                format!("send_authored_message: {e:?}"),
            )
        })
}

/// Parses the batch JSON the platform drains pass across the FFI boundary:
/// `[{"id":"...","groupId":"...","proto":"<b64>"}, ...]`.
pub fn parse_outbox_entries_json(json: &str) -> Result<Vec<OutboxEntry>, String> {
    serde_json::from_str(json).map_err(|e| format!("parse outbox entries: {e}"))
}

/// Prunes `mls_pending.db` (exhausted / expired messages). Mirrors `MlsBackgroundWorker`.
pub fn cleanup_pending_db(files_dir: &Path) -> Result<(), Failure<SweepCause>> {
    log::debug!("cleanup_pending_db: sweeping the pending DB");
    let rt = tokio::runtime::Runtime::new()
        .map_err(|e| Failure::new(SweepCause::Runtime, e.to_string()))?;
    rt.block_on(async {
        let db_path = files_dir.join("mls_pending.db");
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                crate::state::sqlite_options(&db_path)
                    .create_if_missing(true)
                    .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
                    .busy_timeout(std::time::Duration::from_secs(5)),
            )
            .await
            .map_err(|e| Failure::new(SweepCause::Database, e.to_string()))?;

        // The app's startup creates the table (`lib.rs`); a sweep that runs before any start on this
        // install has nothing to prune, which is a fact to read, not a DELETE to watch fail.
        let has_table: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pending_mls_messages'",
        )
        .fetch_optional(&pool)
        .await
        .map_err(|e| Failure::new(SweepCause::Database, format!("schema read: {e}")))?;
        if has_table.is_none() {
            log::debug!("cleanup_pending_db: no pending table yet - nothing to prune");
            return Ok(());
        }

        let cutoff_attempt_ns: i64 = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as i64
            - 3_600_000_000_000i64;
        // A failed DELETE is the sweep failing, and says so: it was swallowed until 2026-11-26, so
        // the worker's "is the sweep broken" count could never see the one failure it exists for.
        sqlx::query("DELETE FROM pending_mls_messages WHERE attempt_count >= 3 AND created_at < ?")
            .bind(cutoff_attempt_ns)
            .execute(&pool)
            .await
            .map_err(|e| Failure::new(SweepCause::Database, format!("exhausted-row prune: {e}")))?;

        let cutoff_ns: i64 = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as i64
            - 7i64 * 24 * 60 * 60 * 1_000_000_000;
        sqlx::query("DELETE FROM pending_mls_messages WHERE created_at < ?")
            .bind(cutoff_ns)
            .execute(&pool)
            .await
            .map_err(|e| Failure::new(SweepCause::Database, format!("expired-row prune: {e}")))?;

        Ok::<(), Failure<SweepCause>>(())
    })
}

// --- Read-only push decrypt paths -------------------------------------------
//
// These never persist `mls.bin`: a background decrypt must not advance the on-disk state
// (the foreground owns it), so the loaded manager is discarded after the plaintext is read.

/// One MLS frame a push carried, as the native service read it off the payload.
#[derive(Debug, Clone, Copy)]
pub struct PushFrame<'a> {
    pub group_id: &'a str,
    /// The push's `senderId`. The frame is refused when MLS verified somebody else (WP-G2-1b).
    pub sender_id: &'a str,
    pub ciphertext: &'a [u8],
}

/// Decrypts an MLS push payload for a notification preview, read-only.
///
/// Uses the pre-derived 32-byte device key (base64) from `push_context.json`. Returns the
/// message metadata JSON, or `None` on any failure so the caller falls back to a generic
/// notification.
pub fn decrypt_push_message_with_key(
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    frame: &PushFrame<'_>,
    language: PushLanguage,
) -> serde_json::Value {
    let Some((mut manager, _key)) = load_manager_for_push(state_bytes, key_b64, user_id, device_id)
    else {
        return refused("state-unreadable");
    };

    let answer = with_seed_writer(decrypt_loaded(&mut manager, frame, language), user_id);
    with_owner_alerts(answer, &mut manager, user_id, device_id)
}

/// Stamps every seed of a key-material answer with the label of the account the state was opened
/// for (`commands::push::SEED_WRITER_FIELD`, `account_label`) - the account whose device key opened
/// `mls.bin`, so the account whose key group carried the seed. The mirror writer labels the entry
/// with it, which is what lets a per-account wipe remove exactly that account's seeds
/// (`forget_account_graine_seeds`). Stamped HERE, beside the decrypt, because this is the one place
/// that knows both the seeds and the account: the Kotlin and Swift callers hand the array to the
/// writer as they got it, so neither platform's code names the account itself.
fn with_seed_writer(mut answer: serde_json::Value, user_id: &str) -> serde_json::Value {
    if answer["reason"] != "graine-key-material" {
        return answer;
    }
    let label = crate::commands::mls_account_state::account_label(user_id);
    if let Some(seeds) = answer["seeds"].as_array_mut() {
        for seed in seeds
            .iter_mut()
            .filter_map(serde_json::Value::as_object_mut)
        {
            seed.insert(
                crate::commands::push::SEED_WRITER_FIELD.to_string(),
                label.clone().into(),
            );
        }
    }
    answer
}

/// Adds `ownDeviceAdded` - the keys of the "a new device was added to your account" alerts the
/// commits this push path merged in memory produced (`device_notice::owner_alert_keys`) - to a
/// push-decrypt answer, WHATEVER the answer is: a control frame, a message, a refusal after the
/// catch-up applied its commits. Absent when there are none. The native caller claims the keys in
/// the shared ledger and raises one local notification for those it claimed.
fn with_owner_alerts(
    mut answer: serde_json::Value,
    manager: &mut MlsManager,
    user_id: &str,
    device_id: &str,
) -> serde_json::Value {
    let keys = super::device_notice::owner_alert_keys(manager, user_id, device_id);
    if !keys.is_empty() {
        if let Some(obj) = answer.as_object_mut() {
            obj.insert("ownDeviceAdded".to_string(), serde_json::json!(keys));
        }
    }
    answer
}

/// The `kind` a refusal carries when the frame names an epoch AHEAD of the stored state - not a
/// `DecryptErrorKind`, because MLS is never asked: see `MlsManager::frame_epoch_ahead`.
const EPOCH_AHEAD_KIND: &str = "EpochAhead";

/// The body of [`decrypt_push_message_with_key`] once the state is loaded.
fn decrypt_loaded(
    manager: &mut MlsManager,
    frame: &PushFrame<'_>,
    language: PushLanguage,
) -> serde_json::Value {
    // NOT A FAILURE, AND IT USED TO BE SAID AS ONE. This path never writes `mls.bin` (the foreground
    // is its single writer), so after ANY commit every push of that group is ahead of the stored
    // state until the app drains, and the native commit catch-up is the designed answer
    // (`PushRecoveryLadder`). It used to learn that from an MLS refusal: an ERROR here and a WARN
    // claiming a "resync" this path never runs, 13 times on a Mi 9T reading of 2026-11-05 while
    // every banner drew its text. An evicted group's frame is not "ahead" (`frame_epoch_ahead`):
    // MLS names it `Evicted`, refused for good.
    if let Some((msg_epoch, held_epoch)) =
        manager.frame_epoch_ahead(frame.group_id, frame.ciphertext)
    {
        log::info!(
            "[PushBG] key-based: frame of {} at epoch {msg_epoch} is ahead of the stored state \
             (epoch {held_epoch}) - a commit the foreground has not merged yet; the commit catch-up \
             reads it",
            frame.group_id.get(..8).unwrap_or(frame.group_id)
        );
        let mut out = refused("mls-refused");
        out["kind"] = serde_json::Value::String(EPOCH_AHEAD_KIND.to_string());
        return out;
    }
    let app = match manager.process_incoming_message_with_sender(frame.group_id, frame.ciphertext) {
        Ok(Some(app)) => app,
        Ok(None) => {
            // NOT A FAILURE, AND THE CALLERS USED TO BE TOLD IT WAS. A commit or a proposal is
            // applied and yields no application message: the state ADVANCED, there is simply
            // nothing to render. It came back as the same bare `{"ok": false}` as a corrupt key,
            // so the Android log said `decryption failed` for work that succeeded - measured on
            // NOTIF-4 and NOTIF-10, 2026-09-07, where it was the whole of the remaining dirt.
            log::debug!("[PushBG] key-based: control frame applied, nothing to render");
            return refused("control-frame");
        }
        Err(e) => {
            log::error!("[PushBG] key-based: process_incoming_message Err({e})");
            return refused_by_mls(&e);
        }
    };

    classify_verified(manager, frame.group_id, frame.sender_id, app, language)
}

/// Refuses a decrypted frame whose envelope names another sender than the one MLS verified, then
/// classifies it - and drops every v2 seed it carries whose endorsement the key group's tree does
/// not bear out (channel-encryption section 21.5).
///
/// The native twin of `verifiedSender.ts` and `endorsement.ts`, in ONE place for both platforms.
/// `envelope_sender` is the push's `senderId`, which the server always sends; a credential the
/// engine cannot read is refused like a mismatch, as the app refuses it.
fn classify_verified(
    manager: &MlsManager,
    group_id: &str,
    envelope_sender: &str,
    app: mls_core::IncomingApplication,
    language: PushLanguage,
) -> serde_json::Value {
    // The user half of the ONE canonical identity the binding reads; a credential that is not a
    // well-formed `user:device` names no user and is refused like a mismatch.
    let verified_user = app.sender_identity.as_deref().and_then(canonical_user_of);
    if verified_user != Some(canonical_user_id(envelope_sender)) {
        log::error!(
            "[PushBG] SENDER MISMATCH group={} envelope={envelope_sender} verified={} - REFUSED, the generic banner is shown",
            group_id.get(..8).unwrap_or(group_id),
            app.sender_identity.as_deref().unwrap_or("unreadable")
        );
        return refused("sender-mismatch");
    }
    let mut out = classify_plaintext(&app.plaintext, language);
    if out["ok"] == true {
        with_tree_members(&mut out, manager, group_id);
    }
    if out["reason"] == "graine-key-material" {
        let seeds = out["seeds"].as_array().cloned().unwrap_or_default();
        let offered = seeds.len();
        // NAMED IN THE ANSWER, because this crate's log reaches no logger in a killed Android app or
        // in the iOS extension: the native callers print it (section 21.7).
        let v1_refused: Vec<serde_json::Value> = seeds
            .iter()
            .filter(|seed| seed["version"].as_u64() != Some(2))
            .map(|seed| seed["sessionId"].clone())
            .collect();
        let kept: Vec<serde_json::Value> = seeds
            .into_iter()
            .filter(|seed| endorsed_by_tree(manager, group_id, seed))
            .collect();
        if kept.len() < offered {
            log::warn!(
                "[PushBG] kept {} of {offered} seed(s) on {}: the rest are refused or wait for the app",
                kept.len(),
                group_id.get(..8).unwrap_or(group_id)
            );
        }
        out["seeds"] = kept.into();
        if !v1_refused.is_empty() {
            out["v1Refused"] = v1_refused.into();
        }
    }
    out
}

/// Adds `treeMembers` to a message's answer: the people in `group_id`'s CURRENT tree AFTER THE PUSH
/// CATCH-UP - every commit the catch-up applied, including any made after the message's own epoch -
/// one canonical user id per person, sorted. Not the tree the message was sent at: the title names
/// who is in the group now, which is what the app's list shows. What an UNNAMED group's push is titled by (`unnamed_group_label.rs`): ids only -
/// the names come from the phone's own copies, never from here. A tree that cannot be read right
/// after it decrypted is a fault, named in the answer (`treeMembersError`) since this crate's log
/// reaches no logger in a killed app; the native caller then keeps the generic title and says so.
fn with_tree_members(out: &mut serde_json::Value, manager: &MlsManager, group_id: &str) {
    match manager.member_identities(group_id) {
        Ok(identities) => {
            let mut users: Vec<String> = identities
                .iter()
                .filter_map(|identity| canonical_user_of(identity))
                .collect();
            users.sort();
            users.dedup();
            out["treeMembers"] = users.into();
        }
        Err(e) => {
            log::error!(
                "[PushBG] the tree of {} could not be read after a decrypt: {e}",
                group_id.get(..8).unwrap_or(group_id)
            );
            out["treeMembersError"] = e.to_string().into();
        }
    }
}

/// Whether a seed a key-material frame carried may reach the mirror: a v2 seed only once its
/// endorsement verifies against the minting device's leaf in `group_id`'s tree, and a v1 seed never.
///
/// A v1 seed is refused since `minClientVersion` reached the v2 writer (channel-encryption section
/// 21.7), the native twin of `storeIncomingSeed`. A v1 session the app already holds is mirrored by
/// the app itself (`store_graine_seed`), so dropping its copy here loses nothing.
///
/// NO SERVER HERE, unlike the app: a push handler holds no user session to ask the published keys
/// with. A minter that has left the tree is therefore UNANSWERED, not refused - the seed is not
/// mirrored, the app checks it against the server when it runs, and mirrors it then.
fn endorsed_by_tree(manager: &MlsManager, group_id: &str, seed: &serde_json::Value) -> bool {
    if seed["version"].as_u64() != Some(2) {
        log::warn!(
            "[GRAINE_V2] REFUSED v1 seed {}: a v1 seed is no longer accepted",
            seed["sessionId"].as_str().unwrap_or_default()
        );
        return false;
    }
    let text = |k: &str| seed[k].as_str().unwrap_or_default();
    let bytes = |k: &str| STANDARD.decode(text(k)).unwrap_or_default();
    let (session_id, minter, minter_device) = (
        text("sessionId"),
        text("minterUserId"),
        text("minterDeviceId"),
    );
    let (seed_bytes, signing_pk, endorsement) = (
        bytes("seedB64"),
        bytes("signingPublicKeyB64"),
        bytes("endorsementB64"),
    );
    if minter.is_empty()
        || minter_device.is_empty()
        || signing_pk.is_empty()
        || endorsement.is_empty()
    {
        log::error!(
            "[GRAINE_V2] REFUSED v2 seed {session_id}: its minter, key or endorsement is missing"
        );
        return false;
    }
    let identity = format!("{minter}:{minter_device}");
    let device_key = match manager.member_signature_key(group_id, &identity) {
        Ok(Some(key)) => key,
        Ok(None) => {
            log::warn!(
                "[GRAINE_V2] v2 seed {session_id}: {identity} has left the tree - NOT mirrored, the app checks it against the server"
            );
            return false;
        }
        Err(e) => {
            log::error!("[GRAINE_V2] v2 seed {session_id}: the key group cannot be read ({e})");
            return false;
        }
    };
    let commitment = crate::mobile::graine::seed_commitment(&seed_bytes);
    let descriptor = crate::mobile::graine::GraineEndorsementV2 {
        channel_id: text("channelId"),
        session_id,
        minter_user_id: minter,
        minter_device_id: minter_device,
        signing_public_key: &signing_pk,
        seed_commitment: &commitment,
        created_at: seed["createdAt"].as_i64().unwrap_or(0).max(0) as u64,
    };
    // `verify_endorsement_v2` logs which check refused it.
    match crate::mobile::graine::verify_endorsement_v2(
        &descriptor,
        &seed_bytes,
        &endorsement,
        &device_key,
    ) {
        Ok(()) => true,
        Err(_) => {
            log::error!("[GRAINE_V2] REFUSED v2 seed {session_id}: not endorsed by {identity}");
            false
        }
    }
}

/// What a DECRYPTED push frame is, in the one shape both push decrypt paths return.
///
/// A renderable message comes back as its info (`ok: true`); anything else as a `refused` reason,
/// Graine key material carrying its seeds. SHARED BECAUSE THE CATCH-UP PATH LOST SEEDS WITHOUT IT:
/// `decrypt_push_message_with_commits_with_key` kept only `ok: true`, so a seed sealed one commit
/// ahead of the device was decrypted after the catch-up and then thrown away (NOTIF-19, 2026-09-27).
fn classify_plaintext(plaintext: &[u8], language: PushLanguage) -> serde_json::Value {
    let info = extract_full_message_info(plaintext, language);
    if info["ok"].as_bool().unwrap_or(false) {
        return info;
    }
    // A FRAME THAT RINGS NOBODY MAY STILL HAVE SOMETHING TO SAY. `ok: false` is the notification
    // path's answer and stays exactly that; collapsing it to one refusal also threw away the KIND,
    // and with it the Graine key material the caller is about to write to the mirror. The one
    // reason this function had to know about that: it is the only place holding the plaintext.
    //
    // NAMED AS A `reason`, LIKE EVERY OTHER REFUSAL HERE, so the caller keeps ONE switch. The
    // absorber's vocabulary is this function's `reason` token, not a second dispatch axis a reader
    // would have to know to look for.
    match info["kind"].as_str() {
        Some("graine_key_material") => {
            let count = info["seeds"].as_array().map_or(0, Vec::len);
            log::debug!("[PushBG] key-based: graine key material, seeds={count}");
            let mut out = refused("graine-key-material");
            out["seeds"] = info["seeds"].clone();
            out
        }
        Some("graine_request") => {
            log::debug!("[PushBG] key-based: a peer asks for a seed; the foreground answers those");
            refused("graine-request")
        }
        // A kind this function has not been taught is still not renderable, and saying which one
        // is the difference between a diagnosis and a mystery the next time one is added.
        Some(other) => {
            log::debug!("[PushBG] key-based: nothing to render, kind={other}");
            let mut out = refused("plaintext-not-renderable");
            // A SILENT NAME STATEMENT still has something to say: the names copy learns it.
            if let Some(statement) = info.get("nameStatement") {
                out["nameStatement"] = statement.clone();
            }
            out
        }
        None => refused("plaintext-not-renderable"),
    }
}

/// Reads the current MLS epoch of `group_id` from the encrypted state, read-only.
///
/// Used to decide whether the pushed ciphertext belongs to a newer epoch than the one on
/// disk, which is what triggers the commit catch-up path below.
pub fn background_group_epoch_with_key(
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    group_id: &str,
) -> Option<u64> {
    let (manager, _key) = load_manager_for_push(state_bytes, key_b64, user_id, device_id)?;
    manager.get_epoch(group_id).ok()
}

/// Applies the server's ordered commit log to a push-loaded manager, in memory.
///
/// **A STAGED OWN COMMIT IS SETTLED BY THE LOG, NOT APPLIED FROM IT.** The foreground stages a commit
/// in `mls.bin` and merges it on the server's answer; a process that ends in between leaves it staged
/// with the commit already accepted (measured on prod, 1.12.2: ended with a commit staged, the peer's
/// next frame arrived 15 minutes later). The log then holds OUR commit, which `process_message`
/// refuses as our own: the replay used to stop there, and the frame - sealed at the epoch our commit
/// creates - was refused as "ahead" and read as a ratchet gap, so the phone showed the generic
/// notification. The log contains only accepted commits, so one byte-equal to the staged commit at
/// its base epoch is the answer the lost submission never delivered
/// ([`MlsManager::settle_staged_against_logged_commit`]); it is merged here, in memory only (the
/// foreground stays the single writer of `mls.bin` and settles it durably at its next connection).
/// Another device's commit at that base is applied normally, which retires our stage.
///
/// A commit that does not apply stops the replay, as before; an unreadable submission record does
/// too, because nothing says whose commit the log holds.
fn apply_catch_up_commits(manager: &mut MlsManager, group_id: &str, commits: &[Vec<u8>]) {
    log::debug!(
        "[PushBG] key-based catch-up: {} commit(s) to apply",
        commits.len()
    );
    for commit in commits {
        match manager.settle_staged_against_logged_commit(group_id, commit) {
            Ok(mls_core::pending_submission::LoggedCommitSettle::MergedOwn) => {
                log::info!("[PushBG] key-based catch-up: our staged commit is in the server's log - settled in memory");
                continue;
            }
            Ok(mls_core::pending_submission::LoggedCommitSettle::Undecided) => {
                log::error!("[PushBG] key-based catch-up: the staged commit's fate is undecided (unreadable or contradicting record), stopping");
                break;
            }
            Ok(_) => {}
            Err(e) => {
                log::error!("[PushBG] key-based catch-up: settling the staged commit failed, stopping - {e}");
                break;
            }
        }
        match manager.process_incoming_message(group_id, commit) {
            Ok(_) => {}
            Err(e) => {
                log::warn!("[PushBG] key-based catch-up: commit apply failed, stopping - {e}");
                break;
            }
        }
    }
}

/// Decrypts an MLS push payload after applying `commits` in memory, read-only, answering in the
/// same shape as [`decrypt_push_message_with_key`] - key material included.
///
/// `commits` are ordered by ascending base epoch. They are applied to the loaded manager to reach
/// the sender's epoch - and any the server listed past it are applied too, so the manager then holds
/// the group's current tree (what `treeMembers` reports; the message stays readable through the
/// past-epoch secrets MLS keeps). The result is never written back, so the foreground stays the
/// single writer of `mls.bin`.
pub fn decrypt_push_message_with_commits_with_key(
    state_bytes: &[u8],
    key_b64: &str,
    user_id: &str,
    device_id: &str,
    commits: &[Vec<u8>],
    frame: &PushFrame<'_>,
    language: PushLanguage,
) -> serde_json::Value {
    let Some((mut manager, _key)) = load_manager_for_push(state_bytes, key_b64, user_id, device_id)
    else {
        return refused("state-unreadable");
    };

    apply_catch_up_commits(&mut manager, frame.group_id, commits);

    let answer = match manager
        .process_incoming_message_with_sender(frame.group_id, frame.ciphertext)
    {
        Ok(Some(app)) => {
            classify_verified(&manager, frame.group_id, frame.sender_id, app, language)
        }
        Ok(None) => {
            log::debug!("[PushBG] key-based catch-up: control frame applied, nothing to render");
            refused("control-frame")
        }
        Err(e) => {
            log::error!("[PushBG] key-based catch-up decrypt failed: {e}");
            refused_by_mls(&e)
        }
    };
    let answer = with_seed_writer(answer, user_id);
    with_owner_alerts(answer, &mut manager, user_id, device_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The classified answer carries a name statement beside the verdict: a visible rename (`ok:
    /// true`) reaches the names copy through it. A SILENT `groupNamed` carries it too, but every
    /// native parser drops an `ok: false` answer before reading it, so NO platform learns a silent
    /// statement today (the app's own path restates it); this pins only the Rust shape.
    #[test]
    fn a_name_statement_rides_the_classified_answer() {
        fn system(event: &str, data: &str) -> Vec<u8> {
            let mut inner = vec![0x0A, event.len() as u8];
            inner.extend_from_slice(event.as_bytes());
            inner.push(0x12);
            inner.push(data.len() as u8);
            inner.extend_from_slice(data.as_bytes());
            let mut msg = vec![0x2A, inner.len() as u8];
            msg.extend(inner);
            msg
        }
        let silent = classify_plaintext(
            &system("groupNamed", r#"{"name":"N"}"#),
            PushLanguage::French,
        );
        assert_eq!(silent["ok"], false);
        assert_eq!(silent["nameStatement"]["event"], "groupNamed");
        let visible = classify_plaintext(
            &system("groupRenamed", r#"{"newName":"N"}"#),
            PushLanguage::French,
        );
        assert_eq!(visible["ok"], true);
        assert_eq!(visible["nameStatement"]["event"], "groupRenamed");
        let machinery = classify_plaintext(&system("edit_message", "{}"), PushLanguage::French);
        assert!(machinery.get("nameStatement").is_none());
    }

    /// A distinct device key per test so no two tests can read the same `mls.bin`.
    fn key_b64(seed: u8) -> String {
        STANDARD.encode([seed; 32])
    }

    /// A BACKGROUND JOIN IS NOTED, and the app's take hands it over once: the conversation it joined
    /// is then owed its register like one the page joined (`registerOwed.ts`).
    #[test]
    fn a_background_join_is_noted_and_taken_once() {
        let _s = quiet_foreground();
        let tag = "bgjoin";
        let mut alice = MlsManager::load_or_create(&format!("{tag}-alice"), "dev-a", None).unwrap();
        let bob = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-b", None).unwrap();
        let gid = format!("{tag}-group");
        alice.create_group(gid.clone()).unwrap();
        let kp = bob.generate_key_package().unwrap();
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(71)).unwrap();
        let state = bob.save_encrypted_with_key(&key).unwrap();
        let (_commit, welcome, _added, _skipped) = alice.add_members_bulk(&gid, &[&kp]).unwrap();
        alice.merge_pending_commit_for(&gid).unwrap();
        let tree = STANDARD.encode(alice.export_ratchet_tree_for(&gid).unwrap());
        let dir = dir_holding(tag, &state);

        process_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(71),
            &format!("{tag}-bob"),
            "dev-b",
            &STANDARD.encode(welcome.unwrap()),
            &tree,
        )
        .expect("the background join");

        assert_eq!(take_background_joins(&dir).unwrap(), vec![gid]);
        assert!(
            take_background_joins(&dir).unwrap().is_empty(),
            "taken once"
        );
    }

    /// A JOIN WHOSE `mls.bin` WRITE IS REFUSED takes its own note back (review of #3777): the page
    /// changed the bytes - installing the same Welcome itself, its forget already run on an empty
    /// ledger - so the next start must find nothing to re-owe. A note another engine wrote stays.
    #[test]
    fn a_background_join_whose_write_is_refused_takes_its_note_back() {
        let _s = quiet_foreground();
        let tag = "bgjoinrefused";
        let mut alice = MlsManager::load_or_create(&format!("{tag}-alice"), "dev-a", None).unwrap();
        let bob = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-b", None).unwrap();
        let gid = format!("{tag}-group");
        alice.create_group(gid.clone()).unwrap();
        let kp = bob.generate_key_package().unwrap();
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(73)).unwrap();
        let loaded = bob.save_encrypted_with_key(&key).unwrap();
        let (_commit, welcome, _added, _skipped) = alice.add_members_bulk(&gid, &[&kp]).unwrap();
        alice.merge_pending_commit_for(&gid).unwrap();
        let tree = STANDARD.encode(alice.export_ratchet_tree_for(&gid).unwrap());
        // The page wrote mls.bin after this engine loaded it.
        let dir = dir_holding(tag, b"the page's newer state");

        let joined = process_welcome_background_with_key(
            &dir,
            &loaded,
            &key_b64(73),
            &format!("{tag}-bob"),
            "dev-b",
            &STANDARD.encode(welcome.unwrap()),
            &tree,
        );

        assert!(
            matches!(joined, Err(BackgroundJoinError::WriteRefused(_))),
            "the compare-and-swap refuses the write, typed as a refused write: {joined:?}"
        );
        assert!(take_background_joins(&dir).unwrap().is_empty());
    }

    /// THE ANSWER'S CONTRACT (`libs/contracts/background-join-answer.cases.json`, also read by the
    /// Kotlin reader's test): every token this side can write is in the file, and the cause set is the
    /// file's.
    #[test]
    fn a_background_join_failure_carries_its_typed_cause() {
        use mls_core::MlsError as E;
        use BackgroundJoinError as J;
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../libs/contracts/background-join-answer.cases.json"
        ))
        .unwrap();
        let causes: Vec<&str> = fixture["causes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_str().unwrap())
            .collect();
        assert_eq!(
            causes,
            J::CAUSES.to_vec(),
            "the closed cause set is the contract's"
        );
        let tokens: Vec<&str> = fixture["cases"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["outcome"] == "failed")
            .map(|c| c["token"].as_str().unwrap())
            .collect();
        let refused = crate::concurrency::BackgroundWriteRefused::WarmProcess;
        let samples = [
            J::KeyUnreadable("k".into()),
            J::StateLoad(E::StateUndecryptable("x".into())),
            J::StateLoad(E::OpenMls("x".into())),
            J::Seal(E::OpenMls("x".into())),
            J::WelcomeEncoding("x".into()),
            J::Welcome(E::InvalidData),
            J::Welcome(E::OpenMls("no matching key package".into())),
            J::WriteRefused(refused),
            J::Jni("x".into()),
        ];
        for sample in &samples {
            assert!(
                tokens.contains(&sample.token().as_str()),
                "{sample:?} wrote {}, which the contract does not list",
                sample.token()
            );
        }
        assert_eq!(JOINED_TOKEN, "joined");
    }

    /// CLASSIFIED FROM THE TYPED ERROR: a stale state that holds no matching key package (the
    /// untyped `OpenMls`) is NOT_YET for a load and for a Welcome - the send path's own reading - and
    /// only a type that says permanent is `never`.
    #[test]
    fn the_join_prospect_reads_the_typed_error_as_the_send_path_does() {
        use mls_core::MlsError as E;
        use BackgroundJoinError as J;
        assert_eq!(
            J::StateLoad(E::OpenMls("x".into())).prospect(),
            SendProspect::NotYet
        );
        assert_eq!(
            J::Welcome(E::OpenMls("x".into())).prospect(),
            SendProspect::NotYet
        );
        assert_eq!(J::Welcome(E::InvalidData).prospect(), SendProspect::Never);
        assert_eq!(
            J::StateLoad(E::StateSealedUnderAnotherKey("x".into())).prospect(),
            SendProspect::Never
        );
        assert_eq!(J::KeyUnreadable("x".into()).prospect(), SendProspect::Never);
        // A LOCKOUT ENDS: a failed keystore read is not permanent, whichever path reads it. An absent
        // key and a dismissed sheet stay `never` (nothing a later drain can change).
        let lockout = || E::KeystoreReadFailed("lockout".into());
        assert_eq!(J::StateLoad(lockout()).prospect(), SendProspect::NotYet);
        assert_eq!(J::Welcome(lockout()).prospect(), SendProspect::NotYet);
        assert_eq!(SendProspect::of_encrypt(&lockout()), SendProspect::NotYet);
        assert_eq!(
            J::StateLoad(E::KeystoreKeyUnavailable("x".into())).prospect(),
            SendProspect::Never
        );
    }

    /// THE LOG LEVEL FOLLOWS THE PROSPECT, on every platform entry point: a failure a retry can cure
    /// is warn, one no retry from this device can cure is error.
    #[test]
    fn the_join_failure_is_logged_at_the_level_its_prospect_names() {
        use mls_core::MlsError as E;
        use BackgroundJoinError as J;
        assert_eq!(J::Jni("x".into()).log_level(), log::Level::Warn);
        assert_eq!(
            J::Welcome(E::OpenMls("x".into())).log_level(),
            log::Level::Warn
        );
        assert_eq!(J::Welcome(E::InvalidData).log_level(), log::Level::Error);
        assert_eq!(J::KeyUnreadable("x".into()).log_level(), log::Level::Error);
    }

    /// A NOTE ALREADY THERE is not this call's to take back.
    #[test]
    fn a_note_already_written_is_not_inserted_again() {
        let _s = quiet_foreground();
        let dir = dir_holding("bgjoinagain", b"state");
        assert!(note_background_join(&dir, "g"));
        assert!(!note_background_join(&dir, "g"));
    }

    /// A WELCOME THAT DOES NOT INSTALL notes nothing: the ledger names joins, never attempts.
    #[test]
    fn a_welcome_that_does_not_install_notes_nothing() {
        let _s = quiet_foreground();
        let bob = MlsManager::load_or_create("bgjoinbad-bob", "dev-b", None).unwrap();
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(72)).unwrap();
        let state = bob.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("bgjoinbad", &state);

        let joined = process_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(72),
            "bgjoinbad-bob",
            "dev-b",
            &STANDARD.encode(b"not a welcome"),
            "",
        );

        assert!(
            matches!(joined, Err(BackgroundJoinError::Welcome(_))),
            "bytes that are not a Welcome are a refused Welcome: {joined:?}"
        );
        assert!(take_background_joins(&dir).unwrap().is_empty());
    }

    /// A NOTE THE PAGE'S OWN INSTALL MADE STALE is forgotten, so the next start takes nothing for it
    /// (review of #3777, P2-2); the other notes stay.
    #[test]
    fn a_note_the_page_installed_over_is_forgotten() {
        let _s = quiet_foreground();
        let dir = dir_holding("bgjoinforget", b"state");
        note_background_join(&dir, "stale");
        note_background_join(&dir, "kept");

        forget_background_join(&dir, "stale");
        forget_background_join(&dir, "never-noted");

        assert_eq!(
            take_background_joins(&dir).unwrap(),
            vec!["kept".to_string()]
        );
    }

    /// A FULL LEDGER names no further join (said at error), and keeps the ones it holds.
    #[test]
    fn a_full_background_join_ledger_keeps_what_it_holds() {
        let _s = quiet_foreground();
        let dir = dir_holding("bgjoinfull", b"state");
        for i in 0..BACKGROUND_JOINS_CAPACITY {
            note_background_join(&dir, &format!("g{i:04}"));
        }
        note_background_join(&dir, "one-too-many");

        let taken = take_background_joins(&dir).unwrap();
        assert_eq!(taken.len(), BACKGROUND_JOINS_CAPACITY);
        assert!(!taken.contains(&"one-too-many".to_string()));
    }

    /// A temp directory of its own, so the `mls.bin` each test writes is its own.
    /// `send_messages_background_with_key` writes `mls.bin` through `write_over_loaded_state`,
    /// which refuses while the PROCESS-global foreground guard is up - and other modules' tests
    /// raise it. So every test here that sends holds the shared serialiser and clears the guard,
    /// or it fails whenever a foreground test runs beside it.
    fn quiet_foreground() -> std::sync::MutexGuard<'static, ()> {
        let guard = crate::concurrency::test_support::serialise();
        crate::concurrency::mark_foreground_inactive();
        crate::concurrency::forget_live_manager_for_test();
        guard
    }

    /// The app opened and then backgrounded again: a foreground manager is loaded in this process,
    /// and the foreground guard has expired.
    fn warm_the_process(dir: &Path) {
        crate::concurrency::foreground_load_mls_bin(&dir.join("mls.bin")).unwrap();
        crate::concurrency::mark_foreground_inactive();
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-bg-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    /// Two real MLS clients in one group: `alice` is the sender under test, `bob` the peer whose
    /// successful decrypt is the only honest proof that the ratchet was used correctly.
    fn joined_pair(tag: &str) -> (MlsManager, MlsManager, String) {
        let group_id = format!("{tag}-group");
        let mut alice = MlsManager::load_or_create(&format!("{tag}-alice"), "dev-a", None)
            .expect("alice load_or_create");
        let mut bob = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-b", None)
            .expect("bob load_or_create");

        alice.create_group(group_id.clone()).expect("create_group");
        let kp = bob.generate_key_package().expect("bob key package");
        let (_commit, welcome, _added, _skipped) = alice
            .add_members_bulk(&group_id, &[&kp])
            .expect("add_members_bulk");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add commit");
        let tree = alice
            .export_ratchet_tree_for(&group_id)
            .expect("export ratchet tree");
        bob.process_welcome(welcome.as_deref().expect("welcome"), Some(&tree))
            .expect("bob process_welcome");

        (alice, bob, group_id)
    }

    fn entry(id: &str, group_id: &str, plaintext: &[u8]) -> OutboxEntry {
        OutboxEntry {
            id: id.to_string(),
            group_id: group_id.to_string(),
            proto: STANDARD.encode(plaintext),
        }
    }

    fn ciphertexts_of(value: &serde_json::Value) -> Vec<Vec<u8>> {
        value["results"]
            .as_array()
            .expect("results array")
            .iter()
            .filter(|r| r["ok"].as_bool() == Some(true))
            .map(|r| {
                STANDARD
                    .decode(r["ciphertext"].as_str().expect("ciphertext"))
                    .expect("base64 ciphertext")
            })
            .collect()
    }

    /// The whole contract of the batch drain, and in particular the WP-LOSS-1 half: the single save
    /// must cover EVERY ratchet advance the batch made. The proof is the 6th message - it is
    /// encrypted by a manager reloaded from the `mls.bin` the batch wrote, so if that file were
    /// behind by even one generation, bob would reject it as a consumed secret rather than decrypt
    /// it. A test that only checked the five would pass with a save that persisted just the first.
    #[test]
    fn one_load_and_one_save_cover_every_advance_in_the_batch() {
        let _fg = quiet_foreground();
        let (alice, mut bob, group_id) = joined_pair("batch");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(7)).expect("key");
        let state_bytes = alice.save_encrypted_with_key(&key).expect("encrypt state");
        let dir = dir_holding("batch", &state_bytes);

        let plaintexts: Vec<Vec<u8>> = (0..5).map(|i| format!("msg-{i}").into_bytes()).collect();
        let entries: Vec<OutboxEntry> = plaintexts
            .iter()
            .enumerate()
            .map(|(i, p)| entry(&format!("id-{i}"), &group_id, p))
            .collect();

        let out = send_messages_background_with_key(
            &dir,
            &state_bytes,
            &key_b64(7),
            "batch-alice",
            "dev-a",
            &entries,
            100,
        )
        .expect("batch send");

        let results = out["results"].as_array().expect("results");
        assert_eq!(results.len(), 5, "one result per entry, in order");
        for (i, r) in results.iter().enumerate() {
            assert_eq!(r["ok"].as_bool(), Some(true), "entry {i} must encrypt");
            assert_eq!(
                r["id"].as_str(),
                Some(format!("id-{i}").as_str()),
                "id echo"
            );
        }

        let frames = ciphertexts_of(&out);
        for (i, frame) in frames.iter().enumerate() {
            let plain = bob
                .process_incoming_message(&group_id, frame)
                .unwrap_or_else(|e| panic!("bob decrypt {i}: {e:?}"))
                .expect("application message");
            assert_authored(&plain, &plaintexts[i]);
        }

        // The saved state must be ahead of all five, not of the first.
        let saved = std::fs::read(dir.join("mls.bin")).expect("mls.bin written");
        let sixth = send_messages_background_with_key(
            &dir,
            &saved,
            &key_b64(7),
            "batch-alice",
            "dev-a",
            &[entry("id-5", &group_id, b"msg-5")],
            100,
        )
        .expect("send from the reloaded state");
        let plain = bob
            .process_incoming_message(&group_id, &ciphertexts_of(&sixth)[0])
            .expect("bob decrypt 6th - a rewound save would fail here")
            .expect("application message");
        assert_authored(&plain, b"msg-5");
    }

    /// One unjoined group must not strand the rest of the backlog: the failure is reported in its
    /// own result and the entries around it still encrypt and still decrypt in order.
    #[test]
    fn a_failing_entry_is_isolated_and_the_batch_continues() {
        let _fg = quiet_foreground();
        let (alice, mut bob, group_id) = joined_pair("isolate");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(9)).expect("key");
        let state_bytes = alice.save_encrypted_with_key(&key).expect("encrypt state");
        let dir = dir_holding("isolate", &state_bytes);

        let entries = vec![
            entry("ok-1", &group_id, b"first"),
            entry("bad", "a-group-this-device-never-joined", b"doomed"),
            entry("ok-2", &group_id, b"second"),
        ];

        let out = send_messages_background_with_key(
            &dir,
            &state_bytes,
            &key_b64(9),
            "isolate-alice",
            "dev-a",
            &entries,
            100,
        )
        .expect("batch send");

        let results = out["results"].as_array().expect("results");
        assert_eq!(results.len(), 3);
        assert_eq!(results[0]["ok"].as_bool(), Some(true));
        assert_eq!(results[1]["ok"].as_bool(), Some(false), "unjoined group");
        assert_eq!(results[2]["ok"].as_bool(), Some(true), "not aborted by it");
        assert!(results[1]["error"]
            .as_str()
            .expect("error string")
            .contains("GroupNotFound"));

        let frames = ciphertexts_of(&out);
        assert_eq!(frames.len(), 2);
        let first = bob
            .process_incoming_message(&group_id, &frames[0])
            .expect("decrypt first")
            .expect("application message");
        assert_authored(&first, b"first");
        let second = bob
            .process_incoming_message(&group_id, &frames[1])
            .expect("decrypt second")
            .expect("application message");
        assert_authored(&second, b"second");
    }

    /// A background send is AUTHORED: its plaintext is `body` followed by the author proof mls-core
    /// appended as field 14. These test bodies are not protobuf, so the body is matched by prefix and
    /// what follows it must be exactly one proof field.
    fn assert_authored(plain: &[u8], body: &[u8]) {
        assert!(plain.starts_with(body), "the body leads the plaintext");
        let trailer = &plain[body.len()..];
        assert!(
            matches!(
                mls_core::authorship::split_author_proof(trailer),
                Some((0, _))
            ),
            "exactly one author proof follows the body"
        );
    }

    /// THE OLD KEY NEVER COMES BACK. A drain loaded `mls.bin` under the key the PIN derived; the
    /// foreground then re-sealed it under the hardware-held key (or a new PIN's) and went to the
    /// background, so the foreground guard is down. The drain's write must be refused - it would put
    /// back a state the key now in the keystore does not open - and the re-sealed file must survive.
    #[test]
    fn a_drain_never_writes_over_a_state_re_sealed_since_it_loaded() {
        let _fg = quiet_foreground();
        let (alice, _bob, group_id) = joined_pair("reseal");
        let old_key = decode_base64_to_32_bytes(&key_b64(31)).expect("old key");
        let new_key = decode_base64_to_32_bytes(&key_b64(32)).expect("new key");
        let loaded = alice.save_encrypted_with_key(&old_key).expect("seal old");
        let dir = dir_holding("reseal", &loaded);
        let re_sealed = alice.save_encrypted_with_key(&new_key).expect("seal new");
        std::fs::write(dir.join("mls.bin"), &re_sealed).expect("foreground re-seal");

        let out = send_messages_background_with_key(
            &dir,
            &loaded,
            &key_b64(31),
            "reseal-alice",
            "dev-a",
            &[entry("id-0", &group_id, b"late")],
            100,
        );
        let refused = out.expect_err("the drain must not persist over a re-sealed state");
        // A refused write is a "later": the next drain loads the re-sealed state.
        assert_eq!(refused.prospect, SendProspect::NotYet);
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).expect("mls.bin"),
            re_sealed,
            "the state under the new key survives"
        );
    }

    /// A KEY THAT DOES NOT OPEN THE STATE IS NEVER: every later drain loads the same bytes with the
    /// same key, so the batch says so as a token and the drain stops retrying it.
    #[test]
    fn a_state_the_key_does_not_open_fails_the_batch_for_good() {
        let _fg = quiet_foreground();
        let (alice, _bob, group_id) = joined_pair("wrong-key");
        let sealed = alice
            .save_encrypted_with_key(&decode_base64_to_32_bytes(&key_b64(41)).expect("key"))
            .expect("seal");
        let dir = dir_holding("wrong-key", &sealed);
        let refused = send_messages_background_with_key(
            &dir,
            &sealed,
            &key_b64(42),
            "wrong-key-alice",
            "dev-a",
            &[entry("id-0", &group_id, b"x")],
            100,
        )
        .expect_err("another key opens nothing");
        assert_eq!(refused.prospect, SendProspect::Never);
        assert_eq!(refused.to_json()["prospect"], "never");
    }

    /// AN ENTRY FOR A GROUP THIS DEVICE DOES NOT HOLD IS NEVER, beside an entry that encrypts.
    #[test]
    fn an_entry_for_a_group_not_held_is_never_and_the_rest_goes() {
        let _fg = quiet_foreground();
        let (alice, _bob, group_id) = joined_pair("not-held");
        let sealed = alice
            .save_encrypted_with_key(&decode_base64_to_32_bytes(&key_b64(43)).expect("key"))
            .expect("seal");
        let dir = dir_holding("not-held", &sealed);
        let out = send_messages_background_with_key(
            &dir,
            &sealed,
            &key_b64(43),
            "not-held-alice",
            "dev-a",
            &[
                entry("id-0", "no-such-group", b"x"),
                entry("id-1", &group_id, b"y"),
            ],
            100,
        )
        .expect("the batch");
        let results = out["results"].as_array().expect("results");
        assert_eq!(results[0]["ok"], false);
        assert_eq!(results[0]["prospect"], "never");
        assert_eq!(results[1]["ok"], true);
    }

    #[test]
    fn a_malformed_proto_is_never() {
        let (mut alice, _bob, group_id) = joined_pair("malformed");
        let bad = OutboxEntry {
            id: "bad".into(),
            group_id,
            proto: "%%% not base64".into(),
        };
        let Err((prospect, _)) = encrypt_one(&mut alice, &bad) else {
            panic!("not a proto");
        };
        assert_eq!(prospect, SendProspect::Never);
    }

    #[test]
    fn an_empty_batch_writes_nothing_and_returns_no_results() {
        let _fg = quiet_foreground();
        let dir = temp_dir("empty");
        let _ = std::fs::remove_file(dir.join("mls.bin"));
        let out = send_messages_background_with_key(&dir, &[], &key_b64(3), "u", "d", &[], 100)
            .expect("empty batch");
        assert_eq!(out["results"].as_array().expect("results").len(), 0);
        assert!(
            !dir.join("mls.bin").exists(),
            "an empty drain must not touch mls.bin"
        );
    }

    /// A v2 seed frame minted by `minter` on `dev-a` and endorsed by its own leaf - the only kind of
    /// seed the push path mirrors since a v1 seed is refused (channel-encryption section 21.7).
    fn endorsed_seed_frame(
        minter: &MlsManager,
        minter_id: &str,
        session_id: &str,
        seed: &[u8; 32],
    ) -> Vec<u8> {
        use super::super::graine::{encode_endorsement_v2, seed_commitment, GraineEndorsementV2};
        use super::super::proto_fields::{build_graine_v2_app_message, GraineV2Fields};
        let signing_pk = [9u8; 32];
        let created_at = 1_700_000_000_000i64;
        let d = encode_endorsement_v2(&GraineEndorsementV2 {
            channel_id: "ch-salon",
            session_id,
            minter_user_id: minter_id,
            minter_device_id: "dev-a",
            signing_public_key: &signing_pk,
            seed_commitment: &seed_commitment(seed),
            created_at: created_at as u64,
        })
        .expect("descriptor");
        let endorsement = minter.sign_with_device_credential(&d).expect("sign");
        build_graine_v2_app_message(
            "ch-salon",
            session_id,
            seed,
            created_at,
            &GraineV2Fields {
                minter_user_id: minter_id,
                minter_device_id: "dev-a",
                signing_public_key: &signing_pk,
                endorsement: &endorsement,
            },
        )
    }

    /// THE DEFECT, OVER A REAL MLS FRAME AND NOT A HAND-BUILT BUFFER.
    ///
    /// A Graine seed reaches a killed phone as an ordinary silent push. Everything downstream -
    /// the Kotlin absorber, `graine_seeds.json`, `lookupGraineSeed`, the banner text - hangs off
    /// what THIS function answers, and it used to answer `plaintext-not-renderable`: the same
    /// sentence as a corrupt frame, so the seed was dropped and every message of that session
    /// showed the generic fallback until the app was next opened.
    ///
    /// The frame is encrypted by alice and opened by bob through the push path, so the parse runs
    /// on bytes that crossed the ratchet rather than on bytes a test wrote and read back.
    ///
    /// NOTHING HERE ASSERTS THAT `mls.bin` IS UNTOUCHED, because the signature already does: this
    /// function takes an immutable slice and no path, and has nowhere to write. The read-only
    /// invariant is enforced by the type, which is stronger than a test of it.
    #[test]
    fn a_graine_seed_survives_the_push_path_that_used_to_drop_it() {
        let _fg = quiet_foreground();
        let (alice, bob, group_id) = joined_pair("graine");
        let key = decode_base64_to_32_bytes(&key_b64(11)).expect("key");
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let dir = dir_holding("graine", &alice_state);

        let seed = [42u8; 32];
        let frame = endorsed_seed_frame(&alice, "graine-alice", "sess-abc", &seed);
        let out = send_messages_background_with_key(
            &dir,
            &alice_state,
            &key_b64(11),
            "graine-alice",
            "dev-a",
            &[entry("seed-1", &group_id, &frame)],
            100,
        )
        .expect("alice encrypts the seed frame");
        let ciphertext = &ciphertexts_of(&out)[0];

        // Bob opens it from his own encrypted state, exactly as the push path loads it.
        let bob_state = bob.save_encrypted_with_key(&key).expect("encrypt bob");
        let info = decrypt_push_message_with_key(
            &bob_state,
            &key_b64(11),
            "graine-bob",
            "dev-b",
            &PushFrame {
                group_id: &group_id,
                sender_id: "graine-alice",
                ciphertext,
            },
            PushLanguage::French,
        );

        assert_eq!(info["ok"], false, "key material must still ring nobody");
        assert_eq!(
            info["reason"], "graine-key-material",
            "the token the Kotlin absorber switches on"
        );
        let seeds = info["seeds"]
            .as_array()
            .expect("seeds travel with the reason");
        assert_eq!(seeds.len(), 1);
        assert_eq!(seeds[0]["channelId"], "ch-salon");
        assert_eq!(seeds[0]["sessionId"], "sess-abc");
        assert_eq!(seeds[0]["seedB64"], STANDARD.encode(seed));
        // Stamped with the account the state was opened for - Bob's, never the sender's - in the
        // spelling-proof label the mirror and the per-account wipe share.
        assert_eq!(
            seeds[0][crate::commands::push::SEED_WRITER_FIELD],
            crate::commands::mls_account_state::account_label("Graine-Bob")
        );
        assert_ne!(
            seeds[0][crate::commands::push::SEED_WRITER_FIELD],
            crate::commands::mls_account_state::account_label("graine-alice")
        );
    }

    /// Only a key-material answer is stamped: a message, a refusal or a control frame carries no
    /// seed, and gains no field.
    #[test]
    fn only_key_material_is_stamped_with_its_writer() {
        let message = serde_json::json!({ "ok": true, "body": "x" });
        assert_eq!(with_seed_writer(message.clone(), "bob"), message);
        let material = serde_json::json!({
            "ok": false, "reason": "graine-key-material", "seeds": [{ "sessionId": "s" }, 3]
        });
        let stamped = with_seed_writer(material, "bob");
        assert_eq!(
            stamped["seeds"][0]["account"],
            crate::commands::mls_account_state::account_label("bob")
        );
        assert_eq!(stamped["seeds"][1], 3, "a malformed seed is left as it is");
    }

    /// NOTIF-19, 2026-09-27: a seed sealed ONE COMMIT AHEAD of the device must come out of the
    /// catch-up as key material. It was decrypted there and then dropped for having no text, so a
    /// shut phone behind its community's key group never received the seed of any new session.
    #[test]
    fn a_graine_seed_sealed_one_commit_ahead_survives_the_catch_up() {
        let _fg = quiet_foreground();
        let (mut alice, bob, group_id) = joined_pair("graine-ahead");
        let key = decode_base64_to_32_bytes(&key_b64(13)).expect("key");
        let bob_behind = bob.save_encrypted_with_key(&key).expect("encrypt bob");

        // A newcomer joins: the commit bob's saved state has never seen.
        let carol = MlsManager::load_or_create("graine-ahead-carol", "dev-c", None)
            .expect("carol load_or_create");
        let kp = carol.generate_key_package().expect("carol key package");
        let (commit, _welcome, _added, _skipped) = alice
            .add_members_bulk(&group_id, &[&kp])
            .expect("add carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add commit");

        let seed = [7u8; 32];
        let frame = endorsed_seed_frame(&alice, "graine-ahead-alice", "sess-new", &seed);
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let out = send_messages_background_with_key(
            &dir_holding("graine-ahead", &alice_state),
            &alice_state,
            &key_b64(13),
            "graine-ahead-alice",
            "dev-a",
            &[entry("seed-ahead", &group_id, &frame)],
            100,
        )
        .expect("alice encrypts the seed frame");
        let ciphertext = &ciphertexts_of(&out)[0];

        // Without the commit the frame is out of reach, which is what makes this a catch-up case.
        let direct = decrypt_push_message_with_key(
            &bob_behind,
            &key_b64(13),
            "graine-ahead-bob",
            "dev-b",
            &PushFrame {
                group_id: &group_id,
                sender_id: "graine-ahead-alice",
                ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(direct["reason"], "mls-refused");
        // Read from the header, never learnt from an MLS refusal: the catch-up is owed, nothing failed.
        assert_eq!(direct["kind"], EPOCH_AHEAD_KIND);

        let info = decrypt_push_message_with_commits_with_key(
            &bob_behind,
            &key_b64(13),
            "graine-ahead-bob",
            "dev-b",
            &[commit],
            &PushFrame {
                group_id: &group_id,
                sender_id: "graine-ahead-alice",
                ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], false, "key material must still ring nobody");
        assert_eq!(info["reason"], "graine-key-material");
        let seeds = info["seeds"]
            .as_array()
            .expect("seeds travel with the reason");
        assert_eq!(seeds.len(), 1);
        assert_eq!(seeds[0]["sessionId"], "sess-new");
        assert_eq!(seeds[0]["seedB64"], STANDARD.encode(seed));
        // The catch-up path stamps its writer too: without it, every seed it yields would be
        // mirrored unattributed, out of reach of the account's wipe.
        assert_eq!(
            seeds[0][crate::commands::push::SEED_WRITER_FIELD],
            crate::commands::mls_account_state::account_label("graine-ahead-bob")
        );
    }

    /// Bob's state one commit behind alice, and a frame alice sealed at the epoch that commit made.
    fn frame_one_commit_ahead(tag: &str, seed: u8) -> (Vec<u8>, Vec<u8>, Vec<u8>, String) {
        let (mut alice, bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(seed)).expect("key");
        let bob_behind = bob.save_encrypted_with_key(&key).expect("encrypt bob");
        let carol = MlsManager::load_or_create(&format!("{tag}-carol"), "dev-c", None)
            .expect("carol load_or_create");
        let kp = carol.generate_key_package().expect("carol key package");
        let (commit, _welcome, _added, _skipped) = alice
            .add_members_bulk(&group_id, &[&kp])
            .expect("add carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add");
        let frame = alice
            .send_message(&group_id, b"ahead")
            .expect("alice sends");
        (bob_behind, commit, frame, group_id)
    }

    /// The header check answers only for a group this device is still IN: a removed device's
    /// frames are ahead by construction, and they are `Evicted` - refused for good, no catch-up -
    /// never `EpochAhead` (review of #3042).
    #[test]
    fn a_frame_ahead_for_a_group_this_device_was_evicted_from_is_refused_for_good() {
        let _fg = quiet_foreground();
        let (mut alice, mut bob, group_id) = joined_pair("evicted-ahead");
        let (remove, _info) = alice
            .remove_members_for_devices(&group_id, &["evicted-ahead-bob:dev-b"])
            .expect("remove bob");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge remove");
        bob.process_incoming_message(&group_id, &remove)
            .expect("bob applies his removal");
        assert!(!bob
            .is_group_active(&group_id)
            .expect("bob still holds the group"));
        // Alice moves on: another commit, then a frame at an epoch bob never reached.
        let carol = MlsManager::load_or_create("evicted-ahead-carol", "dev-c", None).unwrap();
        alice
            .add_members_bulk(&group_id, &[&carol.generate_key_package().unwrap()])
            .expect("add carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add");
        let frame = alice
            .send_message(&group_id, b"after")
            .expect("alice sends");
        assert!(
            MlsManager::parse_message_epoch(&frame).unwrap()
                > bob.get_epoch(&group_id).expect("bob epoch")
        );
        assert_eq!(bob.frame_epoch_ahead(&group_id, &frame), None);

        let key = decode_base64_to_32_bytes(&key_b64(61)).expect("key");
        let bob_state = bob.save_encrypted_with_key(&key).expect("encrypt bob");
        let out = decrypt_push_message_with_key(
            &bob_state,
            &key_b64(61),
            "evicted-ahead-bob",
            "dev-b",
            &PushFrame {
                group_id: &group_id,
                sender_id: "evicted-ahead-alice",
                ciphertext: &frame,
            },
            PushLanguage::French,
        );
        assert_eq!(out["reason"], "mls-refused-for-good", "{out}");
        assert_eq!(out["kind"], "Evicted", "{out}");
    }

    /// A gap the catch-up could NOT close (the commits it was handed do not reach the frame) is a
    /// defect, and keeps MLS's own classification and its ERROR - never the designed `EpochAhead`.
    #[test]
    fn a_gap_left_after_the_catch_up_keeps_its_mls_classification() {
        let _fg = quiet_foreground();
        let (bob_behind, commit, frame, group_id) = frame_one_commit_ahead("short-catchup", 62);
        let push = PushFrame {
            group_id: &group_id,
            sender_id: "short-catchup-alice",
            ciphertext: &frame,
        };
        let direct = decrypt_push_message_with_key(
            &bob_behind,
            &key_b64(62),
            "short-catchup-bob",
            "dev-b",
            &push,
            PushLanguage::French,
        );
        assert_eq!(direct["kind"], EPOCH_AHEAD_KIND, "{direct}");
        let short = decrypt_push_message_with_commits_with_key(
            &bob_behind,
            &key_b64(62),
            "short-catchup-bob",
            "dev-b",
            &[],
            &push,
            PushLanguage::French,
        );
        assert_eq!(short["reason"], "mls-refused", "{short}");
        assert_eq!(short["kind"], "EpochGap", "{short}");
        // And the commit the catch-up was owed does close it.
        let full = decrypt_push_message_with_commits_with_key(
            &bob_behind,
            &key_b64(62),
            "short-catchup-bob",
            "dev-b",
            &[commit],
            &push,
            PushLanguage::French,
        );
        // The frame decrypted (this test frame carries nothing to render), so MLS refused nothing.
        assert_eq!(full["reason"], "plaintext-not-renderable", "{full}");
        assert!(full.get("kind").is_none(), "{full}");
    }

    /// A COMMIT ahead of the stored state (a PublicMessage) is read from its header the same way.
    #[test]
    fn a_commit_ahead_of_the_stored_state_is_read_from_its_header() {
        let (mut alice, bob, group_id) = joined_pair("commit-ahead");
        let carol = MlsManager::load_or_create("commit-ahead-carol", "dev-c", None).unwrap();
        alice
            .add_members_bulk(&group_id, &[&carol.generate_key_package().unwrap()])
            .expect("add carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add carol");
        let dave = MlsManager::load_or_create("commit-ahead-dave", "dev-d", None).unwrap();
        let (second, _w, _a, _s) = alice
            .add_members_bulk(&group_id, &[&dave.generate_key_package().unwrap()])
            .expect("add dave");
        let held = bob.get_epoch(&group_id).expect("bob epoch");
        assert_eq!(
            bob.frame_epoch_ahead(&group_id, &second),
            Some((held + 1, held)),
            "a commit built on an epoch bob never reached"
        );
    }

    /// Alice seals `frame` for the group; bob's saved state is what the push path loads.
    fn alice_frame_for_bob(tag: &str, seed: u8, frame: &[u8]) -> (Vec<u8>, Vec<u8>, String) {
        // It sends, so it holds the serialiser like every sender here: without it, a parallel
        // `cargo test` failed it `foreground active` (2026-11-06).
        let _quiet = quiet_foreground();
        let (alice, bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(seed)).expect("key");
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let out = send_messages_background_with_key(
            &dir_holding(tag, &alice_state),
            &alice_state,
            &key_b64(seed),
            &format!("{tag}-alice"),
            "dev-a",
            &[entry("frame-1", &group_id, frame)],
            100,
        )
        .expect("alice encrypts");
        let ciphertext = ciphertexts_of(&out)[0].clone();
        let bob_state = bob.save_encrypted_with_key(&key).expect("encrypt bob");
        (bob_state, ciphertext, group_id)
    }

    /// WP-G2-1b, natively: a push whose `senderId` is not the sender MLS verified shows nothing of
    /// its text - the web refuses the same frame, and a banner must not say otherwise.
    #[test]
    fn a_push_naming_another_sender_is_refused() {
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let (bob_state, ciphertext, group_id) = alice_frame_for_bob("sender", 17, &frame);
        let open = |envelope: &str| {
            decrypt_push_message_with_key(
                &bob_state,
                &key_b64(17),
                "sender-bob",
                "dev-b",
                &PushFrame {
                    group_id: &group_id,
                    sender_id: envelope,
                    ciphertext: &ciphertext,
                },
                PushLanguage::French,
            )
        };

        assert_eq!(open("mallory")["reason"], "sender-mismatch");
        // The case of an id is not a disagreement: the web compares lowercased too.
        assert_eq!(open("SENDER-ALICE")["ok"], true);
    }

    /// A LEGACY BARE CREDENTIAL (`userId`, no device - builds before device identities) names its
    /// user: a push it signed is that user's, as it was before the canonical reader. A credential
    /// naming nobody (two separators) is still refused.
    #[test]
    fn a_push_from_a_bare_legacy_leaf_is_its_users() {
        let manager = MlsManager::load_or_create("me", "dev-m", None).expect("manager");
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let classify = |sender: &str, envelope: &str| {
            super::classify_verified(
                &manager,
                "group-legacy",
                envelope,
                mls_core::IncomingApplication {
                    plaintext: frame.clone(),
                    sender_identity: Some(sender.to_string()),
                    author: mls_core::authorship::AuthorVerdict::Unsigned,
                },
                PushLanguage::French,
            )
        };

        assert_eq!(classify("Legacy-User", "legacy-user")["ok"], true);
        assert_eq!(
            classify("legacy-user", "mallory")["reason"],
            "sender-mismatch"
        );
        assert_eq!(
            classify("legacy-user:a:b", "legacy-user")["reason"],
            "sender-mismatch"
        );
    }

    /// A frame whose generation the saved state already spent is refused FOR GOOD, and says so:
    /// the native callers skip the commit catch-up and the worker on that token, because no later
    /// epoch can read bytes refused at an epoch this device holds. An epoch gap keeps the old
    /// `mls-refused` - see `a_graine_seed_sealed_one_commit_ahead_survives_the_catch_up`.
    #[test]
    fn a_spent_generation_is_refused_for_good_and_not_handed_to_the_catch_up() {
        let _fg = quiet_foreground();
        let tag = "spent";
        let (alice, mut bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(19)).expect("key");
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let out = send_messages_background_with_key(
            &dir_holding(tag, &alice_state),
            &alice_state,
            &key_b64(19),
            &format!("{tag}-alice"),
            "dev-a",
            &[entry("frame-1", &group_id, &frame)],
            100,
        )
        .expect("alice encrypts");
        let ciphertext = ciphertexts_of(&out)[0].clone();

        // The foreground read it first: the generation is consumed in the state the push loads.
        bob.process_incoming_message(&group_id, &ciphertext)
            .expect("bob reads it in the foreground")
            .expect("application message");
        let bob_state = bob.save_encrypted_with_key(&key).expect("encrypt bob");

        let info = decrypt_push_message_with_key(
            &bob_state,
            &key_b64(19),
            &format!("{tag}-bob"),
            "dev-b",
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], false);
        assert_eq!(info["reason"], "mls-refused-for-good");
        assert_eq!(info["kind"], "SecretReuse");
    }

    /// A MESSAGE'S ANSWER NAMES WHO THE TREE HOLDS AT ITS EPOCH - the members an unnamed group's
    /// push is titled by (`unnamed_group_label.rs`). Through the catch-up, so a member added while
    /// the app was dead is in it: the next banner follows the tree, as the app's list does.
    #[test]
    fn a_message_answer_names_the_current_tree_after_the_catch_up() {
        let _fg = quiet_foreground();
        let tag = "treemembers";
        let (mut alice, bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(79)).expect("key");
        let bob_behind = bob.save_encrypted_with_key(&key).expect("encrypt bob");

        let carol = MlsManager::load_or_create(&format!("{tag}-carol"), "dev-c", None)
            .expect("carol load_or_create");
        let kp = carol.generate_key_package().expect("carol key package");
        let (commit, _welcome, _added, _skipped) = alice
            .add_members_bulk(&group_id, &[&kp])
            .expect("add carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add commit");
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let out = send_messages_background_with_key(
            &dir_holding(tag, &alice_state),
            &alice_state,
            &key_b64(79),
            &format!("{tag}-alice"),
            "dev-a",
            &[entry("frame-1", &group_id, &frame)],
            100,
        )
        .expect("alice encrypts");
        let ciphertext = ciphertexts_of(&out)[0].clone();

        let info = decrypt_push_message_with_commits_with_key(
            &bob_behind,
            &key_b64(79),
            &format!("{tag}-bob"),
            "dev-b",
            &[commit],
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], true, "{info}");
        assert_eq!(
            info["treeMembers"],
            serde_json::json!([
                format!("{tag}-alice"),
                format!("{tag}-bob"),
                format!("{tag}-carol")
            ])
        );
    }

    /// Alice's text frame, encrypted from `alice`'s current state (the peer's push).
    fn alice_text_frame(tag: &str, alice: &MlsManager, seed: u8, group_id: &str) -> Vec<u8> {
        let key = decode_base64_to_32_bytes(&key_b64(seed)).expect("key");
        let state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let out = send_messages_background_with_key(
            &dir_holding(tag, &state),
            &state,
            &key_b64(seed),
            &format!("{tag}-alice"),
            "dev-a",
            &[entry("frame-1", group_id, &frame)],
            100,
        )
        .expect("alice encrypts");
        ciphertexts_of(&out)[0].clone()
    }

    /// THE DEFECT READ ON PROD, 1.12.2: bob's process ended with his own commit staged and already
    /// accepted by the server; the peer's next frame, sealed at the epoch that commit creates, then
    /// pushed. The replay of the server's log offered bob his own commit, `process_message` refused
    /// it, the replay stopped, and the frame came back `mls-refused` kind `EpochGap` (an epoch
    /// gap) - the generic notification. The log settles the stage instead.
    #[test]
    fn a_staged_own_commit_the_log_holds_is_settled_before_the_frame() {
        let _fg = quiet_foreground();
        let tag = "stagedown";
        let (mut alice, mut bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(81)).expect("key");
        let sent = bob
            .stage_self_update_recorded(&group_id, b"intent".to_vec())
            .expect("bob stages");
        let bob_staged = bob.save_encrypted_with_key(&key).expect("encrypt bob");
        alice
            .process_incoming_message(&group_id, &sent.commit)
            .expect("the group takes bob's commit");
        let ciphertext = alice_text_frame(tag, &alice, 81, &group_id);

        let info = decrypt_push_message_with_commits_with_key(
            &bob_staged,
            &key_b64(81),
            &format!("{tag}-bob"),
            "dev-b",
            std::slice::from_ref(&sent.commit),
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], true, "{info}");
    }

    /// Kills the mutation "match on the record alone, not the bytes": a recorded stage at the right
    /// epoch must NOT merge when the logged commit's bytes are another device's.
    ///
    /// The other half of the same stage: the commit that holds the epoch is ANOTHER device's, and
    /// ours lost the race. Applying it retires our stage, and the frame at the next epoch reads.
    #[test]
    fn a_staged_own_commit_that_lost_the_epoch_gives_way_to_the_logged_one() {
        let _fg = quiet_foreground();
        let tag = "stagedlost";
        let (mut alice, mut bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(82)).expect("key");
        bob.stage_self_update_recorded(&group_id, b"intent".to_vec())
            .expect("bob stages");
        let bob_staged = bob.save_encrypted_with_key(&key).expect("encrypt bob");
        let (winner, _base) = alice.stage_self_update(&group_id).expect("alice stages");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("alice merges");
        let ciphertext = alice_text_frame(tag, &alice, 82, &group_id);

        let info = decrypt_push_message_with_commits_with_key(
            &bob_staged,
            &key_b64(82),
            &format!("{tag}-bob"),
            "dev-b",
            &[winner],
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], true, "{info}");
    }

    /// The tree a push is titled by is the group's CURRENT one, not the one the message was sent
    /// at: alice sends at epoch E, THEN adds carol (E -> E+1); bob, still at E, catches up with that
    /// commit before decrypting. The message stays readable (MLS keeps past-epoch secrets) and
    /// `treeMembers` names carol - who is in the group now, which is what the app's list shows.
    #[test]
    fn a_commit_past_the_message_s_epoch_is_in_the_tree_it_answers() {
        let _fg = quiet_foreground();
        let tag = "treeafter";
        let (mut alice, bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(80)).expect("key");
        let bob_behind = bob.save_encrypted_with_key(&key).expect("encrypt bob");

        // The message, at epoch E: sent from alice's state BEFORE the add.
        let alice_at_e = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let out = send_messages_background_with_key(
            &dir_holding(tag, &alice_at_e),
            &alice_at_e,
            &key_b64(80),
            &format!("{tag}-alice"),
            "dev-a",
            &[entry("frame-1", &group_id, &frame)],
            100,
        )
        .expect("alice encrypts");
        let ciphertext = ciphertexts_of(&out)[0].clone();

        // Then the add, E -> E+1.
        let carol = MlsManager::load_or_create(&format!("{tag}-carol"), "dev-c", None)
            .expect("carol load_or_create");
        let kp = carol.generate_key_package().expect("carol key package");
        let (commit, _welcome, _added, _skipped) = alice
            .add_members_bulk(&group_id, &[&kp])
            .expect("add carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add commit");

        let info = decrypt_push_message_with_commits_with_key(
            &bob_behind,
            &key_b64(80),
            &format!("{tag}-bob"),
            "dev-b",
            &[commit],
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], true, "{info}");
        assert_eq!(
            info["treeMembers"],
            serde_json::json!([
                format!("{tag}-alice"),
                format!("{tag}-bob"),
                format!("{tag}-carol")
            ]),
            "the current tree, after the catch-up - not the epoch the message was sent at"
        );
    }

    /// A REMOVAL THROUGH THE DECRYPT PATH: carol is in the group bob saved, alice removes her while
    /// bob's app is dead and then sends; bob's push catches up with the removal commit and the tree
    /// it answers no longer holds carol - so the banner stops naming her.
    #[test]
    fn a_member_removed_while_the_app_was_dead_leaves_the_tree_the_push_answers() {
        let _fg = quiet_foreground();
        let tag = "treeremoved";
        let (mut alice, mut bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(81)).expect("key");

        let carol = MlsManager::load_or_create(&format!("{tag}-carol"), "dev-c", None)
            .expect("carol load_or_create");
        let kp = carol.generate_key_package().expect("carol key package");
        let (add, _welcome, _added, _skipped) = alice
            .add_members_bulk(&group_id, &[&kp])
            .expect("add carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge add commit");
        // Bob's app was alive for the add: the state he saved holds carol.
        bob.process_incoming_message(&group_id, &add)
            .expect("bob applies the add");
        let bob_saved = bob.save_encrypted_with_key(&key).expect("encrypt bob");

        let carol_id = format!("{tag}-carol");
        let (remove, _group_info) = alice
            .remove_members_for_users(&group_id, &[carol_id.as_str()])
            .expect("remove carol");
        alice
            .merge_pending_commit_for(&group_id)
            .expect("merge remove commit");
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let out = send_messages_background_with_key(
            &dir_holding(tag, &alice_state),
            &alice_state,
            &key_b64(81),
            &format!("{tag}-alice"),
            "dev-a",
            &[entry("frame-1", &group_id, &frame)],
            100,
        )
        .expect("alice encrypts");
        let ciphertext = ciphertexts_of(&out)[0].clone();

        let info = decrypt_push_message_with_commits_with_key(
            &bob_saved,
            &key_b64(81),
            &format!("{tag}-bob"),
            "dev-b",
            &[remove],
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], true, "{info}");
        assert_eq!(
            info["treeMembers"],
            serde_json::json!([format!("{tag}-alice"), format!("{tag}-bob")]),
            "carol, removed by the caught-up commit, is not in the tree the push answers"
        );
    }

    /// A tree that cannot be read is SAID, never answered as an empty member list: the answer
    /// carries `treeMembersError` and no `treeMembers`, so the native caller logs an error and
    /// keeps the generic title rather than drawing a label from nobody.
    #[test]
    fn an_unreadable_tree_answers_tree_members_error() {
        let _fg = quiet_foreground();
        let manager = MlsManager::load_or_create("treeerror-bob", "dev-b", None).expect("bob");
        let mut out = serde_json::json!({ "ok": true });
        with_tree_members(&mut out, &manager, "a-group-bob-does-not-hold");
        assert!(out.get("treeMembers").is_none(), "{out}");
        assert!(
            out["treeMembersError"]
                .as_str()
                .is_some_and(|e| !e.is_empty()),
            "{out}"
        );
    }

    /// THE ADMISSION RULE IS DISARMED ON THE PUSH PATH TOO (owner, 2026-10-31): an external commit
    /// by a user holding no leaf is applied like any control frame. The group was closed by a dev
    /// build and SAVED that way, which is the state such a phone actually holds - and the push path
    /// LOADS it, so the load drops the `closed` leftover (review of #2817) and the group is judged
    /// unclassified. That a refusal never reaches the push path even IN MEMORY is pinned by
    /// `mls-core/tests/admission_policy.rs`, which keeps the state live.
    #[test]
    fn an_uninvited_external_commit_in_a_group_a_dev_build_closed_is_applied_after_the_load() {
        let _fg = quiet_foreground();
        let tag = "uninvited";
        let (mut alice, _bob, group_id) = joined_pair(tag);
        alice.set_admission_policy(&group_id, mls_core::AdmissionPolicy::Closed);
        let key = decode_base64_to_32_bytes(&key_b64(23)).expect("key");
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let mut stranger = MlsManager::load_or_create(&format!("{tag}-stranger"), "dev-s", None)
            .expect("stranger");
        let group_info = alice.export_group_info(&group_id).expect("group info");
        let (_gid, commit) = stranger
            .join_by_external_commit(&group_info)
            .expect("external commit");

        let info = decrypt_push_message_with_key(
            &alice_state,
            &key_b64(23),
            &format!("{tag}-alice"),
            "dev-a",
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-stranger"),
                ciphertext: &commit,
            },
            PushLanguage::French,
        );
        assert_ne!(info["reason"], "mls-refused-for-good");
        assert_eq!(
            info["reason"], "control-frame",
            "the commit is applied: {info}"
        );
    }

    /// A NEW v1 seed never reaches the mirror (channel-encryption section 21.7): the frame still
    /// reads as key material, so it rings nobody, but it carries no seed for Kotlin to store.
    #[test]
    fn a_v1_seed_is_refused_by_the_push_path() {
        let frame = super::super::proto_fields::build_graine_app_message(
            "ch-salon",
            "sess-v1",
            &[5u8; 32],
            1_700_000_000_000,
        );
        let (bob_state, ciphertext, group_id) = alice_frame_for_bob("v1-refused", 18, &frame);
        let info = decrypt_push_message_with_key(
            &bob_state,
            &key_b64(18),
            "v1-refused-bob",
            "dev-b",
            &PushFrame {
                group_id: &group_id,
                sender_id: "v1-refused-alice",
                ciphertext: &ciphertext,
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], false, "key material must still ring nobody");
        assert_eq!(info["reason"], "graine-key-material");
        assert_eq!(info["seeds"].as_array().expect("seeds").len(), 0);
        // Named for the native callers, whose logs are the only ones a killed app keeps.
        assert_eq!(info["v1Refused"], serde_json::json!(["sess-v1"]));
    }

    /// A v2 seed reaches the mirror only once its minter's leaf endorses it (channel-encryption
    /// section 21.5): forged, or minted by a device the tree does not hold, it waits for the app.
    #[test]
    fn a_v2_seed_is_kept_only_when_the_tree_endorses_it() {
        let _fg = quiet_foreground();
        use super::super::graine::{encode_endorsement_v2, seed_commitment, GraineEndorsementV2};
        use super::super::proto_fields::{build_graine_v2_app_message, GraineV2Fields};

        let tag = "endorse";
        let seed = [3u8; 32];
        let signing_pk = [9u8; 32];
        let created_at = 1_700_000_000_000i64;
        // Each case seals its own frame, so each gets its own group and its own endorsement.
        let case = |n: u8, device: &'static str, sign: &dyn Fn(&MlsManager, &[u8]) -> Vec<u8>| {
            let (alice, bob, group_id) = joined_pair(&format!("{tag}-{n}"));
            let alice_id = format!("{tag}-{n}-alice");
            let d = encode_endorsement_v2(&GraineEndorsementV2 {
                channel_id: "ch-salon",
                session_id: "sess-v2",
                minter_user_id: &alice_id,
                minter_device_id: device,
                signing_public_key: &signing_pk,
                seed_commitment: &seed_commitment(&seed),
                created_at: created_at as u64,
            })
            .expect("descriptor");
            let endorsement = sign(if n == 2 { &bob } else { &alice }, &d);
            let frame = build_graine_v2_app_message(
                "ch-salon",
                "sess-v2",
                &seed,
                created_at,
                &GraineV2Fields {
                    minter_user_id: &alice_id,
                    minter_device_id: device,
                    signing_public_key: &signing_pk,
                    endorsement: &endorsement,
                },
            );
            let key = decode_base64_to_32_bytes(&key_b64(20 + n)).expect("key");
            let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
            let out = send_messages_background_with_key(
                &dir_holding(&format!("{tag}-{n}"), &alice_state),
                &alice_state,
                &key_b64(20 + n),
                &alice_id,
                "dev-a",
                &[entry("seed", &group_id, &frame)],
                100,
            )
            .expect("alice encrypts");
            let bob_state = bob.save_encrypted_with_key(&key).expect("encrypt bob");
            let info = decrypt_push_message_with_key(
                &bob_state,
                &key_b64(20 + n),
                &format!("{tag}-{n}-bob"),
                "dev-b",
                &PushFrame {
                    group_id: &group_id,
                    sender_id: &alice_id,
                    ciphertext: &ciphertexts_of(&out)[0],
                },
                PushLanguage::French,
            );
            assert_eq!(info["reason"], "graine-key-material");
            info["seeds"].as_array().expect("seeds").len()
        };
        let by_device = |m: &MlsManager, d: &[u8]| m.sign_with_device_credential(d).expect("sign");

        assert_eq!(
            case(1, "dev-a", &by_device),
            1,
            "endorsed by alice's own leaf"
        );
        assert_eq!(
            case(2, "dev-a", &by_device),
            0,
            "bob signed an endorsement claiming alice"
        );
        assert_eq!(
            case(3, "dev-gone", &by_device),
            0,
            "a device the tree does not hold"
        );
    }

    /// The FFI contract is a string on both platforms and nothing type-checks it, so pin the shape
    /// the Kotlin and ObjC drains actually build.
    #[test]
    fn the_platform_entry_shape_parses() {
        let entries = parse_outbox_entries_json(
            r#"[{"id":"a","groupId":"g1","proto":"AAEC"},{"id":"b","groupId":"g2","proto":""}]"#,
        )
        .expect("parse");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "a");
        assert_eq!(entries[0].group_id, "g1");
        assert_eq!(entries[1].group_id, "g2");

        assert!(parse_outbox_entries_json("not json").is_err());
        assert!(
            parse_outbox_entries_json(r#"[{"groupId":"g"}]"#).is_err(),
            "a missing proto is a malformed entry, not an empty one"
        );
    }

    // --- The background Welcome: staged in mls.bin, settled by whoever answers first --------------

    /// A shut phone (`alice`) in a group that moved on without it: `bob` admitted `dave`, so the
    /// group is one epoch past alice's `mls.bin`. Returns alice's stale sealed state, the commit that
    /// moved the group, the key package of a NEW DEVICE of bob (`dev-c`, asking for a Welcome) and
    /// the group id.
    fn shut_phone_behind_its_group(
        tag: &str,
        key_seed: u8,
    ) -> (Vec<u8>, MlsManager, Vec<u8>, String, String) {
        let (alice, mut bob, gid) = joined_pair(tag);
        let carol = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-c", None).unwrap();
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(key_seed)).expect("key");
        let stale = alice.save_encrypted_with_key(&key).expect("seal alice");
        let dave = MlsManager::load_or_create(&format!("{tag}-dave"), "dev-d", None).unwrap();
        let (moved, _) = bob
            .add_member(&gid, &dave.generate_key_package().unwrap())
            .expect("bob adds dave");
        bob.merge_pending_commit_for(&gid).expect("bob merges");
        let kp = STANDARD.encode(carol.generate_key_package().unwrap());
        (stale, bob, moved, kp, gid)
    }

    /// A data directory holding `state` as its `mls.bin`, as the phone's would.
    fn dir_holding(name: &str, state: &[u8]) -> std::path::PathBuf {
        let dir = temp_dir(name);
        for entry in std::fs::read_dir(&dir).expect("read temp dir").flatten() {
            let _ = std::fs::remove_file(entry.path());
        }
        std::fs::write(dir.join("mls.bin"), state).expect("write mls.bin");
        dir
    }

    /// Alice in a group with bob, her sealed state in a directory of its own, and ANOTHER DEVICE of
    /// bob (`dev-c`, named `carol` below for the device asking) with the key package it asks to be
    /// added with: a further device of a member, which the push adds (the gate is on the user).
    fn holder_and_newcomer(
        tag: &str,
        seed: u8,
    ) -> (std::path::PathBuf, Vec<u8>, MlsManager, String, String) {
        let (alice, _bob, gid) = joined_pair(tag);
        let carol = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-c", None).unwrap();
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(seed)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding(tag, &state);
        let kp = STANDARD.encode(carol.generate_key_package().unwrap());
        (dir, state, carol, kp, gid)
    }

    /// The background prepare, as the FCM service calls it, for `{tag}-bob:dev-c`.
    fn prepare(
        dir: &Path,
        state: &[u8],
        seed: u8,
        tag: &str,
        gid: &str,
        kp: &str,
    ) -> serde_json::Value {
        prepare_welcome_background_with_key(
            dir,
            state,
            &key_b64(seed),
            &format!("{tag}-alice"),
            "dev-a",
            &WelcomeRequest {
                group_id: gid,
                requester: &format!("{tag}-bob:dev-c"),
                key_package_b64: kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        )
    }

    /// The background settlement of `prepared`, from the `mls.bin` on disk NOW - what the FCM
    /// service loads under the state lock once the answer is read.
    fn settle(
        dir: &Path,
        seed: u8,
        tag: &str,
        gid: &str,
        prepared: &serde_json::Value,
        answer: WelcomeAnswer<'_>,
    ) -> serde_json::Value {
        let on_disk = std::fs::read(dir.join("mls.bin")).unwrap();
        settle_from(dir, &on_disk, seed, tag, gid, prepared, answer)
    }

    fn settle_from(
        dir: &Path,
        loaded: &[u8],
        seed: u8,
        tag: &str,
        gid: &str,
        prepared: &serde_json::Value,
        answer: WelcomeAnswer<'_>,
    ) -> serde_json::Value {
        settle_background_welcome(
            dir,
            loaded,
            &key_b64(seed),
            &format!("{tag}-alice"),
            "dev-a",
            &StagedWelcome {
                group_id: gid,
                commit_b64: prepared["commit"].as_str().unwrap(),
                base_epoch: prepared["baseEpoch"].as_u64().unwrap(),
            },
            answer,
        )
    }

    /// The `mls.bin` on disk, loaded as `{tag}-alice` - what the foreground's next load reads.
    fn on_disk(dir: &Path, tag: &str, seed: u8) -> MlsManager {
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(seed)).unwrap();
        MlsManager::load_with_key(
            &format!("{tag}-alice"),
            "dev-a",
            Some(std::fs::read(dir.join("mls.bin")).unwrap()),
            &key,
        )
        .unwrap()
    }

    fn b64(v: &serde_json::Value, field: &str) -> Vec<u8> {
        STANDARD.decode(v[field].as_str().unwrap()).unwrap()
    }

    /// THE STAGE IS IN `mls.bin`, WITH ITS SUBMISSION, BEFORE THE COMMIT LEAVES. Whoever loads the
    /// file next finds a pending commit at the base epoch and the record the foreground settles it
    /// from - the commit and the Welcome byte for byte as submitted, and the intent naming carol.
    #[test]
    fn a_prepared_add_is_staged_in_mls_bin_with_its_submission() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("stage", 60);

        let prepared = prepare(&dir, &state, 60, "stage", &gid, &kp);

        assert_eq!(prepared["ok"], true, "prepared: {prepared}");
        let back = on_disk(&dir, "stage", 60);
        assert_eq!(back.get_epoch(&gid).unwrap(), 1, "staged, not merged");
        assert_eq!(back.groups_with_pending_commit(), vec![gid.clone()]);
        let mls_core::pending_submission::PendingSubmissionRead::Recorded(record) =
            back.pending_submission(&gid)
        else {
            panic!("no submission recorded beside the stage");
        };
        assert_eq!(record.commit, b64(&prepared, "commit"));
        assert_eq!(record.welcome, b64(&prepared, "welcome"));
        assert_eq!(record.base_epoch, 1);
        assert_eq!(record.added_indices, vec![0]);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&record.intent).unwrap(),
            serde_json::json!({
                "groupId": gid,
                "self": "stage-alice:dev-a",
                "excludeDeviceIds": ["stage-bob:dev-c"],
                "keyPackageDevices": ["dev-c"],
            })
        );
    }

    /// A WARM PROCESS STAGES NOTHING AND SENDS NOTHING: its live manager would persist over the
    /// stage at its next resume or checkpoint while the server holds the commit. The refusal is the
    /// `warm-process` token, and `mls.bin` and the stages ledger are untouched.
    #[test]
    fn a_warm_process_stages_no_welcome() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("warmprep", 67);
        warm_the_process(&dir);

        let answer = prepare(&dir, &state, 67, "warmprep", &gid, &kp);
        crate::concurrency::forget_live_manager_for_test();

        assert_eq!(answer["ok"], false, "{answer}");
        assert_eq!(answer["reason"], "warm-process");
        assert!(answer.get("commit").is_none(), "nothing to send");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
        assert!(!dir.join(BACKGROUND_STAGES_FILE).exists());
    }

    /// A MANAGER LOADED BETWEEN THE PREPARE'S EARLY CHECK AND ITS WRITE: the compare-and-swap is the
    /// proof, so the write is refused as `warm-process`, the ledger note never runs, and `mls.bin` is
    /// untouched.
    #[test]
    fn a_manager_loaded_before_the_stage_write_refuses_it_as_warm_process() {
        let _s = quiet_foreground();
        let (dir, state, _carol, _kp, _gid) = holder_and_newcomer("warmcas", 69);
        warm_the_process(&dir);
        let mut noted = false;

        let written = write_stage(&dir, &state, b"staged state", || noted = true);
        crate::concurrency::forget_live_manager_for_test();

        assert_eq!(written, Err("warm-process"));
        assert!(!noted, "the ledger note runs only after a write");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
        assert!(!dir.join(BACKGROUND_STAGES_FILE).exists());

        // The same write in a cold process lands, and notes.
        let written = write_stage(&dir, &state, b"staged state", || noted = true);
        assert_eq!(written, Ok(()));
        assert!(noted);
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"staged state");
    }

    /// A PROCESS WARMED INSIDE THE ROUND TRIP: the stage was written cold, then the app opened and
    /// loaded it. The settle is refused (`left-to-foreground`) and writes nothing - the loaded state
    /// holds the stage and settles it itself - and the ledger keeps the stage for its report.
    #[test]
    fn a_process_warmed_inside_the_round_trip_leaves_the_settle_to_the_foreground() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("warmsettle", 68);
        let prepared = prepare(&dir, &state, 68, "warmsettle", &gid, &kp);
        assert_eq!(prepared["ok"], true, "{prepared}");
        let staged = std::fs::read(dir.join("mls.bin")).unwrap();
        warm_the_process(&dir);

        let settled = settle(
            &dir,
            68,
            "warmsettle",
            &gid,
            &prepared,
            WelcomeAnswer::Accepted,
        );
        crate::concurrency::forget_live_manager_for_test();

        assert_eq!(settled["reason"], "left-to-foreground", "{settled}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), staged);
        let ledger: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(BACKGROUND_STAGES_FILE)).unwrap())
                .unwrap();
        assert_eq!(ledger[&gid]["baseEpoch"], 1, "{ledger}");
    }

    /// A SETTLE FORGETS ITS OWN STAGE ONLY: an entry naming another commit of the same group is a
    /// later stage, still owed its report.
    #[test]
    fn a_settle_forgets_only_its_own_stage() {
        let _s = quiet_foreground();
        let dir = dir_holding("forget-own", b"x");
        let gid = "g-forget-own";
        crate::commands::storage::with_json_ledger(&dir, BACKGROUND_STAGES_FILE, |map| {
            map.insert(
                gid.to_string(),
                serde_json::json!({ "baseEpoch": 2, "commit": stage_digest(b"later") }),
            );
            ((), true)
        })
        .unwrap();

        forget_stage(&dir, gid, b"earlier");
        let kept: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(BACKGROUND_STAGES_FILE)).unwrap())
                .unwrap();
        assert_eq!(kept[gid]["baseEpoch"], 2, "a later stage is kept: {kept}");

        forget_stage(&dir, gid, b"later");
        let gone: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(BACKGROUND_STAGES_FILE)).unwrap())
                .unwrap();
        assert!(
            gone.get(gid).is_none(),
            "its own stage is forgotten: {gone}"
        );
    }

    /// The intent is the client's `CommitIntent`, and this fixture is read by BOTH sides: here it
    /// must be what the background writes, and in `commitSubmission.test.ts` what the foreground's
    /// settle reads into the submission it resubmits.
    #[test]
    fn the_recorded_intent_is_the_shared_fixture() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/lib/mls-client/test/fixtures/background-welcome-intent.json"
        ))
        .unwrap();
        let written: serde_json::Value = serde_json::from_slice(&background_welcome_intent(
            "g-fixture",
            "alice:dev-a",
            "carol:dev-c",
        ))
        .unwrap();
        assert_eq!(written, fixture);
    }

    /// The accepted half: the stage is merged, the newcomer joins the state that was written, and
    /// a SECOND copy of the Welcome - the foreground's settle sends one too when it merges a stage
    /// the background could not - leaves the newcomer's group as it was.
    #[test]
    fn an_accepted_add_is_merged_and_a_second_welcome_changes_nothing() {
        let _s = quiet_foreground();
        let (dir, state, mut carol, kp, gid) = holder_and_newcomer("accepted", 42);
        let prepared = prepare(&dir, &state, 42, "accepted", &gid, &kp);
        assert_eq!(prepared["ok"], true, "prepared: {prepared}");

        let settled = settle(
            &dir,
            42,
            "accepted",
            &gid,
            &prepared,
            WelcomeAnswer::Accepted,
        );

        assert_eq!(settled["settled"], "merged", "settled: {settled}");
        let mut back = on_disk(&dir, "accepted", 42);
        assert_eq!(back.get_epoch(&gid).unwrap(), 2, "the add is merged");
        assert!(back.groups_with_pending_commit().is_empty());
        let welcome = b64(&prepared, "welcome");
        let tree = b64(&prepared, "ratchetTree");
        carol
            .process_welcome(&welcome, Some(&tree))
            .expect("carol joins");
        assert!(
            carol.process_welcome(&welcome, Some(&tree)).is_err(),
            "the second copy is refused"
        );
        let hello = back.send_message(&gid, b"welcome carol").unwrap();
        assert_eq!(
            carol.process_incoming_message(&gid, &hello).unwrap(),
            Some(b"welcome carol".to_vec()),
            "the written state and the newcomer's are one epoch, the second copy notwithstanding"
        );
        assert_eq!(
            settle(
                &dir,
                42,
                "accepted",
                &gid,
                &prepared,
                WelcomeAnswer::Accepted
            )["reason"],
            "already-settled",
            "a second settlement finds the epoch the add created"
        );
    }

    /// THE DEFECT READ ON THE MI 9T, 2026-10-22: a phone answering from its old epoch must not keep
    /// an add the gate refused. The refusal CLEARS the stage, and the phone follows its group.
    #[test]
    fn a_refused_background_welcome_leaves_mls_bin_able_to_follow_its_group() {
        let _s = quiet_foreground();
        let (stale, mut bob, moved, kp, gid) = shut_phone_behind_its_group("refused", 41);
        let dir = dir_holding("refused", &stale);
        let prepared = prepare(&dir, &stale, 41, "refused", &gid, &kp);
        assert_eq!(prepared["ok"], true, "prepared: {prepared}");
        assert_eq!(prepared["baseEpoch"], 1, "built on the stale base");

        let settled = settle(
            &dir,
            41,
            "refused",
            &gid,
            &prepared,
            WelcomeAnswer::Refused(RefusalMemo::Stale {
                base_epoch: 1,
                server_epoch: 2,
            }),
        );

        assert_eq!(settled["settled"], "cleared", "settled: {settled}");
        let mut back = on_disk(&dir, "refused", 41);
        assert!(
            back.groups_with_pending_commit().is_empty(),
            "the stage is cleared"
        );
        back.process_incoming_message(&gid, &moved)
            .expect("the group's commit applies");
        let next = bob.send_message(&gid, b"after").unwrap();
        assert_eq!(
            back.process_incoming_message(&gid, &next)
                .expect("the phone reads the group's next message"),
            Some(b"after".to_vec())
        );
    }

    /// NO ANSWER, AND THE FOREGROUND SETTLES IT. The background read nothing (a transport failure),
    /// so it calls nothing, and the answer that arrives later finds the foreground running: it
    /// writes nothing either. The foreground's load finds the stage and its record, resubmits the
    /// same commit, is answered `duplicate`, and merges - the newcomer, who joined from the
    /// route's Welcome, reads it.
    #[test]
    fn a_stage_the_background_never_settled_is_settled_by_the_foreground() {
        let _s = crate::concurrency::test_support::serialise();
        crate::concurrency::mark_foreground_inactive();
        let (dir, state, mut carol, kp, gid) = holder_and_newcomer("nosettle", 61);
        let prepared = prepare(&dir, &state, 61, "nosettle", &gid, &kp);
        assert_eq!(prepared["ok"], true, "prepared: {prepared}");
        let staged = std::fs::read(dir.join("mls.bin")).unwrap();

        // The user opens the app inside the round trip.
        crate::concurrency::mark_foreground_active();
        let late = settle(
            &dir,
            61,
            "nosettle",
            &gid,
            &prepared,
            WelcomeAnswer::Accepted,
        );
        assert_eq!(late["reason"], "left-to-foreground", "{late}");
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            staged,
            "nothing is written under the foreground"
        );

        let mut foreground = on_disk(&dir, "nosettle", 61);
        assert_eq!(foreground.groups_with_pending_commit(), vec![gid.clone()]);
        let mls_core::pending_submission::PendingSubmissionRead::Recorded(record) =
            foreground.pending_submission(&gid)
        else {
            panic!("the foreground finds no record to resubmit");
        };
        assert_eq!(record.commit, b64(&prepared, "commit"), "the same bytes");
        // The gate answers the resubmission `duplicate`: the settle merges.
        foreground.merge_pending_commit_for(&gid).unwrap();
        crate::concurrency::mark_foreground_inactive();

        assert_eq!(foreground.get_epoch(&gid).unwrap(), 2);
        carol
            .process_welcome(
                &b64(&prepared, "welcome"),
                Some(&b64(&prepared, "ratchetTree")),
            )
            .expect("carol joins from the route's Welcome");
        let hello = foreground.send_message(&gid, b"settled").unwrap();
        assert_eq!(
            carol.process_incoming_message(&gid, &hello).unwrap(),
            Some(b"settled".to_vec())
        );
    }

    /// A FOREGROUND THAT RAN INSIDE THE ROUND TRIP LOADED THE STAGE, so its checkpoint writes it
    /// back, and the background's answer - settled from the bytes it reads at that moment - still
    /// merges it. The write that used to lose an accepted add is now the write that carries it.
    #[test]
    fn a_checkpoint_inside_the_round_trip_carries_the_stage() {
        let _s = crate::concurrency::test_support::serialise();
        crate::concurrency::mark_foreground_inactive();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("carried", 62);
        let prepared = prepare(&dir, &state, 62, "carried", &gid, &kp);
        assert_eq!(prepared["ok"], true, "prepared: {prepared}");

        crate::concurrency::mark_foreground_active();
        let foreground = on_disk(&dir, "carried", 62);
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(62)).unwrap();
        std::fs::write(
            dir.join("mls.bin"),
            foreground.save_encrypted_with_key(&key).unwrap(),
        )
        .unwrap();
        crate::concurrency::mark_foreground_inactive();

        let settled = settle(
            &dir,
            62,
            "carried",
            &gid,
            &prepared,
            WelcomeAnswer::Accepted,
        );

        assert_eq!(settled["settled"], "merged", "settled: {settled}");
        assert_eq!(on_disk(&dir, "carried", 62).get_epoch(&gid).unwrap(), 2);
    }

    /// A write between the settlement's load and its write refuses the write: the stage stays in
    /// whatever `mls.bin` now holds, for the foreground.
    #[test]
    fn a_settlement_does_not_write_over_a_file_that_moved() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("moved", 43);
        let prepared = prepare(&dir, &state, 43, "moved", &gid, &kp);
        assert_eq!(prepared["ok"], true);
        let loaded = std::fs::read(dir.join("mls.bin")).unwrap();

        std::fs::write(dir.join("mls.bin"), b"a newer state").unwrap();
        let settled = settle_from(
            &dir,
            &loaded,
            43,
            "moved",
            &gid,
            &prepared,
            WelcomeAnswer::Accepted,
        );

        assert_eq!(settled["reason"], "left-to-foreground");
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            b"a newer state"
        );
    }

    /// An acceptance whose stage a write that never loaded it replaced is said, typed and at ERROR:
    /// the server holds a commit this device does not (docs/wiki/backlog.md, the blind checkpoint).
    #[test]
    fn an_accepted_add_no_longer_in_mls_bin_is_said() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("erased", 63);
        let prepared = prepare(&dir, &state, 63, "erased", &gid, &kp);
        assert_eq!(prepared["ok"], true);

        std::fs::write(dir.join("mls.bin"), &state).unwrap();
        let settled = settle(&dir, 63, "erased", &gid, &prepared, WelcomeAnswer::Accepted);

        assert_eq!(settled["reason"], "accepted-not-held", "{settled}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
    }

    /// One staged commit per group: a second request is not answered over the first, whose outcome
    /// is not known yet.
    #[test]
    fn no_second_add_is_staged_over_an_unsettled_one() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("twice", 64);
        assert_eq!(prepare(&dir, &state, 64, "twice", &gid, &kp)["ok"], true);
        let staged = std::fs::read(dir.join("mls.bin")).unwrap();

        let again = prepare(&dir, &staged, 64, "twice", &gid, &kp);

        assert_eq!(again["reason"], "commit-pending", "{again}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), staged);
    }

    /// The outbox drain seals nothing in a group whose staged Add is unsettled, and keeps it queued.
    #[test]
    fn the_outbox_holds_a_group_whose_add_is_unsettled() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("held", 65);
        assert_eq!(prepare(&dir, &state, 65, "held", &gid, &kp)["ok"], true);
        let staged = std::fs::read(dir.join("mls.bin")).unwrap();
        let entry = OutboxEntry {
            id: "m1".into(),
            group_id: gid.clone(),
            proto: STANDARD.encode(b"hello"),
        };

        let out = send_messages_background_with_key(
            &dir,
            &staged,
            &key_b64(65),
            "held-alice",
            "dev-a",
            &[entry],
            100,
        )
        .unwrap();

        assert_eq!(out["results"][0]["ok"], false, "{out}");
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            staged,
            "a batch that attempted nothing does not rewrite mls.bin"
        );
        assert_eq!(on_disk(&dir, "held", 65).get_epoch(&gid).unwrap(), 1);
        assert_eq!(
            on_disk(&dir, "held", 65).groups_with_pending_commit(),
            vec![gid]
        );
    }

    /// A HELD GROUP TAKES NO SLOT OF THE BATCH: its entries stay queued with a result, and the cap
    /// counts only the entries the drain attempted - so a group waiting on its settlement cannot
    /// starve the others of the batch.
    #[test]
    fn a_held_group_takes_no_slot_of_the_batch() {
        let _s = quiet_foreground();
        let (mut alice, _bob, held_gid) = joined_pair("slots");
        let free_gid = "slots-free".to_string();
        alice.create_group(free_gid.clone()).unwrap();
        let carol = MlsManager::load_or_create("slots-bob", "dev-c", None).unwrap();
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(66)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("slots", &state);
        let kp = STANDARD.encode(carol.generate_key_package().unwrap());
        assert_eq!(
            prepare(&dir, &state, 66, "slots", &held_gid, &kp)["ok"],
            true
        );
        let staged = std::fs::read(dir.join("mls.bin")).unwrap();

        let out = send_messages_background_with_key(
            &dir,
            &staged,
            &key_b64(66),
            "slots-alice",
            "dev-a",
            &[
                entry("h1", &held_gid, b"a"),
                entry("h2", &held_gid, b"b"),
                entry("f1", &free_gid, b"c"),
                entry("f2", &free_gid, b"d"),
            ],
            1,
        )
        .unwrap();

        let outcome: Vec<(String, bool)> = out["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["id"].as_str().unwrap().to_string(), r["ok"] == true))
            .collect();
        assert_eq!(
            outcome,
            vec![
                ("h1".to_string(), false),
                ("h2".to_string(), false),
                ("f1".to_string(), true),
            ],
            "the held entries are answered without a slot, and the one slot seals f1: {out}"
        );
    }

    /// A REFUSAL THAT FINDS NO STAGE says it was settled first, writes nothing, and forgets the
    /// stage the prepare noted - nothing is left for the foreground to report.
    #[test]
    fn a_refused_settle_that_finds_no_stage_is_already_settled() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("nostage", 67);
        let prepared = prepare(&dir, &state, 67, "nostage", &gid, &kp);
        assert_eq!(prepared["ok"], true, "{prepared}");
        assert!(
            stages_ledger(&dir).contains_key(&gid),
            "the prepare notes the stage"
        );
        std::fs::write(dir.join("mls.bin"), &state).unwrap();

        let settled = settle(
            &dir,
            67,
            "nostage",
            &gid,
            &prepared,
            WelcomeAnswer::Refused(RefusalMemo::Nothing),
        );

        assert_eq!(settled["reason"], "already-settled", "{settled}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
        assert!(stages_ledger(&dir).is_empty(), "the stage is forgotten");
    }

    /// A stage this engine settles is forgotten; one it leaves stays named for the foreground.
    #[test]
    fn a_stage_is_named_until_it_is_settled() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("ledger", 68);
        let prepared = prepare(&dir, &state, 68, "ledger", &gid, &kp);
        assert_eq!(
            stages_ledger(&dir).get(&gid),
            Some(&serde_json::json!({
                "baseEpoch": 1,
                "commit": stage_digest(&b64(&prepared, "commit")),
            }))
        );

        let settled = settle(&dir, 68, "ledger", &gid, &prepared, WelcomeAnswer::Accepted);

        assert_eq!(settled["settled"], "merged", "{settled}");
        assert!(stages_ledger(&dir).is_empty());
    }

    /// The foreground's load reports every stage the background left, by what it finds - and
    /// forgets them, so each is reported once.
    #[test]
    fn the_foregrounds_load_reports_each_stage_it_was_left() {
        use crate::commands::storage::{report_background_stages, StagesReport};
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("report", 69);
        assert_eq!(prepare(&dir, &state, 69, "report", &gid, &kp)["ok"], true);
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(69)).unwrap();
        let note = || {
            std::fs::write(
                dir.join(BACKGROUND_STAGES_FILE),
                serde_json::json!({ gid.clone(): { "baseEpoch": 1 } }).to_string(),
            )
            .unwrap();
        };

        let staged = on_disk(&dir, "report", 69);
        assert_eq!(
            report_background_stages(&dir, &staged),
            StagesReport {
                found: 1,
                merged: 0,
                absent: 0
            }
        );
        assert!(stages_ledger(&dir).is_empty(), "reported once");

        note();
        let mut merged = on_disk(&dir, "report", 69);
        merged.merge_pending_commit_for(&gid).unwrap();
        assert_eq!(
            report_background_stages(&dir, &merged),
            StagesReport {
                found: 0,
                merged: 1,
                absent: 0
            }
        );

        note();
        let without =
            MlsManager::load_with_key("report-alice", "dev-a", Some(state), &key).unwrap();
        assert_eq!(
            report_background_stages(&dir, &without),
            StagesReport {
                found: 0,
                merged: 0,
                absent: 1
            }
        );
    }

    /// What keeping a live state over the file erases is counted: a stage the file holds and the
    /// live state does not, and a group the file holds at a later epoch.
    #[test]
    fn a_live_persist_counts_what_it_erases() {
        use crate::commands::storage::report_what_a_live_persist_erases;
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("erase", 70);
        assert_eq!(prepare(&dir, &state, 70, "erase", &gid, &kp)["ok"], true);
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(70)).unwrap();
        let live = MlsManager::load_with_key("erase-alice", "dev-a", Some(state), &key).unwrap();
        let mut file = on_disk(&dir, "erase", 70);

        assert_eq!(report_what_a_live_persist_erases(&live, &file), (1, 0));
        file.merge_pending_commit_for(&gid).unwrap();
        assert_eq!(report_what_a_live_persist_erases(&live, &file), (0, 1));
        assert_eq!(report_what_a_live_persist_erases(&file, &file), (0, 0));
    }

    /// THE STATE REFUSES A SEND IN A GROUP WITH A STAGED COMMIT, whatever the WebView's index says:
    /// typed, so the send path settles rather than fails.
    #[test]
    fn the_foreground_send_is_refused_while_a_commit_is_staged() {
        use crate::commands::mls::{seal_unless_commit_pending, Scellement};
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("sealrefused", 71);
        assert_eq!(
            prepare(&dir, &state, 71, "sealrefused", &gid, &kp)["ok"],
            true
        );
        let mut staged = on_disk(&dir, "sealrefused", 71);

        assert_eq!(
            seal_unless_commit_pending(&mut staged, &gid, b"hi").unwrap(),
            Scellement::CommitPending
        );
        staged.merge_pending_commit_for(&gid).unwrap();
        assert!(matches!(
            seal_unless_commit_pending(&mut staged, &gid, b"hi").unwrap(),
            Scellement::Sealed { .. }
        ));
    }

    /// The JNI's flat answer: a refused target wins over a stale pair, a stale pair needs both
    /// epochs, and a negative one is the absent value - recorded as nothing.
    #[test]
    fn the_jni_answer_maps_target_over_stale_and_negatives_to_nothing() {
        assert_eq!(
            welcome_answer_from_jni(true, 3, 4, Some("x")),
            WelcomeAnswer::Accepted
        );
        assert_eq!(
            welcome_answer_from_jni(false, 3, 4, Some("x")),
            WelcomeAnswer::Refused(RefusalMemo::TargetRefused { target: "x" })
        );
        assert_eq!(
            welcome_answer_from_jni(false, 3, 4, None),
            WelcomeAnswer::Refused(RefusalMemo::Stale {
                base_epoch: 3,
                server_epoch: 4
            })
        );
        for (base, server) in [(-1, 4), (3, -1), (-1, -1)] {
            assert_eq!(
                welcome_answer_from_jni(false, base, server, None),
                WelcomeAnswer::Refused(RefusalMemo::Nothing)
            );
        }
        assert_eq!(staged_base_from_jni(5), Ok(5));
        assert!(staged_base_from_jni(-1).is_err(), "never read as epoch 0");
    }

    fn stages_ledger(dir: &Path) -> serde_json::Map<String, serde_json::Value> {
        match std::fs::read(dir.join(BACKGROUND_STAGES_FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap(),
            Err(_) => serde_json::Map::new(),
        }
    }

    /// COMM-22 on the background path: the prepare exports the external-join base of the epoch its
    /// commit creates, so the route publishes it with the advance. Without it the published base
    /// stays one epoch behind and an external joiner is refused as stale.
    #[test]
    fn a_prepared_welcome_carries_the_base_of_the_epoch_it_creates() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("base", 48);
        let prepared = prepare(&dir, &state, 48, "base", &gid, &kp);
        assert_eq!(prepared["ok"], true, "prepared: {prepared}");
        let base = b64(&prepared, "groupInfo");

        let mut erin = MlsManager::load_or_create("base-erin", "dev-e", None).unwrap();
        let (joined, _commit) = erin
            .join_by_external_commit(&base)
            .expect("an external joiner builds on the published base");
        assert_eq!(joined, gid);
        assert_eq!(
            erin.get_epoch(&gid).unwrap(),
            3,
            "the base is the epoch the add creates (2), and the join moves it to 3"
        );
    }

    /// A foreground write that lands between the build and the staging (a checkpoint, a key move's
    /// re-seal) refuses the staging, so the commit never reaches the server.
    #[test]
    fn a_welcome_is_not_staged_over_a_file_that_moved_while_it_was_built() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("nostage", 55);
        std::fs::write(dir.join("mls.bin"), b"written by the foreground").unwrap();

        let prepared = prepare(&dir, &state, 55, "nostage", &gid, &kp);

        assert_eq!(prepared["reason"], "stage-failed");
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            b"written by the foreground"
        );
    }

    /// The settlement of a stale refusal: the bytes the clear WROTE - the ones the next request is
    /// answered from - are not offered again, and any later write lifts it: a proof, not a clock.
    #[test]
    fn a_stale_refusal_is_not_answered_again_from_the_same_bytes() {
        let _s = quiet_foreground();
        let (stale, _bob, _moved, kp, gid) = shut_phone_behind_its_group("ledger", 44);
        let dir = dir_holding("ledger", &stale);
        let first = prepare(&dir, &stale, 44, "ledger", &gid, &kp);
        assert_eq!(first["ok"], true);

        settle(
            &dir,
            44,
            "ledger",
            &gid,
            &first,
            WelcomeAnswer::Refused(RefusalMemo::Stale {
                base_epoch: 1,
                server_epoch: 2,
            }),
        );

        let cleared = std::fs::read(dir.join("mls.bin")).unwrap();
        assert!(welcome_request_known_stale(&dir, &cleared, &gid));
        let again = prepare(&dir, &cleared, 44, "ledger", &gid, &kp);
        assert_eq!(again["reason"], "stale-epoch-known");
        assert!(
            !welcome_request_known_stale(&dir, b"any other mls.bin", &gid),
            "new bytes are answered again"
        );
        assert!(
            !welcome_request_known_stale(&dir, &cleared, "another-group"),
            "and only this group is known stale"
        );
    }

    /// A phone AHEAD of a lagging server counter is not stale: the counter can reach its base, and
    /// a later answer from the same bytes may then be valid. Only `server > base` is recorded.
    #[test]
    fn a_refusal_from_a_base_ahead_of_the_server_records_nothing() {
        let _s = quiet_foreground();
        let (stale, _bob, _moved, kp, gid) = shut_phone_behind_its_group("ahead", 49);
        let dir = dir_holding("ahead", &stale);
        for (base_epoch, server_epoch) in [(3, 2), (2, 2)] {
            let loaded = std::fs::read(dir.join("mls.bin")).unwrap();
            let prepared = prepare(&dir, &loaded, 49, "ahead", &gid, &kp);
            assert_eq!(prepared["ok"], true, "{prepared}");
            let settled = settle(
                &dir,
                49,
                "ahead",
                &gid,
                &prepared,
                WelcomeAnswer::Refused(RefusalMemo::Stale {
                    base_epoch,
                    server_epoch,
                }),
            );
            assert_eq!(settled["settled"], "cleared");
            let cleared = std::fs::read(dir.join("mls.bin")).unwrap();
            assert!(
                !welcome_request_known_stale(&dir, &cleared, &gid),
                "base {base_epoch}, server {server_epoch} is not stale"
            );
        }
    }

    /// A refusal that says nothing about the next request records nothing.
    #[test]
    fn a_racing_or_membership_refusal_records_nothing() {
        let _s = quiet_foreground();
        let (stale, _bob, _moved, kp, gid) = shut_phone_behind_its_group("race", 45);
        let dir = dir_holding("race", &stale);
        let first = prepare(&dir, &stale, 45, "race", &gid, &kp);
        assert_eq!(first["ok"], true);

        let settled = settle(
            &dir,
            45,
            "race",
            &gid,
            &first,
            WelcomeAnswer::Refused(RefusalMemo::Nothing),
        );

        assert_eq!(settled["settled"], "cleared");
        let cleared = std::fs::read(dir.join("mls.bin")).unwrap();
        assert!(!welcome_request_known_stale(&dir, &cleared, &gid));
        assert!(on_disk(&dir, "race", 45)
            .groups_with_pending_commit()
            .is_empty());
    }

    /// A refused TARGET (`welcome_target_unknown` / `welcome_target_not_member`) is remembered like a
    /// stale base, against the bytes the clear wrote: a holder does not commit and get refused again
    /// on each of the newcomer's asks. Keyed to that target alone - another newcomer of the same
    /// group is still answered - and lifted by any write to `mls.bin`.
    #[test]
    fn a_refused_target_is_not_answered_again_from_the_same_bytes() {
        let _s = quiet_foreground();
        let (stale, _bob, _moved, kp, gid) = shut_phone_behind_its_group("target", 51);
        let dir = dir_holding("target", &stale);
        let first = prepare(&dir, &stale, 51, "target", &gid, &kp);
        assert_eq!(first["ok"], true);

        settle(
            &dir,
            51,
            "target",
            &gid,
            &first,
            WelcomeAnswer::Refused(RefusalMemo::TargetRefused {
                target: "carol:phone-c",
            }),
        );

        let cleared = std::fs::read(dir.join("mls.bin")).unwrap();
        assert_eq!(
            welcome_request_known_refused(&dir, &cleared, &gid, "carol:phone-c"),
            Some("target-refused-known")
        );
        assert_eq!(
            welcome_request_known_refused(&dir, &cleared, &gid, "dave:phone-d"),
            None,
            "another target of the same group is still answered"
        );
        assert_eq!(
            welcome_request_known_refused(&dir, b"any other mls.bin", &gid, "carol:phone-c"),
            None,
            "new bytes are answered again"
        );
        assert!(
            !welcome_request_known_stale(&dir, &cleared, &gid),
            "a refused target says nothing about the group's epoch"
        );
    }

    /// The foreground answers welcome_requests itself and owns the state while it runs.
    #[test]
    fn no_welcome_is_prepared_while_the_foreground_runs() {
        let _s = crate::concurrency::test_support::serialise();
        let (stale, _bob, _moved, kp, gid) = shut_phone_behind_its_group("fg", 46);
        let dir = dir_holding("fg", &stale);
        crate::concurrency::mark_foreground_active();
        let out = prepare(&dir, &stale, 46, "fg", &gid, &kp);
        crate::concurrency::mark_foreground_inactive();
        assert_eq!(out["reason"], "foreground-active");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), stale);
    }

    /// A newcomer already in the tree is a typed refusal, never an `add-failed` read from prose.
    #[test]
    fn a_newcomer_already_in_the_tree_is_refused_by_its_type() {
        let _s = quiet_foreground();
        let (alice, bob, gid) = joined_pair("member");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(47)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("member", &state);
        let kp = STANDARD.encode(bob.generate_key_package().unwrap());
        let out = prepare_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(47),
            "member-alice",
            "dev-a",
            &WelcomeRequest {
                group_id: &gid,
                requester: "member-bob:dev-b",
                key_package_b64: &kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        );
        assert_eq!(out["reason"], "already-member", "{out}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
    }

    /// The delivery service chooses the KeyPackage the background answer is built from: one whose
    /// credential names another device than the requester is refused, typed, and nothing is staged.
    #[test]
    fn a_substituted_key_package_is_refused_on_the_background_path() {
        let _s = quiet_foreground();
        let (alice, _bob, gid) = joined_pair("subst");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(52)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("subst", &state);
        let mallory = MlsManager::load_or_create("subst-mallory", "dev-m", None).unwrap();
        let kp = STANDARD.encode(mallory.generate_key_package().unwrap());
        let out = prepare(&dir, &state, 52, "subst", &gid, &kp);
        assert_eq!(out["ok"], false, "{out}");
        assert_eq!(out["reason"], "identity-mismatch", "{out}");
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            state,
            "nothing is staged"
        );
    }

    /// A NEW PERSON IS NOT ADDED FROM A PUSH. The roster row, the relayed request and the KeyPackage
    /// are the delivery service's word; a requester whose user holds no leaf in this phone's tree is
    /// refused as `newcomer`, and nothing is staged or written - a member's own gesture admits them.
    #[test]
    fn a_new_person_is_not_added_from_a_push() {
        let _s = quiet_foreground();
        let (alice, _bob, gid) = joined_pair("stranger");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(57)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("stranger", &state);
        let carol = MlsManager::load_or_create("stranger-carol", "dev-c", None).unwrap();
        let kp = STANDARD.encode(carol.generate_key_package().unwrap());
        let out = prepare_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(57),
            "stranger-alice",
            "dev-a",
            &WelcomeRequest {
                group_id: &gid,
                requester: "stranger-carol:dev-c",
                key_package_b64: &kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        );
        assert_eq!(out["ok"], false, "{out}");
        assert_eq!(out["reason"], "newcomer", "{out}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
    }

    /// A WARM PROCESS IS REFUSED BEFORE THE LOCK: the flag alone says it, so no add lock and no
    /// KeyPackage fetch are spent on a Welcome the prepare would refuse as `warm-process`, and
    /// nothing is recorded against the bytes (a warm mark is not a verdict on them).
    #[test]
    fn a_warm_process_is_refused_before_the_lock_and_remembers_nothing() {
        let _s = quiet_foreground();
        let (alice, _bob, gid) = joined_pair("earlywarm");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(60)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("earlywarm", &state);
        warm_the_process(&dir);
        let out = welcome_request_refused_before_the_lock(
            &dir,
            &state,
            &key_b64(60),
            "earlywarm-alice",
            "dev-a",
            &gid,
            "earlywarm-carol:dev-c",
            None,
        );
        assert_eq!(out, Some("warm-process"));
        assert_eq!(
            welcome_request_known_refused(&dir, &state, &gid, "earlywarm-carol:dev-c"),
            None,
            "a warm mark is not recorded against the bytes"
        );
    }

    /// A NEW PERSON IS REFUSED BEFORE THE LOCK (slice 3 of the admission fix-forward): the tree alone
    /// says it, so no add lock, no KeyPackage fetch and no prepare are spent on it - and the verdict
    /// is recorded against these bytes, so the next ask is one file read. A member is not refused,
    /// and new bytes are read again.
    #[test]
    fn a_new_person_is_refused_before_the_lock_and_remembered_against_the_bytes() {
        let _s = quiet_foreground();
        let (alice, _bob, gid) = joined_pair("early");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(59)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("early", &state);
        let ask = |target: &str| {
            welcome_request_refused_before_the_lock(
                &dir,
                &state,
                &key_b64(59),
                "early-alice",
                "dev-a",
                &gid,
                target,
                None,
            )
        };
        assert_eq!(
            welcome_request_known_refused(&dir, &state, &gid, "early-carol:dev-c"),
            None
        );
        assert_eq!(ask("early-carol:dev-c"), Some("newcomer"));
        assert_eq!(
            welcome_request_known_refused(&dir, &state, &gid, "early-carol:dev-c"),
            Some("newcomer-known"),
            "the next ask from the same bytes is a file read"
        );
        assert_eq!(ask("early-carol:dev-c"), Some("newcomer-known"));
        assert_eq!(
            ask("early-bob:dev-new"),
            None,
            "a further device of a member goes on to the prepare"
        );
        // ...handed the manager loaded here, for exactly these bytes and this device, once.
        assert!(
            take_pre_lock_load(&state, "early-alice", "dev-b").is_none(),
            "another device's prepare is not handed it, and the slot is emptied"
        );
        assert_eq!(ask("early-bob:dev-new"), None);
        assert!(
            take_pre_lock_load(
                b"bytes written under the lock since",
                "early-alice",
                "dev-a"
            )
            .is_none(),
            "bytes that moved since are loaded by the prepare"
        );
        assert_eq!(ask("early-bob:dev-new"), None);
        assert!(take_pre_lock_load(&state, "early-alice", "dev-a").is_some());
        assert!(
            take_pre_lock_load(&state, "early-alice", "dev-a").is_none(),
            "taken once"
        );
        assert_eq!(
            welcome_request_known_refused(&dir, b"any other mls.bin", &gid, "early-carol:dev-c"),
            None,
            "new bytes are read again"
        );
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            state,
            "nothing written to mls.bin"
        );
    }

    /// A NEW DEVICE OF A MEMBER IS ADDED FROM A PUSH (owner, 2026-10-31: the gate is on the user,
    /// never the device, "aussi en arriere-plan"). Bob holds a leaf, so he is a member; `dev-x` was
    /// never seen here, and is staged all the same - the foreground's `automaticAdmission` verdict.
    #[test]
    fn a_new_device_of_a_member_is_added_from_a_push() {
        let _s = quiet_foreground();
        let (alice, _bob, gid) = joined_pair("unseen");
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(58)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("unseen", &state);
        let unseen = MlsManager::load_or_create("unseen-bob", "dev-x", None).unwrap();
        let kp = STANDARD.encode(unseen.generate_key_package().unwrap());
        let out = prepare_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(58),
            "unseen-alice",
            "dev-a",
            &WelcomeRequest {
                group_id: &gid,
                requester: "unseen-bob:dev-x",
                key_package_b64: &kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        );
        assert_eq!(out["ok"], true, "{out}");
        assert!(
            out["welcome"].as_str().is_some_and(|w| !w.is_empty()),
            "{out}"
        );
        assert_ne!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            state,
            "the Add is staged in mls.bin"
        );
    }

    /// A PIN FROM ANOTHER GROUP MAKES NOBODY A MEMBER HERE. Alice met carol's device in a group of
    /// her own - it is pinned - and the push still refuses carol in the group under test as a
    /// `newcomer`: the verdict is read from THIS group's tree, never from the pin store.
    #[test]
    fn a_user_pinned_in_another_group_is_still_a_newcomer_on_the_push() {
        let _s = quiet_foreground();
        let (mut alice, _bob, gid) = joined_pair("pinned");
        let elsewhere = MlsManager::load_or_create("pinned-carol", "dev-x", None).unwrap();
        alice.create_group("pinned-elsewhere".to_string()).unwrap();
        alice
            .add_member(
                "pinned-elsewhere",
                &elsewhere.generate_key_package().unwrap(),
            )
            .unwrap();
        alice.merge_pending_commit_for("pinned-elsewhere").unwrap();
        assert!(alice
            .pinned_signature_keys("pinned-carol", "dev-x")
            .is_some());
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(59)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("pinned", &state);
        let kp = STANDARD.encode(elsewhere.generate_key_package().unwrap());
        let out = prepare_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(59),
            "pinned-alice",
            "dev-a",
            &WelcomeRequest {
                group_id: &gid,
                requester: "pinned-carol:dev-x",
                key_package_b64: &kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        );
        assert_eq!(out["reason"], "newcomer", "{out}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
    }

    /// A package naming a device this phone pinned, under ANOTHER signature key, is refused: nothing
    /// proves the change, so the background answer does not re-add it.
    #[test]
    fn a_key_package_under_an_unpinned_key_is_refused_on_the_background_path() {
        let _s = quiet_foreground();
        let (mut alice, bob, gid) = joined_pair("rekey");
        // bob keeps another device, so he is still a member and the request is a member's device -
        // the one case a background Add answers (`newcomer` otherwise) - and the KEY is what refuses.
        let bob_phone = MlsManager::load_or_create("rekey-bob", "dev-b9", None).unwrap();
        alice
            .add_member(&gid, &bob_phone.generate_key_package().unwrap())
            .expect("add bob's phone");
        alice.merge_pending_commit_for(&gid).expect("merge add");
        // bob's dev-b leaves, so the request is a re-add and not an `already-member`.
        alice
            .remove_members_for_devices(&gid, &["rekey-bob:dev-b"])
            .expect("remove bob");
        alice.merge_pending_commit_for(&gid).expect("merge remove");
        drop(bob);
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(53)).unwrap();
        let state = alice.save_encrypted_with_key(&key).unwrap();
        let dir = dir_holding("rekey", &state);
        let impostor = MlsManager::load_or_create("rekey-bob", "dev-b", None).unwrap();
        let kp = STANDARD.encode(impostor.generate_key_package().unwrap());
        let out = prepare_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(53),
            "rekey-alice",
            "dev-a",
            &WelcomeRequest {
                group_id: &gid,
                requester: "rekey-bob:dev-b",
                key_package_b64: &kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        );
        assert_eq!(out["reason"], "signature-key-changed", "{out}");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), state);
    }

    /// User decision 2026-10-22: the owner's phone is told, even shut, when a device joins the
    /// account. A commit adding one reaches it as a control frame (Android) or inside a catch-up
    /// (both platforms), and BOTH answers carry the alert's key - whatever else they say.
    #[test]
    fn a_commit_adding_an_own_device_carries_the_owner_alert_on_both_push_paths() {
        // It SENDS (`send_messages_background_with_key`), so it holds the serialiser and a quiet
        // foreground like every sender here (`quiet_foreground`): a foreground test running beside it
        // made its write refuse.
        let _quiet = quiet_foreground();
        let tag = "own-device";
        let (mut alice, bob, group_id) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(23)).expect("key");
        let bob_behind = bob.save_encrypted_with_key(&key).expect("encrypt bob");

        // alice serves the welcome request of bob's new laptop.
        let laptop = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-laptop", None)
            .expect("laptop load_or_create");
        let kp = laptop.generate_key_package().expect("laptop key package");
        let (commit, _w, _a, _s) = alice
            .add_members_bulk(&group_id, &[&kp])
            .expect("add the laptop");
        alice.merge_pending_commit_for(&group_id).expect("merge");

        let as_control_frame = decrypt_push_message_with_key(
            &bob_behind,
            &key_b64(23),
            &format!("{tag}-bob"),
            "dev-b",
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &commit,
            },
            PushLanguage::French,
        );
        assert_eq!(as_control_frame["reason"], "control-frame");
        let keys = as_control_frame["ownDeviceAdded"]
            .as_array()
            .expect("the alert rides on the refusal");
        assert_eq!(keys.len(), 1, "{as_control_frame}");
        assert!(keys[0]
            .as_str()
            .unwrap()
            .starts_with(&format!("{tag}-bob:dev-laptop|")));

        // The catch-up: the commit replayed in memory, then a message decrypted at the new epoch.
        let frame =
            super::super::proto_fields::build_text_app_message("m-1", 1_700_000_000_000, "hi");
        let alice_state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let out = send_messages_background_with_key(
            &dir_holding(tag, &alice_state),
            &alice_state,
            &key_b64(23),
            &format!("{tag}-alice"),
            "dev-a",
            &[entry("m-1", &group_id, &frame)],
            100,
        )
        .expect("alice encrypts");
        let info = decrypt_push_message_with_commits_with_key(
            &bob_behind,
            &key_b64(23),
            &format!("{tag}-bob"),
            "dev-b",
            &[commit],
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertexts_of(&out)[0],
            },
            PushLanguage::French,
        );
        assert_eq!(info["ok"], true, "{info}");
        assert_eq!(info["ownDeviceAdded"], as_control_frame["ownDeviceAdded"]);

        // A contact's phone merging the same commit has no owner alert.
        let contact = decrypt_push_message_with_key(
            &alice_state,
            &key_b64(23),
            &format!("{tag}-alice"),
            "dev-a",
            &PushFrame {
                group_id: &group_id,
                sender_id: &format!("{tag}-alice"),
                ciphertext: &ciphertexts_of(&out)[0],
            },
            PushLanguage::French,
        );
        assert!(contact.get("ownDeviceAdded").is_none(), "{contact}");
    }

    /// THE ACCOUNT'S OWN NEW DEVICE IS ADDED FROM A PUSH TOO, and the answer names it for the owner's
    /// local notification (`ownDeviceAdded`), which the caller raises only once the server ACCEPTED
    /// the commit.
    #[test]
    fn an_own_new_device_is_added_from_a_push() {
        let _s = crate::concurrency::test_support::serialise();
        crate::concurrency::mark_foreground_inactive();
        let tag = "own-welcome";
        let (alice, _bob, gid) = joined_pair(tag);
        let key = decode_base64_to_32_bytes(&key_b64(29)).expect("key");
        let state = alice.save_encrypted_with_key(&key).expect("encrypt alice");
        let laptop = MlsManager::load_or_create(&format!("{tag}-alice"), "dev-laptop", None)
            .expect("laptop");
        let kp = STANDARD.encode(laptop.generate_key_package().expect("kp"));
        let dir = dir_holding(tag, &state);
        let out = prepare_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(29),
            &format!("{tag}-alice"),
            "dev-a",
            &WelcomeRequest {
                group_id: &gid,
                requester: &format!("{tag}-alice:dev-laptop"),
                key_package_b64: &kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        );
        assert_eq!(out["ok"], true, "{out}");
        let keys = out["ownDeviceAdded"]
            .as_array()
            .expect("the owner alert's key");
        assert_eq!(keys.len(), 1, "{out}");
        assert!(keys[0]
            .as_str()
            .unwrap()
            .starts_with(&format!("{tag}-alice:dev-laptop|")));
        assert_ne!(std::fs::read(dir.join("mls.bin")).unwrap(), state, "staged");
    }

    /// A SWEEP BEFORE ANY APP START HAS NOTHING TO PRUNE, AND THAT IS A SUCCESS: the table is read
    /// from the schema, so `MlsBackgroundWorker` never counts a missing table as a failure.
    #[test]
    fn a_sweep_without_the_pending_table_succeeds() {
        let dir = temp_dir("sweep-no-table");
        let _ = std::fs::remove_file(dir.join("mls_pending.db"));
        cleanup_pending_db(&dir).expect("nothing to prune is not a failure");
    }

    /// The sweep prunes the exhausted and the expired rows and keeps a young one - and a DELETE
    /// that fails now reaches the caller instead of being swallowed.
    #[test]
    fn a_sweep_prunes_exhausted_and_expired_rows_only() {
        let dir = temp_dir("sweep-rows");
        let _ = std::fs::remove_file(dir.join("mls_pending.db"));
        let now_ns = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos() as i64;
        let hour_ns = 3_600_000_000_000i64;
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    sqlx::sqlite::SqliteConnectOptions::new()
                        .filename(dir.join("mls_pending.db"))
                        .create_if_missing(true),
                )
                .await
                .unwrap();
            sqlx::query(
                "CREATE TABLE pending_mls_messages (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0)",
            )
            .execute(&pool)
            .await
            .unwrap();
            for (id, at, attempts) in [
                ("young", now_ns, 5),
                ("exhausted", now_ns - 2 * hour_ns, 3),
                ("expired", now_ns - 8 * 24 * hour_ns, 0),
                ("waiting", now_ns - 2 * hour_ns, 1),
            ] {
                sqlx::query("INSERT INTO pending_mls_messages (id, created_at, attempt_count) VALUES (?, ?, ?)")
                    .bind(id)
                    .bind(at)
                    .bind(attempts)
                    .execute(&pool)
                    .await
                    .unwrap();
            }
            pool.close().await;
        });

        cleanup_pending_db(&dir).expect("the sweep");

        let left: Vec<String> = tokio::runtime::Runtime::new().unwrap().block_on(async {
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    sqlx::sqlite::SqliteConnectOptions::new().filename(dir.join("mls_pending.db")),
                )
                .await
                .unwrap();
            sqlx::query_scalar("SELECT id FROM pending_mls_messages ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap()
        });
        assert_eq!(left, vec!["waiting".to_string(), "young".to_string()]);
    }

    // ---- the stale base: a phone behind its group catches up in memory before it adds ----

    /// What the stale-base tests share. The phone (alice) holds the group at epoch `E` = 2: bob joined
    /// at 1 and sealed `at_before` (a frame at E-1) before alice's own Add of a second member moved
    /// the group to 2; alice's sealed state is taken THERE, then bob seals `at_epoch` (a frame at E)
    /// and commits `behind` times (each adds a member), so the group is `behind` epochs ahead of her.
    struct Behind {
        stale: Vec<u8>,
        commits: Vec<Vec<u8>>,
        /// Sealed by bob at epoch E-1, still queued for the phone.
        at_before: Vec<u8>,
        /// Sealed by bob at epoch E, still queued for the phone.
        at_epoch: Vec<u8>,
        kp: String,
        gid: String,
        bob: MlsManager,
    }

    fn shut_phone_behind_by(tag: &str, key_seed: u8, behind: usize) -> Behind {
        let (mut alice, mut bob, gid) = joined_pair(tag);
        let carol = MlsManager::load_or_create(&format!("{tag}-bob"), "dev-c", None).unwrap();
        let at_before = bob.send_message(&gid, b"sealed at E-1").unwrap();
        let early = MlsManager::load_or_create(&format!("{tag}-early"), "dev-e", None).unwrap();
        let (to_two, _) = alice
            .add_member(&gid, &early.generate_key_package().unwrap())
            .expect("alice adds the second member");
        alice.merge_pending_commit_for(&gid).expect("alice merges");
        bob.process_incoming_message(&gid, &to_two)
            .expect("bob follows");
        assert_eq!(alice.get_epoch(&gid).unwrap(), 2);
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(key_seed)).expect("key");
        let stale = alice.save_encrypted_with_key(&key).expect("seal alice");
        let at_epoch = bob.send_message(&gid, b"sealed at E").unwrap();
        let mut commits = Vec::new();
        for i in 0..behind {
            let joiner = MlsManager::load_or_create(&format!("{tag}-j{i}"), "dev-j", None).unwrap();
            let (commit, _) = bob
                .add_member(&gid, &joiner.generate_key_package().unwrap())
                .expect("bob adds a member");
            bob.merge_pending_commit_for(&gid).expect("bob merges");
            commits.push(commit);
        }
        let kp = STANDARD.encode(carol.generate_key_package().unwrap());
        Behind {
            stale,
            commits,
            at_before,
            at_epoch,
            kp,
            gid,
            bob,
        }
    }

    fn prepare_with(
        dir: &Path,
        b: &Behind,
        seed: u8,
        tag: &str,
        commits: &[Vec<u8>],
        queued: Option<&[u64]>,
    ) -> serde_json::Value {
        prepare_welcome_background_with_key(
            dir,
            &b.stale,
            &key_b64(seed),
            &format!("{tag}-alice"),
            "dev-a",
            &WelcomeRequest {
                group_id: &b.gid,
                requester: &format!("{tag}-bob:dev-c"),
                key_package_b64: &b.kp,
                commits,
                queued_epochs: queued,
            },
        )
    }

    /// The server accepted the Add: the stage merges, and the state on disk is the one the app reads
    /// next - at its FINAL epoch.
    fn accepted(
        dir: &Path,
        b: &Behind,
        seed: u8,
        tag: &str,
        prepared: &serde_json::Value,
    ) -> MlsManager {
        let settled = settle(dir, seed, tag, &b.gid, prepared, WelcomeAnswer::Accepted);
        assert_eq!(settled["settled"], "merged", "settled: {settled}");
        on_disk(dir, tag, seed)
    }

    /// THE FIX: a phone behind its group builds its Add on the group's CURRENT epoch, so the gate has
    /// nothing to refuse as `epoch_mismatch`. Nothing is queued, so the whole list applies.
    #[test]
    fn a_phone_behind_adds_on_the_current_epoch_when_nothing_is_queued() {
        let _s = quiet_foreground();
        for behind in [1usize, 3] {
            let tag = format!("cu1-{behind}");
            let b = shut_phone_behind_by(&tag, 61, behind);
            let dir = dir_holding(&tag, &b.stale);
            let prepared = prepare_with(&dir, &b, 61, &tag, &b.commits, Some(&[]));
            assert_eq!(prepared["ok"], true, "prepared: {prepared}");
            assert_eq!(
                prepared["baseEpoch"],
                2 + behind as u64,
                "built on the group's epoch"
            );
        }
    }

    /// THE BOUND IS THE QUEUE'S, AND THE FINAL EPOCH IS AFTER THE ADD'S MERGE. A frame at E-1 queued
    /// behind the commit that moved the state to E is read at the final epoch E+k+1 only while
    /// E-1 + 2 >= E+k+1, i.e. k = 0. Each case SETTLES `accepted` and then reads the queued frames from the state
    /// the app would load. Mutation: with a bound of two commits (the first design) k = 1 and 2 pass
    /// the prepare and the frame at E-1 is lost after the merge.
    #[test]
    fn the_catch_up_is_bounded_by_the_oldest_queued_frame_after_the_adds_merge() {
        let _s = quiet_foreground();
        // (commits applied, queued epochs, may it proceed)
        let cases: [(usize, &[u64], bool); 6] = [
            (0, &[1, 2], true),  // E-1 readable at 3
            (1, &[1, 2], false), // final 4: E-1 stranded
            (1, &[2], true),     // E readable at 4
            (2, &[2], false),    // final 5: E stranded
            (2, &[], true),      // nothing queued: any length
            (3, &[], true),
        ];
        for (i, (k, queued, proceeds)) in cases.into_iter().enumerate() {
            let tag = format!("cu2-{i}");
            let b = shut_phone_behind_by(&tag, 62, k.max(1));
            let dir = dir_holding(&tag, &b.stale);
            let commits = &b.commits[..k];
            let prepared = prepare_with(&dir, &b, 62, &tag, commits, Some(queued));
            if !proceeds {
                assert_eq!(
                    prepared["reason"], "catch-up-too-far",
                    "case {i}: {prepared}"
                );
                assert_eq!(
                    std::fs::read(dir.join("mls.bin")).unwrap(),
                    b.stale,
                    "nothing written"
                );
                continue;
            }
            assert_eq!(prepared["ok"], true, "case {i}: {prepared}");
            let mut back = accepted(&dir, &b, 62, &tag, &prepared);
            assert_eq!(back.get_epoch(&b.gid).unwrap(), 2 + k as u64 + 1);
            if queued.contains(&1) {
                assert_eq!(
                    back.process_incoming_message(&b.gid, &b.at_before)
                        .expect("the frame at E-1 reads"),
                    Some(b"sealed at E-1".to_vec()),
                    "case {i}"
                );
            }
            if queued.contains(&2) {
                assert_eq!(
                    back.process_incoming_message(&b.gid, &b.at_epoch)
                        .expect("the frame at E reads"),
                    Some(b"sealed at E".to_vec()),
                    "case {i}"
                );
            }
        }
    }

    /// Pins [`PAST_EPOCHS`] against openmls itself: a frame sealed at `e` reads from a state at
    /// `e + PAST_EPOCHS` and not one epoch later. If openmls's `max_past_epochs` ever moves, this
    /// fails and the constant moves with it.
    #[test]
    fn past_epochs_is_what_openmls_keeps() {
        let _s = quiet_foreground();
        let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64(63)).unwrap();
        for (commits_applied, reads) in [(PAST_EPOCHS - 1, true), (PAST_EPOCHS, false)] {
            let tag = format!("cu3-{commits_applied}");
            // The frame at E-1 = 1; E = 2; the state ends at E + commits_applied.
            let b = shut_phone_behind_by(&tag, 63, commits_applied as usize);
            let mut alice = MlsManager::load_with_key(
                &format!("{tag}-alice"),
                "dev-a",
                Some(b.stale.clone()),
                &key,
            )
            .unwrap();
            for commit in &b.commits {
                alice
                    .process_incoming_message(&b.gid, commit)
                    .expect("applies");
            }
            assert_eq!(
                alice.process_incoming_message(&b.gid, &b.at_before).is_ok(),
                reads,
                "frame at epoch 1 from a state at epoch {}",
                2 + commits_applied
            );
        }
    }

    /// A frame older than the CURRENT state's window is already lost and blocks nothing; one the
    /// current state reads and the final one would not does.
    #[test]
    fn only_a_frame_the_state_still_reads_can_be_stranded() {
        assert!(
            !strands_a_queued_frame(5, 7, &[2]),
            "epoch 2 is already out of reach at 5"
        );
        assert!(strands_a_queued_frame(5, 7, &[3]));
        assert!(
            strands_a_queued_frame(5, 6, &[3]),
            "the final epoch 6 keeps the secrets of 5 and 4, and 3 is past"
        );
        assert!(!strands_a_queued_frame(5, 6, &[4]));
        assert!(!strands_a_queued_frame(5, 7, &[5, 6]));
        assert!(!strands_a_queued_frame(5, 6, &[]));
    }

    /// An unread queue (older server, a failed read) is an UNKNOWN bound: commits are never applied
    /// on it, and a current phone proceeds as it always did.
    #[test]
    fn an_unread_queue_applies_no_commit() {
        let _s = quiet_foreground();
        let b = shut_phone_behind_by("cu4", 64, 1);
        let dir = dir_holding("cu4", &b.stale);
        let prepared = prepare_with(&dir, &b, 64, "cu4", &b.commits, None);
        assert_eq!(
            prepared["reason"], "catch-up-unchecked",
            "prepared: {prepared}"
        );
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b.stale);
        // With NO commit too: the Add's own merge is an advance, so nothing is prepared unchecked.
        let current = prepare_with(&dir, &b, 64, "cu4", &[], None);
        assert_eq!(
            current["reason"], "catch-up-unchecked",
            "prepared: {current}"
        );
    }

    /// At k = 0 the refusal has its own token (the Add alone would strand the frame at E-2, which the
    /// state at E still reads); with commits it is the catch-up's.
    #[test]
    fn the_adds_own_merge_that_strands_a_frame_is_named_as_such() {
        let _s = quiet_foreground();
        let b = shut_phone_behind_by("cu9", 69, 1);
        let dir = dir_holding("cu9", &b.stale);
        let alone = prepare_with(&dir, &b, 69, "cu9", &[], Some(&[0]));
        assert_eq!(
            alone["reason"], "queued-frame-would-strand",
            "prepared: {alone}"
        );
        let with_commit = prepare_with(&dir, &b, 69, "cu9", &b.commits, Some(&[0]));
        assert_eq!(
            with_commit["reason"], "catch-up-too-far",
            "prepared: {with_commit}"
        );
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b.stale);
    }

    /// A list that does not apply (a hole, bytes that are no commit) is refused typed, writing nothing.
    #[test]
    fn a_catch_up_that_does_not_apply_refuses_and_writes_nothing() {
        let _s = quiet_foreground();
        let b = shut_phone_behind_by("cu5", 65, 2);
        let dir = dir_holding("cu5", &b.stale);
        let hole = vec![b.commits[1].clone()];
        let prepared = prepare_with(&dir, &b, 65, "cu5", &hole, Some(&[]));
        assert_eq!(
            prepared["reason"], "catch-up-failed",
            "prepared: {prepared}"
        );
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b.stale);
        let garbage = vec![b"not a commit".to_vec()];
        let prepared = prepare_with(&dir, &b, 65, "cu5", &garbage, Some(&[]));
        assert_eq!(
            prepared["reason"], "catch-up-failed",
            "prepared: {prepared}"
        );
    }

    /// A Remove of THIS device in the list is an eviction found by the catch-up, typed - not an Add
    /// that failed at ERROR - and nothing is written.
    #[test]
    fn a_commit_that_removes_this_device_is_an_eviction_found_by_the_catch_up() {
        let _s = quiet_foreground();
        let mut b = shut_phone_behind_by("cu6", 66, 1);
        let (remove, _) = b
            .bob
            .remove_members_for_users(&b.gid, &["cu6-alice"])
            .expect("bob removes the phone's user");
        b.bob.merge_pending_commit_for(&b.gid).expect("bob merges");
        let mut commits = b.commits.clone();
        commits.push(remove);
        let dir = dir_holding("cu6", &b.stale);
        let prepared = prepare_with(&dir, &b, 66, "cu6", &commits, Some(&[]));
        assert_eq!(
            prepared["reason"], "evicted-in-catch-up",
            "prepared: {prepared}"
        );
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b.stale);
    }

    /// THE STALE MEMO HOLDS ONLY WHILE NOTHING NEWER IS KNOWN: the same bytes with commits that reach
    /// the epoch the server was at are a newer base. Mutation: without the epoch the memo answers
    /// `stale-epoch-known` to a phone that could now be admitted.
    #[test]
    fn a_stale_memo_is_moot_once_the_known_commits_reach_the_servers_epoch() {
        let _s = quiet_foreground();
        let b = shut_phone_behind_by("cu7", 67, 2);
        let dir = dir_holding("cu7", &b.stale);
        record_refusal(
            &dir,
            &b.gid,
            &b.stale,
            RefusalMemo::Stale {
                base_epoch: 2,
                server_epoch: 4,
            },
        );
        assert!(welcome_request_known_stale(&dir, &b.stale, &b.gid));
        assert!(welcome_request_known_stale_at(
            &dir,
            &b.stale,
            &b.gid,
            Some(3)
        ));
        assert!(!welcome_request_known_stale_at(
            &dir,
            &b.stale,
            &b.gid,
            Some(4)
        ));
        let still = prepare_with(&dir, &b, 67, "cu7", &b.commits[..1], Some(&[]));
        assert_eq!(still["reason"], "stale-epoch-known", "prepared: {still}");
        let reached = prepare_with(&dir, &b, 67, "cu7", &b.commits, Some(&[]));
        assert_eq!(reached["ok"], true, "prepared: {reached}");
    }

    /// A current phone with nothing queued is unchanged by all of this.
    #[test]
    fn a_current_phone_is_unchanged_by_the_catch_up() {
        let _s = quiet_foreground();
        let (dir, state, _carol, kp, gid) = holder_and_newcomer("cu8", 68);
        let prepared = prepare_welcome_background_with_key(
            &dir,
            &state,
            &key_b64(68),
            "cu8-alice",
            "dev-a",
            &WelcomeRequest {
                group_id: &gid,
                requester: "cu8-bob:dev-c",
                key_package_b64: &kp,
                commits: &[],
                queued_epochs: Some(&[]),
            },
        );
        assert_eq!(prepared["ok"], true, "prepared: {prepared}");
        assert_eq!(prepared["baseEpoch"], 1);
    }

    /// The decode the JNI uses keeps the server's order, and a malformed entry is dropped (so a hole
    /// shows up as `catch-up-failed` above, never as a silent skip).
    #[test]
    fn the_queued_epochs_decode_and_an_unreadable_answer_is_unknown() {
        assert_eq!(decode_queued_epochs_json("[1,2]"), Some(vec![1, 2]));
        assert_eq!(decode_queued_epochs_json("[]"), Some(vec![]));
        assert_eq!(decode_queued_epochs_json(""), None);
        assert_eq!(decode_queued_epochs_json("not json"), None);
        assert_eq!(decode_queued_epochs_json("[-1]"), None);
    }

    #[test]
    fn the_commit_list_the_service_passes_decodes_in_order() {
        let json = format!(
            r#"["{}","!!not base64!!","{}"]"#,
            STANDARD.encode(b"one"),
            STANDARD.encode(b"two")
        );
        assert_eq!(
            decode_commits_b64_json(&json),
            vec![b"one".to_vec(), b"two".to_vec()]
        );
    }
}
