use openmls::prelude::*;
use tls_codec::Deserialize as TlsDeserialize;

use crate::MlsError;
use crate::state::MlsManager;

/// Sender-ratchet tolerance for incoming application messages, shared by group
/// creation and Welcome processing so both decrypt bursts identically.
///
/// OpenMLS defaults to `(out_of_order_tolerance = 5, maximum_forward_distance = 1000)`.
/// A tolerance of 5 is far too small for chat: sending a dozen messages at once, combined
/// with multi-path delivery (realtime publish + pending queue + FCM + native requeue),
/// routinely delivers generations out of order by more than 5. Once the secret tree
/// ratchets past a generation and drops its key, that message yields
/// `SecretTreeError(TooDistantInThePast)` and can NEVER be decrypted - it is then wrongly
/// queued for retry, looping forever. Keeping a wide past window (2000) lets out-of-order
/// bursts decrypt cleanly. `maximum_forward_distance` is bounded (2000) to cap the keys
/// derived when catching up after a real gap. Both values bound memory (~48 B per kept key
/// per sender per epoch, with `max_past_epochs(2)`).
///
/// This is a LOCAL decryption setting: it does not need to match across members and only
/// governs how this device tolerates reordering/replay. It is baked into a group's config
/// at creation/join time, so it only affects groups created or (re)joined after this change.
/// The bucket every application message this device SEALS is rounded to (owner, 2026-12-30: the server
/// sees rounded sizes). openmls pads the private message's content to a multiple of it, and the
/// receiver strips it, so nothing is read or ignored by hand. The same value pads a Graine plaintext
/// (`frontend/src/lib/utils/graine/payloadPadding.ts`). openmls persists it in each group's config, so
/// a group created or joined before it carries `padding_size = 0`: `MlsManager::load_or_create` applies
/// it to every held group on load ([`padded_configuration`]), once and idempotently.
pub const MESSAGE_PADDING_BYTES: usize = 256;

/**
 * The group's runtime configuration with the message padding applied, or `None` when it already
 * carries it. Every other setting (ratchet window, wire format, past epochs, ratchet-tree extension)
 * is kept exactly: the configuration is round-tripped through its own serde form with the one field
 * replaced, because openmls offers no setter for the rest of what it persists.
 *
 * A group created or joined by a build older than the padding persisted `padding_size = 0` and keeps
 * sending unpadded for ever, whereas the page tells members that an up-to-date app rounds sizes
 * (owner, 2026-12-30, docs/wiki/protocols/message-size-padding.md).
 *
 * @param current - The configuration the group was loaded with.
 */
pub(crate) fn padded_configuration(
    current: &MlsGroupJoinConfig,
) -> Result<Option<MlsGroupJoinConfig>, MlsError> {
    if current.padding_size() == MESSAGE_PADDING_BYTES {
        return Ok(None);
    }
    let mut value = serde_json::to_value(current)
        .map_err(|e| MlsError::OpenMls(format!("padding config encode: {e}")))?;
    let Some(fields) = value.as_object_mut() else {
        return Err(MlsError::OpenMls(
            "padding config is not an object".to_string(),
        ));
    };
    fields.insert("padding_size".to_string(), MESSAGE_PADDING_BYTES.into());
    let padded: MlsGroupJoinConfig = serde_json::from_value(value)
        .map_err(|e| MlsError::OpenMls(format!("padding config decode: {e}")))?;
    Ok(Some(padded))
}

pub(crate) fn sender_ratchet_config() -> SenderRatchetConfiguration {
    SenderRatchetConfiguration::new(2000, 2000)
}

impl MlsManager {
    // --- B. CRÉATION DE GROUPE ---

    /// Creates a fresh MLS group with the given ID.
    /// Recovers an orphan already in OpenMLS storage into `self.groups` and THEN returns
    /// Err("GroupAlreadyExists"), so the caller learns it has a usable group rather than a
    /// failure: the one handler (`setupMessageHandler`) forgets the storage and re-joins.
    pub fn create_group(&mut self, group_id_str: String) -> Result<(), MlsError> {
        self.create_group_gated(
            group_id_str,
            crate::conversation_kind::CONVERSATION_KIND_MARKER_OPEN,
            None,
        )
    }

    /// [`Self::create_group`] for a conversation that says what it IS: a 1:1 between two users or a
    /// group. `kind` is signed into the group context when the marker gate is open (and the creator
    /// leaf advertises the type); while it is shut the group is created exactly as `create_group`
    /// creates it.
    pub fn create_group_of_kind(
        &mut self,
        group_id_str: String,
        kind: &crate::conversation_kind::ConversationKind,
    ) -> Result<(), MlsError> {
        self.create_group_gated(
            group_id_str,
            crate::conversation_kind::CONVERSATION_KIND_MARKER_OPEN,
            Some(kind),
        )
    }

    /// [`Self::create_group_of_kind`] from the flat form the boundaries carry. THE GATE IS READ FIRST:
    /// shut, the parts are not even parsed (a malformed or odd kind cannot refuse a creation that
    /// ignores it), so a shut gate is exactly the old `create_group`.
    pub fn create_group_of_kind_parts(
        &mut self,
        group_id_str: String,
        parts: &[String],
    ) -> Result<(), MlsError> {
        self.create_group_of_kind_parts_gated(
            group_id_str,
            parts,
            crate::conversation_kind::CONVERSATION_KIND_MARKER_OPEN,
        )
    }

    /// [`Self::create_group_of_kind_parts`] with the gate given (tests).
    pub(crate) fn create_group_of_kind_parts_gated(
        &mut self,
        group_id_str: String,
        parts: &[String],
        marker_gate_open: bool,
    ) -> Result<(), MlsError> {
        if !marker_gate_open {
            log::debug!("create_group_of_kind_parts: gate shut, kind ignored");
            return self.create_group_gated(group_id_str, false, None);
        }
        let kind = crate::conversation_kind::ConversationKind::from_parts(parts)
            .map_err(MlsError::InvalidConversationKind)?;
        self.create_group_gated(group_id_str, true, Some(&kind))
    }

    /// [`Self::create_group`] with the marker gate given, so a test can open it without editing the
    /// constant (and prove the creation really reads it).
    pub(crate) fn create_group_gated(
        &mut self,
        group_id_str: String,
        marker_gate_open: bool,
        kind: Option<&crate::conversation_kind::ConversationKind>,
    ) -> Result<(), MlsError> {
        let group_id = GroupId::from_slice(group_id_str.as_bytes());

        // Align Ciphersuite with generate_key_package
        // The group-context extensions: none while `CONVERSATION_KIND_MARKER_OPEN` is false.
        let extensions =
            crate::conversation_kind::new_group_extensions_with(marker_gate_open, kind)?;
        let mut group_config = MlsGroupCreateConfig::builder()
            .ciphersuite(Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519)
            .with_group_context_extensions(extensions)
            .use_ratchet_tree_extension(true)
            .max_past_epochs(2)
            .padding_size(MESSAGE_PADDING_BYTES)
            .sender_ratchet_configuration(sender_ratchet_config());
        if marker_gate_open && kind.is_some() {
            // The creator's leaf must list the extension the group carries (a leaf validates that
            // locally and every peer re-runs it); the openmls defaults do not.
            group_config =
                group_config.capabilities(crate::conversation_kind::leaf_capabilities(false));
        }
        let group_config = group_config.build();

        let credential_with_key = CredentialWithKey {
            credential: self.credential.clone().into(),
            signature_key: self.keypair.public().into(),
        };

        // Create the group using the provider and forcing the GROUP ID
        let result = MlsGroup::new_with_group_id(
            &self.provider,
            &self.keypair,
            &group_config,
            group_id.clone(),
            credential_with_key,
        );

        match result {
            Ok(group) => {
                // The creator watches the group from its first epoch: its tree holds this device
                // alone (`crate::member_sightings`).
                let door = self.admission.get(&group_id_str).copied();
                self.device_trust.record_sightings(
                    &group_id_str,
                    group.epoch().as_u64(),
                    &crate::device_trust::leaf_keys(&group),
                    door,
                );
                // Held from creation, conversation or key group alike (the load adopts every held group
                // anyway, and the state must not change shape across a reload); a throwaway group is
                // released by its drop (`release`), a key group by its end.
                self.hold_kind(&group_id_str, group.extensions());
                // The creator holds the group from epoch 0: every frame of it is ours to read.
                self.record_join_epoch(&group_id_str, 0);
                self.groups.insert(group_id_str, group);
                self.mark_state_dirty();
                Ok(())
            }
            Err(e) => {
                let err_str = format!("{:?}", e);
                if err_str.contains("GroupAlreadyExists") {
                    // Orphan state: the group lives in OpenMLS storage (from a previous session)
                    // but was not loaded into self.groups (e.g. after forget_group without a full
                    // save, or a partial state deserialization). Recover it so that send_message
                    // can use it, then signal GroupAlreadyExists so callers can skip re-bootstrap.
                    match MlsGroup::load(self.provider.storage(), &group_id) {
                        Ok(Some(recovered)) => {
                            log::info!(
                                "create_group: {} recovered from orphan OpenMLS storage",
                                group_id_str
                            );
                            // NO SIGHTING from this tree: it is whatever storage kept (a refused
                            // external join's GroupInfo tree included), not a tree this device
                            // accepted (`crate::member_sightings`).
                            // THE KIND IT CARRIES IS JUDGED LIKE A JOIN'S: storage may hold a refused
                            // external join's base, whose marker must not become the held one.
                            self.check_held_kind(&group_id_str, recovered.extensions())?;
                            self.hold_kind(&group_id_str, recovered.extensions());
                            // Held in an earlier session: its first join is unknown here.
                            self.record_join_epoch(
                                &group_id_str,
                                crate::welcome::JOIN_EPOCH_UNKNOWN,
                            );
                            self.groups.insert(group_id_str.clone(), recovered);
                            self.mark_state_dirty();
                        }
                        _ => {
                            log::warn!(
                                "create_group: GroupAlreadyExists for {} but load failed",
                                group_id_str
                            );
                        }
                    }
                }
                Err(MlsError::OpenMls(format!("Creation error: {:?}", e)))
            }
        }
    }

    pub fn get_known_groups(&self) -> Vec<String> {
        self.groups.keys().cloned().collect()
    }

    /// Returns the current MLS epoch of a group (u64).
    pub fn get_epoch(&self, group_id: &str) -> Result<u64, MlsError> {
        let group = self
            .groups
            .get(group_id)
            .ok_or_else(|| MlsError::OpenMls(format!("Group {} not found", group_id)))?;
        Ok(group.epoch().as_u64())
    }

    /// Whether this device is still a member of the group.
    ///
    /// False exactly when a Remove commit naming our own leaf has been applied. It is the fact the
    /// eviction policy is built on: it is knowable the moment the commit merges, it never flips
    /// back (a re-add produces a NEW group state via Welcome), and it costs nothing to ask - so no
    /// caller has any excuse to discover an eviction by attempting a send. A group absent from the
    /// map is NOT reported as evicted: never-joined and removed-from are different states, and
    /// only the second one is authoritative about membership.
    pub fn is_group_active(&self, group_id: &str) -> Result<bool, MlsError> {
        let group = self
            .groups
            .get(group_id)
            .ok_or_else(|| MlsError::GroupNotFound(group_id.to_string()))?;
        Ok(group.is_active())
    }

    /// Parse the MLS epoch from raw message bytes without decrypting anything.
    /// Both PrivateMessage and PublicMessage carry the epoch in cleartext in their header.
    /// Returns None if the bytes cannot be parsed as a valid MLS message.
    pub fn parse_message_epoch(message_bytes: &[u8]) -> Option<u64> {
        let msg_in = match MlsMessageIn::tls_deserialize(&mut &message_bytes[..]) {
            Ok(m) => m,
            Err(_) => return None,
        };
        let protocol_message: ProtocolMessage = match msg_in.extract() {
            MlsMessageBodyIn::PublicMessage(m) => m.into(),
            MlsMessageBodyIn::PrivateMessage(m) => m.into(),
            _ => return None,
        };
        Some(protocol_message.epoch().as_u64())
    }

    /// `(frame epoch, held epoch)` when `message_bytes` names an epoch AHEAD of a group this state
    /// holds and is still a member of - read from the frame's cleartext header, nothing decrypted
    /// and no ratchet key consumed. `None` for a group not held, a frame that does not parse, a frame
    /// at or behind the held epoch, and a group this device was REMOVED from: the frames that keep
    /// arriving there are ahead by construction (the group commits on without us), and they are
    /// `Evicted` - refused for good, never a gap a catch-up or a resync could close.
    ///
    /// THE ONE COPY of the question every caller asks before it hands a frame to MLS: the
    /// foreground's queue-for-resync (`recevoir_message_bytes`) and the push path's commit catch-up
    /// (`background.rs`). The foreground's own copy did not check membership, so an evicted group's
    /// frame was queued as a gap with a "resync" no resync could answer.
    pub fn frame_epoch_ahead(&self, group_id: &str, message_bytes: &[u8]) -> Option<(u64, u64)> {
        let group = self.groups.get(group_id)?;
        if !group.is_active() {
            return None;
        }
        let held = group.epoch().as_u64();
        let msg = Self::parse_message_epoch(message_bytes)?;
        (msg > held).then_some((msg, held))
    }

    /// Parse the group id a framed MLS message names, without decrypting anything - the twin of
    /// [`Self::parse_message_epoch`]: both PrivateMessage and PublicMessage carry it in clear.
    ///
    /// What a shut phone checks before it joins a key group from a push (channel-encryption
    /// section 26): the seed frame the salon message carries must be a frame OF the group the push
    /// names, or the push is not a reason to join that group. Returns None for anything that is not
    /// a framed protocol message (a Welcome, a GroupInfo, garbage).
    pub fn parse_message_group_id(message_bytes: &[u8]) -> Option<String> {
        let msg_in = MlsMessageIn::tls_deserialize(&mut &message_bytes[..]).ok()?;
        let protocol_message: ProtocolMessage = match msg_in.extract() {
            MlsMessageBodyIn::PublicMessage(m) => m.into(),
            MlsMessageBodyIn::PrivateMessage(m) => m.into(),
            _ => return None,
        };
        Some(String::from_utf8_lossy(protocol_message.group_id().as_slice()).to_string())
    }

    /// Deletes the persistent OpenMLS state for a group from the storage provider (best-effort).
    ///
    /// Required before any re-Welcome on the SAME group_id: without this,
    /// `StagedWelcome::new_from_welcome` reads the storage provider and refuses to overwrite
    /// an already-present group (`GroupAlreadyExists`), permanently blocking the
    /// "forget + re-Welcome" recovery. Does not touch the device's identity or KeyPackages.
    pub(crate) fn delete_group_from_storage(&self, group_id: &str) {
        let group_id_key = GroupId::from_slice(group_id.as_bytes());
        if let Ok(Some(mut orphan)) = MlsGroup::load(self.provider.storage(), &group_id_key)
            && let Err(e) = orphan.delete(self.provider.storage())
        {
            log::warn!(
                "delete_group_from_storage: deletion of {} failed: {:?}",
                group_id,
                e
            );
        }
    }

    /// Forgets the local MLS state of a group: in-memory AND persistent OpenMLS storage.
    /// `min_epoch`: minimum epoch a Welcome must reach to be accepted (protects against a
    /// stale re-Welcome on a diverged branch). Pass 0 to impose no minimum.
    ///
    /// Storage is purged (not just the in-memory HashMap) because OpenMLS rejects a
    /// re-Welcome on a group_id still present in the storage provider (`GroupAlreadyExists`).
    /// Without this purge, the "forget + re-Welcome" recovery never converges.
    pub fn forget_group(&mut self, group_id: &str, min_epoch: u64) {
        // A group held and never recorded keeps an UNKNOWN first join, so its heal cannot write the
        // heal's epoch as the first one. A refused external join was never entered: no mark.
        if self.groups.contains_key(group_id) && !self.pending_external_joins.contains(group_id) {
            self.record_join_epoch(group_id, crate::welcome::JOIN_EPOCH_UNKNOWN);
        }
        self.groups.remove(group_id);
        self.drop_pending_submission(group_id);
        self.drop_owed_welcome(group_id);
        self.pending_external_joins.remove(group_id);
        self.device_trust.forget_unseeded(group_id);
        // The lineage this device held is gone: its sightings are no evidence for the next one
        // (`crate::member_sightings`). The pins and departures stay (below).
        self.device_trust
            .forget_sightings(group_id, "the group was forgotten");
        // NO PRUNING HERE: a forget is also the first half of a forget-and-re-Welcome HEAL, and a pin
        // dropped now would be re-written from whatever tree the re-Welcome brings. The pins and the
        // departures are bounded at load, past their cap only (`load_or_create`).
        self.drop_graine_run(group_id);
        // The admission classification IS pruned: unlike a pin it carries nothing a re-Welcome could
        // get wrong, and a key group healed this way is unclassified until its next registration opens it
        // again - which, while the rule is disarmed, merges exactly the commits `open` would.
        self.forget_admission_policy(group_id);
        if min_epoch > 0 {
            self.forgotten_group_min_epochs
                .insert(group_id.to_string(), min_epoch);
        } else {
            // A key even at 0 (no constraint): the forgotten group is what an older build's rewrite
            // cannot lose track of, so the load still marks its first join UNKNOWN.
            self.forgotten_group_min_epochs
                .entry(group_id.to_string())
                .or_insert(0);
        }
        self.delete_group_from_storage(group_id);
        log::info!(
            "forget_group: group {} forgotten (memory + storage, min_epoch={}, re-Welcome expected)",
            group_id,
            min_epoch
        );
        self.mark_state_dirty();
    }
}

#[cfg(test)]
mod padding_tests {
    use super::*;

    /// The configuration a build older than the padding persisted for a group it created.
    fn unpadded(current: &MlsGroupJoinConfig) -> MlsGroupJoinConfig {
        let mut value = serde_json::to_value(current).unwrap();
        value
            .as_object_mut()
            .unwrap()
            .insert("padding_size".to_string(), 0.into());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_padded_configuration_is_left_alone() {
        let padded = MlsGroupJoinConfig::builder()
            .padding_size(MESSAGE_PADDING_BYTES)
            .build();
        assert!(padded_configuration(&padded).unwrap().is_none());
    }

    #[test]
    fn padding_is_applied_and_every_other_setting_kept() {
        let old = MlsGroupJoinConfig::builder()
            .padding_size(0)
            .sender_ratchet_configuration(sender_ratchet_config())
            .use_ratchet_tree_extension(true)
            .max_past_epochs(5)
            .build();
        let fixed = padded_configuration(&old).unwrap().expect("must change");
        assert_eq!(fixed.padding_size(), MESSAGE_PADDING_BYTES);
        let mut expected = old.clone();
        expected = unpadded_to_padded(expected);
        assert_eq!(fixed, expected);
    }

    fn unpadded_to_padded(config: MlsGroupJoinConfig) -> MlsGroupJoinConfig {
        let mut value = serde_json::to_value(&config).unwrap();
        value
            .as_object_mut()
            .unwrap()
            .insert("padding_size".to_string(), MESSAGE_PADDING_BYTES.into());
        serde_json::from_value(value).unwrap()
    }

    /// THE REVIEW'S CASE: a group created without padding, saved, reloaded, then sends rounded sizes.
    #[test]
    fn a_group_held_without_padding_is_padded_when_it_is_loaded() {
        let gid = "0b1f6a3e-7c2d-4e59-9a8b-1c2d3e4f5a6b";
        let mut alice = MlsManager::load_or_create("alice", "dev1", None).unwrap();
        alice.create_group(gid.to_string()).unwrap();
        {
            let group = alice.groups.get_mut(gid).unwrap();
            let old = unpadded(group.configuration());
            group
                .set_configuration(alice.provider.storage(), &old)
                .unwrap();
            assert_eq!(group.configuration().padding_size(), 0);
        }
        alice.mark_state_dirty();
        let small = alice.send_message(gid, &[1u8; 10]).unwrap();
        let text = alice.send_message(gid, &[2u8; 120]).unwrap();
        assert_ne!(small.len(), text.len(), "the fixture must start unpadded");

        let state = alice.save_state().unwrap();
        let mut reloaded =
            MlsManager::load_or_create("alice", "dev1", Some(state.clone())).unwrap();
        assert_eq!(
            reloaded
                .groups
                .get(gid)
                .unwrap()
                .configuration()
                .padding_size(),
            MESSAGE_PADDING_BYTES
        );
        // PERSISTED, not only held in memory: the openmls storage (what the saved state carries and the
        // next load reads back) holds the padded configuration. A set that skipped the storage write
        // would pass the assertion above and fail this one.
        let stored = MlsGroup::load(
            reloaded.provider.storage(),
            &GroupId::from_slice(gid.as_bytes()),
        )
        .unwrap()
        .expect("group is in storage");
        assert_eq!(stored.configuration().padding_size(), MESSAGE_PADDING_BYTES);
        let a = reloaded.send_message(gid, &[1u8; 10]).unwrap();
        let b = reloaded.send_message(gid, &[2u8; 120]).unwrap();
        assert_eq!(a.len(), b.len(), "a reloaded group rounds its sizes");

        // Idempotent: loading what was just saved changes nothing.
        let again =
            MlsManager::load_or_create("alice", "dev1", Some(reloaded.save_state().unwrap()))
                .unwrap();
        assert_eq!(
            again
                .groups
                .get(gid)
                .unwrap()
                .configuration()
                .padding_size(),
            MESSAGE_PADDING_BYTES
        );
    }
}
