use openmls::prelude::*;
use openmls::treesync::RatchetTreeIn;
use tls_codec::{Deserialize as TlsDeserialize, Serialize as TlsSerialize};

use crate::MlsError;
use crate::group::sender_ratchet_config;
use crate::state::MlsManager;

impl MlsManager {
    /// Export a self-contained GroupInfo (WITH the ratchet tree extension) for `group_id`, in the
    /// standard `MlsMessageOut` wire form. The delivery service stores the latest one per group and
    /// serves it - only to authorized members - so a member lacking local MLS state can rejoin via
    /// an external commit (see [[Self::join_by_external_commit]]) without waiting for a peer Welcome.
    /// Because `with_ratchet_tree=true`, the joiner needs nothing but this blob.
    pub fn export_group_info(&self, group_id: &str) -> Result<Vec<u8>, MlsError> {
        let group = self
            .groups
            .get(group_id)
            .ok_or(MlsError::GroupNotFound(group_id.to_string()))?;
        group
            .export_group_info(self.provider.crypto(), &self.keypair, true)
            .map_err(|e| MlsError::OpenMls(format!("export_group_info: {:?}", e)))?
            .tls_serialize_detached()
            .map_err(|e| MlsError::OpenMls(e.to_string()))
    }

    /// What an external commit built on this served GroupInfo would bring in, read off its tree
    /// (2026-10-27; three answers since 2026-11-25, the admission fix-forward's slice 1):
    ///
    /// - [`ExternalJoinStanding::OwnLeaf`]: the tree holds THIS device's own leaf - the commit
    ///   replaces it (a device rejoining after losing its state);
    /// - [`ExternalJoinStanding::FurtherDevice`]: a leaf of this device's USER and none of its own -
    ///   a FURTHER DEVICE OF A MEMBER;
    /// - [`ExternalJoinStanding::NoLeafOfUser`]: no leaf of the user at all - the entry no member
    ///   made, which every member's `judge_external_commit` names `Uninvited`.
    ///
    /// THE SAME FACT A MEMBER'S `observe_merged_commit` READS, from the same tree (its
    /// `member_already_present`): a further device entering by itself is announced there exactly
    /// like a device a member added (`DeviceEvent::announces_new_device`, owner 2026-10-31), and a
    /// user with no leaf is the entry the admission rule judges. So the joiner states, BEFORE it
    /// builds, the very class its members will put the commit in - the discriminator carried to
    /// where the decision is made. Read off the unverified tree: the commit built on it is verified
    /// by OpenMLS, and a tree that lies only changes which door an honest device takes.
    ///
    /// Decided again on every attempt, since every retry fetches a fresh GroupInfo.
    pub fn external_join_standing(
        &self,
        group_info_bytes: &[u8],
    ) -> Result<ExternalJoinStanding, MlsError> {
        let leaves = served_tree_identities(group_info_bytes)?;
        let own = String::from_utf8_lossy(self.credential.identity()).to_string();
        let mut sibling = false;
        for identity in leaves.iter().flatten() {
            if crate::device_trust::same_identity(identity, &own) {
                return Ok(ExternalJoinStanding::OwnLeaf);
            }
            sibling |= crate::device_trust::same_user(identity, &own);
        }
        // Said by the caller, which logs the standing with the group it is for (`externalJoin`).
        Ok(if sibling {
            ExternalJoinStanding::FurtherDevice
        } else {
            ExternalJoinStanding::NoLeafOfUser
        })
    }

    /// Every leaf's credential identity (`userId:deviceId`) in the tree of a served GroupInfo, in leaf
    /// order, read BEFORE anything is built: the facts "Mes notes" is decided on, so a group the
    /// server merely LABELLED self is never joined unless every leaf is this account's. A leaf whose
    /// credential cannot be read is reported as the empty string, which names no user and so can
    /// never pass for this account's (`treeIsOnlyUser`, `leafIdentity.ts`).
    ///
    /// Read off the unverified tree, like [`Self::external_join_standing`]: this only decides whether
    /// an honest device builds a commit at all; the commit itself is verified by OpenMLS. Changes no
    /// state and touches no key.
    pub fn external_join_tree_identities(
        &self,
        group_info_bytes: &[u8],
    ) -> Result<Vec<String>, MlsError> {
        Ok(served_tree_identities(group_info_bytes)?
            .into_iter()
            .map(Option::unwrap_or_default)
            .collect())
    }

    /// Join a group via an external commit, using a GroupInfo served by the delivery service. Builds
    /// the external commit (which adds THIS device's own leaf) and inserts the resulting group
    /// locally. openmls 0.9 MERGES the commit inside `ExternalCommitBuilder::finalize`, so the group
    /// is already at the epoch its commit creates and holds no openmls pending commit; "not yet
    /// merged" is this crate's `pending_external_joins` marker, persisted in the sealed state. The
    /// caller submits the returned commit for server epoch validation, then calls
    /// `merge_pending_commit_for` on accept, which ends the marker and pins the tree. There is no
    /// prior epoch to fall back to, so on reject the group is dropped whole
    /// (`clear_pending_commit_for` forgets it) and the join is rebuilt from a fresher GroupInfo
    /// (self-service retry - this is what replaces the CAS/successor dance). Pinned by
    /// `external_join_pending_tests.rs`.
    /// Returns `(group_id, commit_bytes)`. Refuses a group already held locally (a concurrent
    /// Welcome may have landed first) with [`MlsError::GroupAlreadyHeld`], BEFORE anything is built;
    /// rung-2 callers `forget_group` before calling.
    pub fn join_by_external_commit(
        &mut self,
        group_info_bytes: &[u8],
    ) -> Result<(String, Vec<u8>), MlsError> {
        // The served GroupInfo is an MlsMessageOut wire blob -> parse back to a VerifiableGroupInfo.
        let verifiable_group_info = match MlsMessageIn::tls_deserialize(&mut &group_info_bytes[..])
        {
            Ok(msg_in) => match msg_in.extract() {
                MlsMessageBodyIn::GroupInfo(gi) => gi,
                _ => return Err(MlsError::InvalidData),
            },
            Err(_) => return Err(MlsError::InvalidData),
        };

        // A GROUP ALREADY HELD IS REFUSED BEFORE ANYTHING IS BUILT, and the order is the whole fix.
        // `ExternalCommitBuilder::finalize` writes the joined group into the provider's storage
        // under the group id - the SAME rows the live group is persisted in - so a guard placed
        // after it (where this one used to sit) left the in-memory group intact and its durable
        // rows overwritten: the next save carried the external join's group, and the next load
        // resurrected it in place of the live one. Reached when a Welcome installs the group while
        // a recovery for it is already on its way to this call (review of #2466). The id is read
        // off the GroupInfo, unverified - which is enough to REFUSE: a wrong id refuses a join
        // that would have failed verification anyway, and touches nothing.
        let target_id =
            String::from_utf8_lossy(verifiable_group_info.group_id().as_slice()).to_string();
        if self.groups.contains_key(&target_id) {
            return Err(MlsError::GroupAlreadyHeld(target_id));
        }
        // THE KIND THIS DEVICE HELD FOR THE GROUP IS NOT REWRITTEN BY ITS HEAL: refused before
        // anything is built, so nothing of the base is stored (`check_held_kind`).
        self.check_held_kind(
            &target_id,
            verifiable_group_info.group_context().extensions(),
        )?;

        let group_config = MlsGroupJoinConfig::builder()
            .use_ratchet_tree_extension(true)
            .max_past_epochs(2)
            .padding_size(crate::group::MESSAGE_PADDING_BYTES)
            .sender_ratchet_configuration(sender_ratchet_config())
            .build();

        let credential_with_key = CredentialWithKey {
            credential: self.credential.clone().into(),
            signature_key: self.keypair.public().into(),
        };

        // The ratchet tree travels inside the GroupInfo (exported with_ratchet_tree=true) -> no
        // explicit ratchet_tree needed. The builder API replaces the deprecated
        // join_by_external_commit (OpenMLS >= 0.7.1).
        let leaf_node_parameters = LeafNodeParameters::builder()
            .with_capabilities(crate::conversation_kind::leaf_capabilities(false))
            .with_extensions(Extensions::default())
            .build();

        // ONE MEMBER'S ELAPSED LIFETIME MUST NOT REFUSE EVERYONE ELSE THE GROUP.
        //
        // A leaf carries a lifetime only when it was built from a KeyPackage and has never been
        // updated since, and ours last 84 days. Validating those while IMPORTING a ratchet tree
        // means that on day 85 a member who simply stopped running - a device wiped, reinstalled or
        // abandoned, which nothing will ever update - makes `join_by_external_commit` fail for
        // every other member, permanently, with an error naming a leaf the joiner has no power over.
        // Measured on prod 2026-09-11: `Lifetime { not_before: 1781347172, not_after: 1788608372 }`
        // on one member's tauri device, expired six days earlier, refusing rung 2 for a conversation
        // whose other participants were all present and healthy.
        //
        // Refusing an EXPIRED KEY PACKAGE at admission is the real check and it is untouched -
        // `validate_leaf_node` still forces `Verify` on every Add - so what is dropped here is the
        // re-litigation of an admission decision the group already took, epochs ago, against a
        // clock that has moved since. RFC 9420 7.3 recommends the tree check and acknowledges in
        // the same breath that it causes exactly this; OpenMLS says so too, at the check itself,
        // and exposes this builder for it (openmls#1810). Both halves are pinned by
        // `tests/expired_leaf_in_tree.rs`: remove either skip and two of its three tests fail with
        // the production error.
        let (group, commit_message_bundle) = MlsGroup::external_commit_builder()
            .with_aad(b"".to_vec())
            .with_config(group_config.clone())
            .skip_lifetime_validation()
            .build_group(&self.provider, verifiable_group_info, credential_with_key)
            .map_err(|e| MlsError::OpenMls(format!("join_by_external_commit: {:?}", e)))?
            .leaf_node_parameters(leaf_node_parameters)
            .load_psks(self.provider.storage())
            .map_err(|e| MlsError::OpenMls(format!("join_by_external_commit load_psks: {:?}", e)))?
            .build(
                self.provider.rand(),
                self.provider.crypto(),
                &self.keypair,
                |_| true,
            )
            .map_err(|e| MlsError::OpenMls(format!("join_by_external_commit build: {:?}", e)))?
            .finalize(&self.provider)
            .map_err(|e| MlsError::OpenMls(format!("join_by_external_commit finalize: {:?}", e)))?;

        let (commit_msg_out, _welcome, _group_info) = commit_message_bundle.into_contents();

        let group_id = String::from_utf8_lossy(group.group_id().as_slice()).to_string();

        let commit = commit_msg_out
            .tls_serialize_detached()
            .map_err(|e| MlsError::OpenMls(e.to_string()))?;

        // THE TREE IS PINNED AT THE MERGE, NOT HERE: it came from a GroupInfo the server served, and
        // a join the server refuses is forgotten. `merge_pending_commit_for` pins it once accepted.
        self.pending_external_joins.insert(group_id.clone());
        // NO JOIN EPOCH IS RECORDED HERE: a join the server refuses is forgotten (`forget_group`),
        // and a record written now would survive it. `merge_pending_commit_for` records it once the
        // server took the join.

        self.groups.insert(group_id.clone(), group);
        self.mark_state_dirty();
        Ok((group_id, commit))
    }

    /// Epoch-monotonic reload guard - the strictest invariant, shared by every context that
    /// replaces the live manager with one rebuilt from a persisted snapshot (native foreground
    /// resume, background engines). The mirror of the TS `swapClientMonotonic` (WebMlsService):
    /// a reload is only safe if every group the LIVE manager (`self`) holds is still present in
    /// `candidate` at an epoch >= the live one. Returns false (keep the live state) if any live
    /// group would disappear or move to a LOWER epoch, so a stale snapshot can never regress the
    /// epoch - the root-cause-1 invariant enforced at the reload boundary. [[C2]]
    pub fn reload_is_monotonic(&self, candidate: &MlsManager) -> bool {
        for gid in self.get_known_groups() {
            let Ok(live_epoch) = self.get_epoch(&gid) else {
                continue;
            };
            let ok = matches!(candidate.get_epoch(&gid), Ok(cand) if cand >= live_epoch);
            if !ok {
                log::warn!(
                    "[RELOAD] refused: group {}... would regress (live epoch={}, candidate absent-or-lower) - keeping live state",
                    gid.chars().take(8).collect::<String>(),
                    live_epoch
                );
                return false;
            }
        }
        true
    }

    // --- C2. REJOINDRE UN GROUPE (Traitement Welcome) ---

    pub fn process_welcome(
        &mut self,
        welcome_bytes: &[u8],
        ratchet_tree_bytes: Option<&[u8]>,
    ) -> Result<String, MlsError> {
        // Attempt to deserialize as MlsMessageIn first (standard), then fallback to raw Welcome
        let welcome = match MlsMessageIn::tls_deserialize(&mut &welcome_bytes[..]) {
            Ok(msg_in) => match msg_in.extract() {
                MlsMessageBodyIn::Welcome(w) => w,
                // If successfully parsed as MlsMessage but not Welcome, it's invalid for this context
                _ => return Err(MlsError::InvalidData),
            },
            Err(_) => {
                // Fallback: Try raw Welcome
                Welcome::tls_deserialize(&mut &welcome_bytes[..])
                    .map_err(|_| MlsError::InvalidData)?
            }
        };

        let group_config = MlsGroupJoinConfig::builder()
            .use_ratchet_tree_extension(true)
            .max_past_epochs(2)
            .padding_size(crate::group::MESSAGE_PADDING_BYTES)
            .sender_ratchet_configuration(sender_ratchet_config())
            .build();

        // If ratchet tree is provided externally (e.g. via specific server endpoint), deserialize it
        // Otherwise pass None (OpenMLS can often reconstruct or it might be in the Welcome extension)
        let ratchet_tree = if let Some(rt_bytes) = ratchet_tree_bytes {
            // Deserialize the ratchet tree nodes
            Some(
                RatchetTreeIn::tls_deserialize(&mut &rt_bytes[..])
                    .map_err(|_| MlsError::InvalidData)?,
            )
        } else {
            None
        };

        // Important: build_from_welcome consumes the welcome message and initializes the group.
        //
        // The builder form is used for ONE reason: `skip_lifetime_validation`, for the whole of the
        // argument made at `join_by_external_commit` above. A Welcome carries the same ratchet tree
        // and is validated the same way, so the same elapsed leaf that refuses an external join
        // refuses the Welcome sent to repair it - the two paths out of a missing group, closed by
        // one member who stopped running. Fixing only the path whose failure was observed would
        // have left the other to be found the same way, by reading somebody's console.
        let built =
            StagedWelcome::build_from_welcome(&self.provider, &group_config, welcome.clone());
        // openmls (0.9.2, `new_from_welcome` -> `keys_for_welcome`) deletes the one-time private
        // bundle the Welcome was addressed to INSIDE `build_from_welcome`, before the checks that can
        // still refuse it (HPKE decrypt, PSKs, GroupInfo decrypt, capabilities, ciphersuite). A
        // consumed KeyPackage never serves again, so the snapshot cache must hear of the deletion
        // whatever the outcome, or `save_state` returns a snapshot still holding the dead bundle and
        // a reload resurrects it for 84 days. Over-invalidating only costs a rebuild.
        log::debug!(
            "process_welcome: build_from_welcome answered ({}); the snapshot is marked stale (a bundle may have been consumed)",
            if built.is_ok() { "ok" } else { "refused" }
        );
        self.mark_state_dirty();
        let mut join_builder = built
            .map_err(|e| {
                MlsError::OpenMls(format!(
                    "Join error (welcome): {:?} [n_secrets={}]",
                    e,
                    welcome.secrets().len()
                ))
            })?
            .skip_lifetime_validation();
        if let Some(rt) = ratchet_tree {
            join_builder = join_builder.with_ratchet_tree(rt);
        }
        let staged_welcome = join_builder.build().map_err(|e| {
            MlsError::OpenMls(format!(
                "Join error (staged): {:?} [n_secrets={}]",
                e,
                welcome.secrets().len()
            ))
        })?;

        // group_id and epoch are readable from the StagedWelcome context WITHOUT writing
        // anything to storage. `into_group` (which persists via .store()) is intentionally
        // deferred until AFTER the guards: a rejected Welcome (parallel or stale) must never
        // leave an orphan group in the storage provider - a group that `self.groups` does not
        // reference, that leaks indefinitely and blocks every future legitimate re-Welcome with
        // `GroupAlreadyExists`. Before this fix, into_group ran before the guards.
        let group_id =
            String::from_utf8_lossy(staged_welcome.group_context().group_id().as_slice())
                .to_string();
        let welcome_epoch = staged_welcome.group_context().epoch().as_u64();

        // ── Guard 1: group already active in memory ────────────────────────────
        //
        // A "parallel" Welcome (two devices commit simultaneously at the same epoch)
        // must NOT overwrite the in-memory state: that would corrupt the key schedule
        // and produce AeadErrors on all subsequent messages.
        //
        // Exception: if the Welcome is at epoch 0, it necessarily comes from a group the
        // SENDER created fresh - the only thing that produces epoch 0 - so the previous tree
        // is discarded and the new one is authoritative: replace the state.
        if let Some(existing) = self.groups.get(&group_id) {
            let existing_epoch = existing.epoch().as_u64();
            if welcome_epoch == 0 && existing_epoch > 0 {
                // Legitimate re-bootstrap - overwrite the old state.
                // The min_epoch guard is also cleared: a reset to 0 removes any
                // epoch constraint from a previous recovery.
                log::info!(
                    "process_welcome: re-bootstrap detected for {} (epoch {} -> 0) - replacing state",
                    group_id,
                    existing_epoch
                );
                self.forgotten_group_min_epochs.remove(&group_id);
                // On laisse tomber vers self.groups.insert() ci-dessous.
            } else {
                // Parallel or duplicate Welcome - keep the in-memory state.
                log::info!(
                    "process_welcome: group {} already active (epoch={}) - Welcome ignored (new epoch={})",
                    group_id,
                    existing_epoch,
                    welcome_epoch
                );
                return Ok(group_id);
            }
        }

        // ── Guard 2: min_epoch constraint after a forget_group ─────────────
        //
        // If forgetGroup(groupId, N) was called during an epoch recovery,
        // reject Welcomes with epoch < N (diverged branch).
        // Same exception: epoch 0 = re-bootstrap -> lift the constraint.
        if let Some(&min_ep) = self.forgotten_group_min_epochs.get(&group_id) {
            if welcome_epoch == 0 {
                // Re-bootstrap: the min_epoch constraint is lifted.
                log::info!(
                    "process_welcome: epoch-0 Welcome for {} - clearing min_epoch={} guard",
                    group_id,
                    min_ep
                );
                self.forgotten_group_min_epochs.remove(&group_id);
            } else if welcome_epoch < min_ep {
                log::warn!(
                    "process_welcome: Welcome rejected for {} - epoch {} < minimum expected {}",
                    group_id,
                    welcome_epoch,
                    min_ep
                );
                return Err(MlsError::OpenMls(format!(
                    "Welcome stale: epoch {} < min_epoch {}",
                    welcome_epoch, min_ep
                )));
            } else {
                self.forgotten_group_min_epochs.remove(&group_id);
            }
        }

        // THE KIND THIS DEVICE HELD FOR THE GROUP IS NOT REWRITTEN BY ITS HEAL, judged on the staged
        // context BEFORE the storage is written (`check_held_kind`): a refused Welcome leaves nothing.
        self.check_held_kind(&group_id, staged_welcome.group_context().extensions())?;

        // Guards passed - now persist the group (into_group -> store) and register it in memory.
        // This is the only point where the storage provider is written for this Welcome.
        let group = staged_welcome
            .into_group(&self.provider)
            .map_err(|e| MlsError::OpenMls(format!("Join error (into_group): {:?}", e)))?;

        // Every identity in the tree this Welcome hands over is pinned on first sight, and a changed
        // key for one pinned already is recorded - see `crate::device_trust`.
        let own_identity = String::from_utf8_lossy(self.credential.identity()).to_string();
        let door = self.admission.get(&group_id).copied();
        self.device_trust.observe_joined_tree(
            &group_id,
            welcome_epoch,
            &crate::device_trust::leaf_keys(&group),
            &own_identity,
            door,
        );

        self.hold_kind(&group_id, group.extensions());
        self.record_join_epoch(&group_id, welcome_epoch);
        self.groups.insert(group_id.clone(), group);
        self.mark_state_dirty();

        Ok(group_id)
    }
}

/// The credential identity of every leaf of the ratchet tree a served GroupInfo carries, in leaf
/// order (`None` for a leaf whose credential cannot be read). The one parse behind
/// [`MlsManager::external_join_standing`] and [`MlsManager::external_join_tree_identities`].
fn served_tree_identities(group_info_bytes: &[u8]) -> Result<Vec<Option<String>>, MlsError> {
    let info = match MlsMessageIn::tls_deserialize(&mut &group_info_bytes[..]) {
        Ok(msg_in) => match msg_in.extract() {
            MlsMessageBodyIn::GroupInfo(gi) => gi,
            _ => return Err(MlsError::InvalidData),
        },
        Err(_) => return Err(MlsError::InvalidData),
    };
    let Some(tree) = info.extensions().ratchet_tree() else {
        log::warn!(
            "[EXTERNAL_JOIN] the served GroupInfo carries no ratchet tree - nothing to read"
        );
        return Err(MlsError::InvalidData);
    };
    Ok(tree
        .ratchet_tree()
        .leaves()
        .map(|leaf| crate::members::credential_identity(leaf.credential()).ok())
        .collect())
}

/// What an external commit would bring into a group, read off the tree of the GroupInfo it is built
/// on ([`MlsManager::external_join_standing`]): the joiner's own statement of the class every
/// member's admission verdict will put the commit in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalJoinStanding {
    /// The tree holds this device's own leaf: the commit replaces it.
    OwnLeaf,
    /// The tree holds a leaf of this device's user and none of its own: a further device of a
    /// member.
    FurtherDevice,
    /// The tree holds no leaf of this device's user: an entry no member made.
    NoLeafOfUser,
}

impl ExternalJoinStanding {
    /// The wire word the WASM and Tauri bindings hand the TypeScript client
    /// (`ExternalJoinStanding` in `IMlsService.ts`, read by `parseExternalJoinStanding`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OwnLeaf => "own-leaf",
            Self::FurtherDevice => "further-device",
            Self::NoLeafOfUser => "no-leaf-of-user",
        }
    }
}

/// The join epoch of a group this device already held before the record existed (or whose record an
/// older build dropped): its first join is unknown, so no frame is ever judged "before" it.
pub(crate) const JOIN_EPOCH_UNKNOWN: u64 = u64::MAX;

impl MlsManager {
    /// Records the epoch this device FIRST joined `group_id` at. Later joins (a heal re-joins) change
    /// nothing: what a device could read before its first join is the question, and a re-join
    /// forgets frames the device once was entitled to. Durable device state, not a clock.
    pub(crate) fn record_join_epoch(&mut self, group_id: &str, epoch: u64) {
        if self.joined_epochs.contains_key(group_id) {
            log::debug!(
                "record_join_epoch: group {} already has its first join epoch, kept",
                group_id.get(..8).unwrap_or(group_id)
            );
            return;
        }
        log::debug!(
            "record_join_epoch: group {} first joined at epoch {}",
            group_id.get(..8).unwrap_or(group_id),
            epoch
        );
        self.joined_epochs.insert(group_id.to_string(), epoch);
        self.mark_state_dirty();
    }

    /// True when `msg_epoch` is below the epoch this device first joined `group_id` at, read from
    /// the recorded join epoch (0 for a creator). A group with no record, or marked
    /// `JOIN_EPOCH_UNKNOWN` (held before the field existed, or its record dropped by an older build),
    /// answers false: unknown is never "provably before".
    pub fn frame_predates_join(&self, group_id: &str, msg_epoch: u64) -> bool {
        crate::messaging::frame_predates_join(self.joined_epochs.get(group_id).copied(), msg_epoch)
    }
}
