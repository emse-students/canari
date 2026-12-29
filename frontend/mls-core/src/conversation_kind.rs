//! The conversation-kind marker: the capability every new leaf advertises (phase 1), and the pinned
//! value and wire shape of the group-context extension that phase 2 will set.
//!
//! WHY. A conversation's identity (a 1:1 or a group) must come from signed MLS state, never from a
//! server-supplied label (`docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md`). openmls
//! requires EVERY member's leaf capabilities to list a group-context extension type before a group
//! may carry it (a joiner lacking it fails the Welcome with `UnsupportedExtensions`), so the type is
//! advertised by every KeyPackage and external-join leaf first; only once no supported client lacks
//! that does a group get the marker (phase 2: the creation and the read are built here, behind the
//! gate [`CONVERSATION_KIND_MARKER_OPEN`], shut until the floor and the census allow it).
//!
//! WHAT PHASE 1 DOES NOT COVER. An existing leaf never gains the type through a commit or an Update
//! (both keep the capabilities of the leaf they replace unless given explicit `LeafNodeParameters`).
//! So only leaves born from a new KeyPackage, an external join or (phase 2, gate open) a marked
//! group's creation advertise it.

use openmls::prelude::{
    Capabilities, Extension, ExtensionType, Extensions, GroupContext, Proposal, StagedCommit,
    UnknownExtension,
};

use crate::MlsError;

/// THE GATE of phase 2, a constant for the reason `FURTHER_DEVICE_SELF_JOIN_OPEN` is one: the
/// condition is a fact about the shipped clients, the same on every estate, and the commit that flips
/// it is its record. While `false`, `create_group` carries no group-context extension (a test pins
/// it). Flipping it needs the gate row of `docs/wiki/legacy-compatibility.md` to hold: the version
/// floor AND a measured zero of served KeyPackages lacking the type.
pub const CONVERSATION_KIND_MARKER_OPEN: bool = false;

/// The extension type: private range (0xF000-0xFFFF, RFC 9420 section 17.3). The only other
/// non-standard type this crate lists is `LastResort`, a registered one, so nothing collides.
pub const CONVERSATION_KIND_EXTENSION_TYPE: u16 = 0xF1CA;

/// The wire version of the marker value.
pub const CONVERSATION_KIND_VERSION: u8 = 1;

/// [`CONVERSATION_KIND_EXTENSION_TYPE`] as the openmls type.
pub fn conversation_kind_extension_type() -> ExtensionType {
    ExtensionType::Unknown(CONVERSATION_KIND_EXTENSION_TYPE)
}

/// The group-context extensions a NEW group is created with. Empty while
/// [`CONVERSATION_KIND_MARKER_OPEN`] is `false` or no `kind` is given; otherwise the marker of `kind`.
pub fn new_group_extensions(
    kind: Option<&ConversationKind>,
) -> Result<Extensions<GroupContext>, MlsError> {
    new_group_extensions_with(CONVERSATION_KIND_MARKER_OPEN, kind)
}

/// [`new_group_extensions`] with the gate given (`create_group_gated` passes it, tests open it).
/// Only a CONVERSATION says what it is: a group that is not one (a distribution or key group, a
/// community key group) is created with no `kind`, and carries no marker whatever the gate.
pub(crate) fn new_group_extensions_with(
    open: bool,
    kind: Option<&ConversationKind>,
) -> Result<Extensions<GroupContext>, MlsError> {
    let Some(kind) = kind.filter(|_| open) else {
        log::debug!("new_group_extensions: no marker, the group is not marked");
        return Ok(
            Extensions::<GroupContext>::from_vec(Vec::<Extension>::new())
                .expect("an empty extension list is valid"),
        );
    };
    log::debug!("new_group_extensions: gate open, marking the group");
    let marker = Extension::Unknown(
        CONVERSATION_KIND_EXTENSION_TYPE,
        UnknownExtension(kind.encode()),
    );
    Extensions::<GroupContext>::from_vec(vec![marker])
        .map_err(|e| MlsError::OpenMls(format!("conversation-kind marker refused: {e:?}")))
}

/// What a group's context says of its kind, read from the signed context and nowhere else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConversationKindReading {
    /// No marker: a LEGACY group (created before the marker, or while the gate was shut). Absence
    /// never means "group": a legacy DM has none either.
    Absent,
    /// A marker this build decoded.
    Marked(ConversationKind),
    /// A marker is present but this build cannot decode it (a later version, or a malformed value).
    /// Nothing is claimed from it.
    Unreadable,
}

impl ConversationKindReading {
    /// The flat form the WASM and Tauri boundaries carry: `[]` absent, `["group"]`,
    /// `["direct", a, b]` (sorted, canonical ids), `["unreadable"]`. Never branched on by prose: the
    /// TypeScript reader maps the first element to a typed union.
    pub fn to_parts(&self) -> Vec<String> {
        match self {
            Self::Absent => Vec::new(),
            Self::Marked(ConversationKind::Group) => vec!["group".to_string()],
            Self::Marked(ConversationKind::Direct(users)) => {
                let [a, b] = users.as_array();
                vec!["direct".to_string(), a.clone(), b.clone()]
            }
            Self::Unreadable => vec!["unreadable".to_string()],
        }
    }
}

/// Reads the conversation-kind marker from a group-context extension list.
pub fn read_conversation_kind(extensions: &Extensions<GroupContext>) -> ConversationKindReading {
    let Some(Extension::Unknown(_, UnknownExtension(bytes))) = extensions
        .iter()
        .find(|e| matches!(e, Extension::Unknown(t, _) if *t == CONVERSATION_KIND_EXTENSION_TYPE))
    else {
        return ConversationKindReading::Absent;
    };
    read_marker_bytes(bytes)
}

/// Decodes marker bytes (a context's or a held ledger's).
fn read_marker_bytes(bytes: &[u8]) -> ConversationKindReading {
    match ConversationKind::decode(bytes) {
        Ok(kind) => ConversationKindReading::Marked(kind),
        Err(e) => {
            log::warn!("read_conversation_kind: a marker is present but unreadable: {e}");
            ConversationKindReading::Unreadable
        }
    }
}

/// Whether a leaf's capabilities list the conversation-kind type.
pub fn capabilities_list_kind(capabilities: &Capabilities) -> bool {
    capabilities
        .extensions()
        .contains(&conversation_kind_extension_type())
}

/// The leaf capabilities of every leaf this device builds from a KeyPackage or an external join: the
/// openmls defaults, the conversation-kind type, and `LastResort` for the static fallback KeyPackage
/// (a leaf validates locally that its capabilities cover the extensions it uses, and a peer re-runs
/// that validation).
pub fn leaf_capabilities(last_resort: bool) -> Capabilities {
    log::debug!("leaf_capabilities: last_resort={last_resort}"); // log-safe: a boolean flag, never content
    let mut extensions = vec![conversation_kind_extension_type()];
    if last_resort {
        extensions.push(ExtensionType::LastResort);
    }
    Capabilities::new(None, None, Some(&extensions), None, None)
}

/// The two users of a direct conversation: canonical ids, distinct, stored sorted. Only
/// [`DirectUsers::new`] builds one, so a built value always equals its decode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectUsers([String; 2]);

impl DirectUsers {
    /// Sorts the pair; refuses the same user twice and an id that cannot be encoded.
    pub fn new(a: &str, b: &str) -> Result<Self, ConversationKindError> {
        if a == b {
            log::warn!("conversation kind: a direct marker with the same user twice");
            return Err(ConversationKindError::SameUser);
        }
        for id in [a, b] {
            if id.is_empty() || id.len() > MAX_USER_ID_LEN {
                log::warn!("conversation kind: a user id of {} bytes", id.len());
                return Err(ConversationKindError::BadUserId);
            }
        }
        let mut pair = [a.to_string(), b.to_string()];
        pair.sort();
        Ok(Self(pair))
    }

    /// The two ids, ascending.
    pub fn as_array(&self) -> &[String; 2] {
        &self.0
    }
}

/// What the marker says. Value of the group-context extension (phase 2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConversationKind {
    /// A 1:1 between exactly these two users.
    Direct(DirectUsers),
    /// A group, whatever its current size.
    Group,
}

/// Why a marker value was refused. Typed: a caller never branches on the message.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ConversationKindError {
    #[error("conversation-kind marker truncated")]
    Truncated,
    #[error("conversation-kind marker version {0} is not supported")]
    UnsupportedVersion(u8),
    #[error("conversation-kind marker kind {0} is unknown")]
    UnknownKind(u8),
    #[error("conversation-kind marker user id is empty, too long or not UTF-8")]
    BadUserId,
    #[error("conversation-kind marker has trailing bytes")]
    TrailingBytes,
    #[error("a direct conversation names two distinct users")]
    SameUser,
    #[error(
        "conversation-kind marker is not in its canonical form (unsorted ids or a padded length)"
    )]
    NotCanonical,
}

/// The longest user id a marker carries: the two-byte MLS variable-length prefix (RFC 9420 section
/// 2.1.2) tops at 16383. Ids are not bounded by a format on the server (a school login or a uuid),
/// so the one-byte form (under 64) is used when it fits and the two-byte form otherwise.
pub const MAX_USER_ID_LEN: usize = 16383;

fn push_varint(out: &mut Vec<u8>, len: usize) {
    if len < 64 {
        out.push(len as u8);
    } else {
        out.push(0x40 | (len >> 8) as u8);
        out.push((len & 0xFF) as u8);
    }
}

/// Reads one MLS varint; the minimal form only (a two-byte prefix below 64 is `NotCanonical`).
fn read_varint(bytes: &[u8]) -> Result<(usize, &[u8]), ConversationKindError> {
    let [first, rest @ ..] = bytes else {
        return Err(ConversationKindError::Truncated);
    };
    match first >> 6 {
        0 => Ok((*first as usize, rest)),
        1 => {
            let [second, rest @ ..] = rest else {
                return Err(ConversationKindError::Truncated);
            };
            let len = (((first & 0x3F) as usize) << 8) | *second as usize;
            if len < 64 {
                return Err(ConversationKindError::NotCanonical);
            }
            Ok((len, rest))
        }
        // A 4- or 8-byte prefix is a length no marker may carry, and never the minimal form.
        _ => Err(ConversationKindError::NotCanonical),
    }
}

impl ConversationKind {
    /// Builds a kind from the flat form the boundaries carry (`["group"]`, `["direct", a, b]`).
    pub fn from_parts(parts: &[String]) -> Result<Self, ConversationKindError> {
        match parts {
            [k] if k == "group" => Ok(Self::Group),
            [k, a, b] if k == "direct" => Ok(Self::Direct(DirectUsers::new(a, b)?)),
            _ => {
                log::warn!("conversation kind: {} part(s) name no kind", parts.len());
                Err(ConversationKindError::UnknownKind(u8::MAX))
            }
        }
    }

    /// Wire shape: `version: u8`, `kind: u8` (0 Direct, 1 Group), then for Direct two user ids, each
    /// an MLS variable-length prefix and the UTF-8 bytes, sorted ascending.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = vec![CONVERSATION_KIND_VERSION];
        match self {
            Self::Group => out.push(1),
            Self::Direct(users) => {
                out.push(0);
                for user in users.as_array() {
                    push_varint(&mut out, user.len());
                    out.extend_from_slice(user.as_bytes());
                }
            }
        }
        out
    }

    /// Reads a marker value; refuses anything that is not exactly what [`Self::encode`] writes.
    pub fn decode(bytes: &[u8]) -> Result<Self, ConversationKindError> {
        let refuse = |e: ConversationKindError| {
            log::warn!("conversation kind: marker refused: {e}");
            Err(e)
        };
        let [version, kind, rest @ ..] = bytes else {
            return refuse(ConversationKindError::Truncated);
        };
        if *version != CONVERSATION_KIND_VERSION {
            return refuse(ConversationKindError::UnsupportedVersion(*version));
        }
        match kind {
            1 if rest.is_empty() => Ok(Self::Group),
            1 => refuse(ConversationKindError::TrailingBytes),
            0 => {
                let mut rest = rest;
                let mut users: Vec<&str> = Vec::with_capacity(2);
                for _ in 0..2 {
                    let (len, tail) = match read_varint(rest) {
                        Ok(read) => read,
                        Err(e) => return refuse(e),
                    };
                    if len == 0 {
                        return refuse(ConversationKindError::BadUserId);
                    }
                    if tail.len() < len {
                        return refuse(ConversationKindError::Truncated);
                    }
                    let Ok(user) = std::str::from_utf8(&tail[..len]) else {
                        return refuse(ConversationKindError::BadUserId);
                    };
                    users.push(user);
                    rest = &tail[len..];
                }
                if !rest.is_empty() {
                    return refuse(ConversationKindError::TrailingBytes);
                }
                if users[0] == users[1] {
                    return refuse(ConversationKindError::SameUser);
                }
                if users[0] > users[1] {
                    return refuse(ConversationKindError::NotCanonical);
                }
                match DirectUsers::new(users[0], users[1]) {
                    Ok(pair) => Ok(Self::Direct(pair)),
                    Err(e) => refuse(e),
                }
            }
            other => refuse(ConversationKindError::UnknownKind(*other)),
        }
    }
}

/// The marker's bytes in an extension list, `None` when it holds none.
pub(crate) fn marker_bytes(extensions: &Extensions<GroupContext>) -> Option<&[u8]> {
    extensions.iter().find_map(|e| match e {
        Extension::Unknown(t, UnknownExtension(bytes))
            if *t == CONVERSATION_KIND_EXTENSION_TYPE =>
        {
            Some(bytes.as_slice())
        }
        _ => None,
    })
}

/// REFUSES, BEFORE THE MERGE, a staged commit whose GroupContextExtensions proposal adds, changes or
/// removes the marker. openmls lets any member commit such a proposal and every peer accept it, and
/// the application must judge it (as for an external Remove, `refuse_foreign_external_remove`).
/// Canari issues no GroupContextExtensions proposal, so a proposal that touches the marker is a
/// member rewriting what the creator signed; one that leaves the marker as it stands is not judged
/// here. Needed whatever the gate: the reader trusts the context, so an unmarked group must not gain
/// a marker either. Typed ([`MlsError::ConversationKindRewrite`]), logged at ERROR without content.
///
/// WHAT THIS DOES NOT COVER, AND WHY IT IS SAFE. It judges the commits of OTHER members. The sender's
/// own pending commit goes through `merge_pending_commit_for` and is not checked: it is safe only
/// because Canari builds no GroupContextExtensions proposal, so a device's own commit never touches
/// the marker. And a member's rewrite that the live path refuses can still reach a device that falls
/// behind and heals from the server's base: that is judged by the held kind
/// ([`crate::MlsManager::check_held_kind`]).
pub(crate) fn refuse_marker_rewrite(
    group: &openmls::prelude::MlsGroup,
    group_id: &str,
    staged_commit: &StagedCommit,
) -> Result<(), MlsError> {
    let current = marker_bytes(group.extensions());
    for queued in staged_commit.queued_proposals() {
        let Proposal::GroupContextExtensions(proposal) = queued.proposal() else {
            continue;
        };
        if marker_bytes(proposal.extensions()) != current {
            log::error!(
                "[CONVERSATION_KIND] REFUSED on group {group_id}: a commit rewrites the \
                 conversation-kind marker through a GroupContextExtensions proposal - nothing merged"
            );
            return Err(MlsError::ConversationKindRewrite(format!(
                "group={group_id}"
            )));
        }
    }
    Ok(())
}

impl crate::MlsManager {
    /// Records the marker `extensions` carry as the kind this device HOLDS for `group_id`, the first
    /// time it holds the group (empty bytes = held with no marker). Later calls change nothing: what
    /// a device first held is what the group is, for it. The residual limit is the first sight: a
    /// device that never held the marker (a new joiner) trusts the first context it sees.
    pub(crate) fn hold_kind(&mut self, group_id: &str, extensions: &Extensions<GroupContext>) {
        if !self.held_kinds.contains_key(group_id) {
            let held = marker_bytes(extensions)
                .map(<[u8]>::to_vec)
                .unwrap_or_default();
            log::debug!(
                "hold_kind: group {} first held, marked: {}",
                group_id.get(..8).unwrap_or(group_id),
                !held.is_empty()
            );
            self.held_kinds.insert(group_id.to_string(), held);
            self.mark_state_dirty();
        }
    }

    /// REFUSES a join of `group_id` (external commit or Welcome) whose context carries a marker other
    /// than the one this device holds for it, or none where it held one, or one where it held none.
    /// The recovery paths build the device's state from the server's base, and the server cannot
    /// read the marker: a member's rewrite that the live path refused ([`refuse_marker_rewrite`]) must
    /// not come back through a heal. Durable device state (`held_kinds`, persisted and never pruned by
    /// a forget), not a clock. A group never held passes (first sight); an honest heal passes (same
    /// marker, or none and none). Typed, logged at ERROR with the group id only.
    pub(crate) fn check_held_kind(
        &self,
        group_id: &str,
        offered: &Extensions<GroupContext>,
    ) -> Result<(), MlsError> {
        let Some(held) = self.held_kinds.get(group_id) else {
            return Ok(());
        };
        let offered = marker_bytes(offered).unwrap_or_default();
        if held.as_slice() == offered {
            return Ok(());
        }
        log::error!(
            "[CONVERSATION_KIND] REFUSED join of group {}: its context carries another \
             conversation kind than the one this device holds - nothing stored",
            group_id.get(..8).unwrap_or(group_id)
        );
        Err(MlsError::ConversationKindRewrite(format!(
            "group={group_id}"
        )))
    }

    /// Forgets what this device holds of the kind of `group_id`: for the EXPLICIT end of a conversation
    /// (deleted here, left, evicted for good) and for a throwaway group, NEVER for the forget a heal
    /// uses (the heal's base is exactly what the held kind judges). A stolen store must not list every
    /// past 1:1 peer once the marker names both users.
    pub fn release_held_kind(&mut self, group_id: &str) {
        if self.held_kinds.remove(group_id).is_some() {
            log::info!(
                "release_held_kind: group {} released",
                group_id.get(..8).unwrap_or(group_id)
            );
            self.mark_state_dirty();
        }
        self.mismatch_said.borrow_mut().remove(group_id);
    }

    /// What the signed group context of `group_id` says the conversation is. Read from the context
    /// every member agreed on at the last commit, never from a label a server carries.
    pub fn conversation_kind_of(
        &self,
        group_id: &str,
    ) -> Result<ConversationKindReading, MlsError> {
        log::debug!("conversation_kind_of: reading the group context");
        let group = self
            .groups
            .get(group_id)
            .ok_or_else(|| MlsError::GroupNotFound(group_id.to_string()))?;
        // THE HELD KIND WINS when the two differ: a group someone rewrote is never shown with the
        // rewriter's kind. (After the refusals they cannot differ; this is the last word.)
        if let Some(held) = self.held_kinds.get(group_id) {
            let held_reading = if held.is_empty() {
                ConversationKindReading::Absent
            } else {
                read_marker_bytes(held)
            };
            let context = read_conversation_kind(group.extensions());
            if context != held_reading
                && self.mismatch_said.borrow_mut().insert(group_id.to_string())
            {
                // Said once per group and session: the read runs at every sweep.
                log::error!(
                    "conversation_kind_of: group {} context differs from the held kind - the held kind is used",
                    group_id.get(..8).unwrap_or(group_id)
                );
            }
            return Ok(held_reading);
        }
        Ok(read_conversation_kind(group.extensions()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MlsManager;
    use crate::SkippedKeyPackageReason;
    use openmls::prelude::*;
    use tls_codec::Deserialize as _;

    fn device(user: &str) -> MlsManager {
        MlsManager::load_or_create(user, "dev1", None).expect("device")
    }

    fn now() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    fn lists_kind(public: &[u8]) -> bool {
        use openmls_traits::OpenMlsProvider;
        let probe = device("probe");
        let kp_in = KeyPackageIn::tls_deserialize_exact(public).expect("key package");
        let kp = kp_in
            .validate(probe.provider.crypto(), ProtocolVersion::Mls10)
            .expect("valid key package");
        capabilities_list_kind(kp.leaf_node().capabilities())
    }

    fn direct(a: &str, b: &str) -> ConversationKind {
        ConversationKind::Direct(DirectUsers::new(a, b).unwrap())
    }

    #[test]
    fn the_extension_type_is_pinned_in_the_private_range() {
        assert_eq!(CONVERSATION_KIND_EXTENSION_TYPE, 0xF1CA); // inside 0xF000..=0xFFFF
        assert_eq!(
            conversation_kind_extension_type(),
            ExtensionType::Unknown(0xF1CA)
        );
        // The decoding of the wire value, as openmls does it for a leaf's capabilities.
        assert_eq!(ExtensionType::from(0xF1CA), ExtensionType::Unknown(0xF1CA));
    }

    #[test]
    fn the_marker_wire_shape_is_pinned() {
        assert_eq!(ConversationKind::Group.encode(), vec![1, 1]);
        // version 1, kind 0, then "alice" and "bob" sorted, one-byte length prefixes; built unsorted.
        let built = direct("bob", "alice");
        let wire = [&[1u8, 0, 5][..], b"alice", &[3], b"bob"].concat();
        assert_eq!(built.encode(), wire);
        // A built value EQUALS its decode.
        assert_eq!(ConversationKind::decode(&wire).unwrap(), built);
        assert_eq!(
            ConversationKind::decode(&[1, 1]).unwrap(),
            ConversationKind::Group
        );
    }

    #[test]
    fn the_user_id_limit_is_the_two_byte_varint_and_is_pinned() {
        let a = "a".repeat(63);
        let b = "b".repeat(64);
        let c = "c".repeat(MAX_USER_ID_LEN);
        // 63 bytes: one-byte prefix; 64 bytes: two-byte prefix 0x40 0x40.
        let wire = direct(&a, &b).encode();
        assert_eq!(&wire[..3], &[1, 0, 63]);
        assert_eq!(&wire[3 + 63..3 + 63 + 2], &[0x40, 0x40]);
        assert_eq!(ConversationKind::decode(&wire).unwrap(), direct(&a, &b));
        let big = direct(&a, &c);
        assert_eq!(ConversationKind::decode(&big.encode()).unwrap(), big);
        assert_eq!(
            DirectUsers::new(&a, &"d".repeat(MAX_USER_ID_LEN + 1)),
            Err(ConversationKindError::BadUserId)
        );
        // A two-byte prefix for a short id is padding, refused.
        let padded = [&[1u8, 0, 0x40, 1][..], b"a", &[1], b"b"].concat();
        assert_eq!(
            ConversationKind::decode(&padded),
            Err(ConversationKindError::NotCanonical)
        );
    }

    #[test]
    fn a_malformed_marker_is_refused_with_a_typed_error() {
        use ConversationKindError::*;
        assert_eq!(ConversationKind::decode(&[]), Err(Truncated));
        assert_eq!(
            ConversationKind::decode(&[2, 1]),
            Err(UnsupportedVersion(2))
        );
        assert_eq!(ConversationKind::decode(&[1, 7]), Err(UnknownKind(7)));
        assert_eq!(ConversationKind::decode(&[1, 1, 0]), Err(TrailingBytes));
        assert_eq!(ConversationKind::decode(&[1, 0, 0]), Err(BadUserId));
        assert_eq!(ConversationKind::decode(&[1, 0, 9, b'a']), Err(Truncated));
        let unsorted = [&[1u8, 0, 3][..], b"bob", &[5], b"alice"].concat();
        assert_eq!(ConversationKind::decode(&unsorted), Err(NotCanonical));
        let same = [&[1u8, 0, 1][..], b"a", &[1], b"a"].concat();
        assert_eq!(ConversationKind::decode(&same), Err(SameUser));
        // A 4-byte (0b10) and an 8-byte (0b11) prefix are not a length a marker carries.
        assert_eq!(
            ConversationKind::decode(&[1, 0, 0x80, 0, 0, 1]),
            Err(NotCanonical)
        );
        assert_eq!(
            ConversationKind::decode(&[1, 0, 0xC0, 0, 0, 0, 0, 0, 0, 1]),
            Err(NotCanonical)
        );
        assert_eq!(DirectUsers::new("a", "a"), Err(SameUser));
        assert_eq!(DirectUsers::new("", "a"), Err(BadUserId));
    }

    /// THE GATE: while it is shut, a created group carries no group-context extension.
    #[test]
    fn a_new_group_carries_no_group_context_extension_while_the_gate_is_shut() {
        assert_eq!(new_group_extensions(None).unwrap().iter().count(), 0);
        let mut alice = device("alice");
        alice.create_group("g-gate".to_string()).unwrap();
        let group = alice.groups.get("g-gate").expect("group");
        assert_eq!(group.extensions().iter().count(), 0);
        // THE WIRING: the creation reads the gate (a shut gate ignores the kind, below).
        let mut bob = device("bob");
        // Open and no kind (a key group, not a conversation): created, unmarked.
        bob.create_group_gated("g-open".to_string(), true, None)
            .unwrap();
        assert_eq!(kind_of(&bob, "g-open"), ConversationKindReading::Absent);
        // Shut, a kind is ignored: the group is created exactly as before.
        bob.create_group_gated("g-shut".to_string(), false, Some(&ConversationKind::Group))
            .unwrap();
        assert_eq!(
            bob.groups
                .get("g-shut")
                .unwrap()
                .extensions()
                .iter()
                .count(),
            0
        );
        // And the creator leaf keeps the openmls defaults: it does NOT list the type.
        let own = bob.groups.get("g-shut").unwrap().own_leaf_node().unwrap();
        assert!(!capabilities_list_kind(own.capabilities()));
    }

    /// A shut gate is exactly the old creation: an odd kind (equal, empty or over-long ids) is not
    /// even parsed, so it cannot refuse a group that would ignore it.
    #[test]
    fn a_shut_gate_does_not_parse_the_kind() {
        // Through the gated entry with the gate GIVEN shut, so it asserts whatever the constant is.
        let mut alice = device("alice");
        let odd = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        for (i, parts) in [
            odd(&["direct", "a", "a"]),
            odd(&["direct", "", "b"]),
            odd(&["nonsense"]),
        ]
        .into_iter()
        .enumerate()
        {
            let gid = format!("g-odd-{i}");
            alice
                .create_group_of_kind_parts_gated(gid.clone(), &parts, false)
                .unwrap();
            assert_eq!(kind_of(&alice, &gid), ConversationKindReading::Absent);
        }
        // Open, the same odd kind IS refused, typed.
        let err = alice
            .create_group_of_kind_parts_gated(
                "g-odd-open".to_string(),
                &odd(&["direct", "a", "a"]),
                true,
            )
            .unwrap_err();
        assert!(
            matches!(err, MlsError::InvalidConversationKind(_)),
            "{err:?}"
        );
    }

    /// A member's GroupContextExtensions commit (set, flip or strip the marker) is refused BEFORE the
    /// merge on every peer, with a typed error, and the marker reads unchanged afterwards.
    #[test]
    fn a_members_group_context_commit_cannot_set_flip_or_strip_the_marker() {
        use tls_codec::Serialize as _;
        let mut alice = device("alice");
        let mut bob = device("bob");
        let gid = "g-rewrite";
        let original = ConversationKind::Group;
        alice
            .create_group_gated(gid.to_string(), true, Some(&original))
            .unwrap();
        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp[..]]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(&welcome.unwrap(), Some(&tree)).unwrap();

        let marker = |kind: &ConversationKind| {
            Extension::Unknown(
                CONVERSATION_KIND_EXTENSION_TYPE,
                UnknownExtension(kind.encode()),
            )
        };
        let required = || {
            Extension::RequiredCapabilities(RequiredCapabilitiesExtension::new(
                &[conversation_kind_extension_type()],
                &[],
                &[],
            ))
        };
        let attempts: Vec<(&str, Vec<Extension>)> = vec![
            // openmls demands the type in RequiredCapabilities to set an unknown extension: a rewriting
            // member simply adds it in the same proposal.
            ("flip", vec![required(), marker(&direct("alice", "bob"))]),
            ("strip", vec![]),
        ];
        for (what, exts) in attempts {
            // Bob (a member, not the creator) stages the commit.
            let ext = Extensions::<GroupContext>::from_vec(exts).unwrap();
            let (commit, _, _) = {
                let group = bob.groups.get_mut(gid).unwrap();
                group
                    .update_group_context_extensions(&bob.provider, ext, &bob.keypair)
                    .expect("bob stages it")
            };
            let bytes = commit.tls_serialize_detached().unwrap();
            let err = alice.process_incoming_message(gid, &bytes).expect_err(what);
            assert!(
                matches!(err, MlsError::ConversationKindRewrite(_)),
                "{what}: {err:?}"
            );
            assert_eq!(
                err.decrypt_kind(),
                crate::DecryptErrorKind::SameEpochRefusal
            );
            assert_eq!(
                kind_of(&alice, gid),
                ConversationKindReading::Marked(original.clone())
            );
            // Bob drops his staged commit: nothing was merged anywhere.
            bob.groups
                .get_mut(gid)
                .unwrap()
                .clear_pending_commit(bob.provider.storage())
                .unwrap();
        }
    }

    /// Alice and Bob in a group whose creator marked it `kind`; both hold it.
    fn pair(gid: &str, kind: Option<&ConversationKind>) -> (MlsManager, MlsManager) {
        let mut alice = device("alice");
        let mut bob = device("bob");
        match kind {
            Some(k) => alice
                .create_group_gated(gid.to_string(), true, Some(k))
                .unwrap(),
            None => alice.create_group(gid.to_string()).unwrap(),
        }
        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp[..]]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(&welcome.unwrap(), Some(&tree)).unwrap();
        (alice, bob)
    }

    /// Bob commits a GroupContextExtensions proposal rewriting the marker to `exts` and MERGES it on
    /// his side (the server accepted it: it cannot read the marker). Returns his commit bytes.
    fn bob_rewrites(bob: &mut MlsManager, gid: &str, exts: Vec<Extension>) -> Vec<u8> {
        use tls_codec::Serialize as _;
        let ext = Extensions::<GroupContext>::from_vec(exts).unwrap();
        let (commit, _, _) = bob
            .groups
            .get_mut(gid)
            .unwrap()
            .update_group_context_extensions(&bob.provider, ext, &bob.keypair)
            .expect("bob stages it");
        let bytes = commit.tls_serialize_detached().unwrap();
        bob.merge_pending_commit_for(gid).unwrap();
        bytes
    }

    fn flipped(to: &ConversationKind) -> Vec<Extension> {
        vec![
            Extension::RequiredCapabilities(RequiredCapabilitiesExtension::new(
                &[conversation_kind_extension_type()],
                &[],
                &[],
            )),
            Extension::Unknown(
                CONVERSATION_KIND_EXTENSION_TYPE,
                UnknownExtension(to.encode()),
            ),
        ]
    }

    /// THE HEAL IS NOT A WAY AROUND THE REFUSAL. The server accepted Bob's rewrite, Alice refused it
    /// live and is behind; her external rejoin from the server's base, and a re-Welcome, both carry
    /// the rewritten marker and are refused with the typed error, nothing stored, her kind held.
    #[test]
    fn a_heal_from_a_rewritten_base_is_refused_and_the_held_kind_stays() {
        let gid = "g-heal";
        let original = ConversationKind::Group;
        let (mut alice, mut bob) = pair(gid, Some(&original));
        let live = bob_rewrites(&mut bob, gid, flipped(&direct("alice", "bob")));
        assert!(matches!(
            alice.process_incoming_message(gid, &live),
            Err(MlsError::ConversationKindRewrite(_))
        ));
        // Alice heals: forget, then rejoin from Bob's base (the one the server holds at N+1).
        alice.forget_group(gid, 0);
        let info = bob.export_group_info(gid).unwrap();
        let err = alice.join_by_external_commit(&info).unwrap_err();
        assert!(
            matches!(err, MlsError::ConversationKindRewrite(_)),
            "{err:?}"
        );
        assert_eq!(
            err.decrypt_kind(),
            crate::DecryptErrorKind::SameEpochRefusal
        );
        assert!(
            !alice.groups.contains_key(gid),
            "nothing of the base is kept"
        );
        assert!(!alice.pending_external_joins.contains(gid));
        // The Welcome route: Bob drops Alice's stale leaf and re-adds a fresh package of hers.
        bob.remove_members_for_users(gid, &["alice"]).unwrap();
        bob.merge_pending_commit_for(gid).unwrap();
        let kp = alice.generate_key_package().unwrap();
        let (_, welcome, _, _) = bob.add_members_bulk(gid, &[&kp[..]]).unwrap();
        bob.merge_pending_commit_for(gid).unwrap();
        let tree = bob.export_ratchet_tree_for(gid).unwrap();
        let err = alice
            .process_welcome(&welcome.unwrap(), Some(&tree))
            .unwrap_err();
        assert!(
            matches!(err, MlsError::ConversationKindRewrite(_)),
            "{err:?}"
        );
        assert!(!alice.groups.contains_key(gid));
        // The kind she holds is still the creator's, and survives a save and a reload.
        assert_eq!(
            alice.held_kinds.get(gid).map(Vec::as_slice),
            Some(&original.encode()[..])
        );
        let restored =
            MlsManager::load_or_create("alice", "dev1", Some(alice.save_state().unwrap())).unwrap();
        assert_eq!(
            restored.held_kinds.get(gid).map(Vec::as_slice),
            Some(&original.encode()[..])
        );
    }

    /// A strip is refused the same way (the held marker against none).
    #[test]
    fn a_heal_from_a_stripped_base_is_refused() {
        let gid = "g-strip";
        let (mut alice, mut bob) = pair(gid, Some(&ConversationKind::Group));
        bob_rewrites(&mut bob, gid, vec![]);
        alice.forget_group(gid, 0);
        let info = bob.export_group_info(gid).unwrap();
        assert!(matches!(
            alice.join_by_external_commit(&info),
            Err(MlsError::ConversationKindRewrite(_))
        ));
    }

    /// AN HONEST HEAL STILL WORKS: a marked group rejoined with the same marker, and an unmarked one
    /// (none held, none in the base).
    #[test]
    fn an_honest_heal_keeps_working() {
        for kind in [Some(direct("alice", "bob")), None] {
            let gid = "g-honest";
            let (mut alice, bob) = pair(gid, kind.as_ref());
            alice.forget_group(gid, 0);
            let info = bob.export_group_info(gid).unwrap();
            let (_, commit) = alice.join_by_external_commit(&info).expect("honest heal");
            let _ = commit;
            alice.merge_pending_commit_for(gid).unwrap();
            let expected = kind.clone().map_or(
                ConversationKindReading::Absent,
                ConversationKindReading::Marked,
            );
            assert_eq!(kind_of(&alice, gid), expected);
        }
    }

    /// ADOPTION AT LOAD: a state without the ledger (written before it) adopts the kind of every held
    /// group once, marked or not, and skips a group whose external join is not merged yet.
    #[test]
    fn a_load_adopts_the_kind_of_every_held_group_but_a_pending_join() {
        let marked = direct("alice", "bob");
        let (mut alice, bob) = pair("g-marked", Some(&marked));
        alice.create_group("g-plain".to_string()).unwrap();
        // A pending external join of Alice's, not merged: Bob's group, which she never held.
        let mut carol = device("carol");
        let info = bob.export_group_info("g-marked").unwrap();
        carol.join_by_external_commit(&info).unwrap();
        // Simulate a state from before the ledger: nothing held, then a save and a reload.
        for m in [&mut alice, &mut carol] {
            m.held_kinds.clear();
            m.mark_state_dirty();
        }
        let restored =
            MlsManager::load_or_create("alice", "dev1", Some(alice.save_state().unwrap())).unwrap();
        assert_eq!(
            restored.held_kinds.get("g-marked").map(Vec::as_slice),
            Some(&marked.encode()[..])
        );
        assert_eq!(restored.held_kinds.get("g-plain"), Some(&Vec::new()));
        let carol_back =
            MlsManager::load_or_create("carol", "dev1", Some(carol.save_state().unwrap())).unwrap();
        assert!(
            !carol_back.held_kinds.contains_key("g-marked"),
            "an unmerged external join is not a group this device accepted"
        );
    }

    /// THE RECORD AT THE MERGE of a first-sight external join: nothing is held at the join (its base
    /// is nobody's word yet), the accepted join holds the marker it carried.
    #[test]
    fn a_first_sight_external_join_holds_its_kind_at_the_merge() {
        let gid = "g-first-sight";
        let kind = direct("alice", "bob");
        let (alice, _bob) = pair(gid, Some(&kind));
        let mut carol = device("carol");
        let info = alice.export_group_info(gid).unwrap();
        carol.join_by_external_commit(&info).unwrap();
        assert!(!carol.held_kinds.contains_key(gid), "not held at the join");
        carol.merge_pending_commit_for(gid).unwrap();
        assert_eq!(
            carol.held_kinds.get(gid).map(Vec::as_slice),
            Some(&kind.encode()[..])
        );
    }

    /// An explicit end releases the held kind; a heal's forget does not.
    #[test]
    fn only_an_explicit_release_forgets_the_held_kind() {
        let gid = "g-release";
        let (mut alice, _bob) = pair(gid, Some(&direct("alice", "bob")));
        alice.forget_group(gid, 0);
        assert!(
            alice.held_kinds.contains_key(gid),
            "a forget is a heal's first half"
        );
        alice.release_held_kind(gid);
        assert!(!alice.held_kinds.contains_key(gid));
    }

    /// The reader prefers the held kind: where the context and the ledger differ (no refusal path lets
    /// that in, so it is set by hand here) the held kind is what is shown.
    #[test]
    fn the_held_kind_wins_over_a_differing_context() {
        let gid = "g-prefer";
        let (mut alice, _bob) = pair(gid, Some(&ConversationKind::Group));
        let held = direct("alice", "bob");
        alice.held_kinds.insert(gid.to_string(), held.encode());
        assert_eq!(kind_of(&alice, gid), ConversationKindReading::Marked(held));
        alice.held_kinds.insert(gid.to_string(), Vec::new());
        assert_eq!(kind_of(&alice, gid), ConversationKindReading::Absent);
    }

    /// A GroupContextExtensions commit that leaves the marker as it stands is not this check's
    /// business (Canari issues none, but openmls's own validation judges it).
    #[test]
    fn a_context_commit_keeping_the_marker_is_not_refused_here() {
        use tls_codec::Serialize as _;
        let mut alice = device("alice");
        let mut bob = device("bob");
        let gid = "g-keep";
        let kind = ConversationKind::Group;
        alice
            .create_group_gated(gid.to_string(), true, Some(&kind))
            .unwrap();
        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp[..]]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(&welcome.unwrap(), Some(&tree)).unwrap();
        let same = Extensions::<GroupContext>::from_vec(vec![
            Extension::RequiredCapabilities(RequiredCapabilitiesExtension::new(
                &[conversation_kind_extension_type()],
                &[],
                &[],
            )),
            Extension::Unknown(
                CONVERSATION_KIND_EXTENSION_TYPE,
                UnknownExtension(kind.encode()),
            ),
        ])
        .unwrap();
        let (commit, _, _) = bob
            .groups
            .get_mut(gid)
            .unwrap()
            .update_group_context_extensions(&bob.provider, same, &bob.keypair)
            .unwrap();
        let bytes = commit.tls_serialize_detached().unwrap();
        alice
            .process_incoming_message(gid, &bytes)
            .expect("kept marker merges");
        assert_eq!(kind_of(&alice, gid), ConversationKindReading::Marked(kind));
    }

    /// PHASE 1: every KeyPackage a device publishes lists the type, the fallback as well as the pool.
    #[test]
    fn every_new_key_package_lists_the_conversation_kind_type() {
        let alice = device("alice");
        assert!(lists_kind(&alice.generate_key_package().unwrap()));
        assert!(lists_kind(
            &alice.generate_last_resort_key_package().unwrap().public
        ));
        for p in alice.generate_key_packages(2).unwrap() {
            assert!(lists_kind(&p.public));
        }
    }

    /// The manager's own answer (the remint's trigger) agrees with the capabilities of the bytes.
    #[test]
    fn the_manager_tells_a_legacy_package_from_a_current_one() {
        let alice = device("alice");
        let current = alice.generate_key_package().unwrap();
        let legacy_one_time = alice.build_key_package_with(false, false).unwrap().public;
        let legacy_fallback = alice.build_key_package_with(true, false).unwrap().public;
        assert!(alice.key_package_lists_conversation_kind(&current).unwrap());
        assert!(
            !alice
                .key_package_lists_conversation_kind(&legacy_one_time)
                .unwrap()
        );
        assert!(
            !alice
                .key_package_lists_conversation_kind(&legacy_fallback)
                .unwrap()
        );
        assert!(
            alice
                .key_package_lists_conversation_kind(&[1, 2, 3])
                .is_err()
        );
    }

    /// The old-style package really lacks it (so the next tests prove something).
    #[test]
    fn an_old_style_key_package_does_not_list_it() {
        let alice = device("alice");
        assert!(!lists_kind(
            &alice.build_key_package_with(false, false).unwrap().public
        ));
        assert!(!lists_kind(
            &alice.build_key_package_with(true, false).unwrap().public
        ));
    }

    /// An old client's KeyPackage still joins an unmarked group, and so does a new one; the old-style
    /// member then processes the commit that adds a new-style package.
    #[test]
    fn an_old_style_member_joins_and_processes_the_add_of_a_new_style_package() {
        let mut alice = device("alice");
        let mut bob = device("bob-old");
        let mut carol = device("carol-new");
        let gid = "g-unmarked";
        alice.create_group(gid.to_string()).unwrap();
        let old = bob.build_key_package_with(false, false).unwrap().public;
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&old[..]]).expect("add old");
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(&welcome.expect("welcome"), Some(&tree))
            .expect("old-style joins");

        let new = carol.generate_key_package().unwrap();
        let (commit, welcome, _, _) = alice.add_members_bulk(gid, &[&new[..]]).expect("add new");
        alice.merge_pending_commit_for(gid).unwrap();
        bob.process_incoming_message(gid, &commit)
            .expect("the old-style member processes the add of a new-style package");
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        carol
            .process_welcome(&welcome.expect("welcome"), Some(&tree))
            .expect("new-style joins");
        assert_eq!(bob.get_epoch(gid).unwrap(), alice.get_epoch(gid).unwrap());
    }

    /// The external-join leaf lists the type (reverting `welcome.rs` to `Capabilities::default()`
    /// fails here), and an old-style member processes that external commit.
    #[test]
    fn the_external_join_leaf_lists_the_type_and_an_old_style_member_processes_it() {
        let mut alice = device("alice");
        let mut bob = device("bob-old");
        let gid = "g-external-kind";
        alice.create_group(gid.to_string()).unwrap();
        let old = bob.build_key_package_with(false, false).unwrap().public;
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&old[..]]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(&welcome.unwrap(), Some(&tree)).unwrap();

        let info = alice.export_group_info(gid).unwrap();
        let mut carol = device("carol-new");
        let (_, commit) = carol.join_by_external_commit(&info).expect("external join");
        let own = carol
            .groups
            .get(gid)
            .expect("group")
            .own_leaf_node()
            .expect("own leaf");
        assert!(
            capabilities_list_kind(own.capabilities()),
            "the external-join leaf must advertise the conversation-kind type"
        );
        bob.process_incoming_message(gid, &commit)
            .expect("the old-style member processes the external commit");
        alice.process_incoming_message(gid, &commit).unwrap();
        carol.merge_pending_commit_for(gid).unwrap();
        assert_eq!(bob.get_epoch(gid).unwrap(), carol.get_epoch(gid).unwrap());
    }

    /// TURNOVER: a held fallback built before phase 1 is not republished (a fresh one is minted), a
    /// fallback with the type is, and the pre-phase-1 packages are listed and counted.
    #[test]
    fn a_held_fallback_lacking_the_type_is_not_republished_and_the_pool_is_listed() {
        let alice = device("alice");
        let now = now();
        alice.build_key_package_with(true, false).unwrap();
        alice.build_key_package_with(false, false).unwrap();
        assert!(
            alice
                .existing_last_resort_key_package(now)
                .unwrap()
                .is_none(),
            "a legacy fallback must not be reused"
        );
        assert_eq!(alice.key_packages_lacking_kind().unwrap().len(), 2);
        assert_eq!(alice.key_package_census_at(now).unwrap().without_kind, 2);

        let fresh = alice.generate_last_resort_key_package().unwrap();
        let reused = alice
            .existing_last_resort_key_package(now)
            .unwrap()
            .expect("the fresh fallback is reused");
        assert_eq!(reused.public, fresh.public);
        assert!(lists_kind(&reused.public));
        assert_eq!(alice.key_packages_lacking_kind().unwrap().len(), 2);
        assert_eq!(alice.key_package_census_at(now).unwrap().without_kind, 2);
    }

    fn kind_of(m: &MlsManager, gid: &str) -> ConversationKindReading {
        m.conversation_kind_of(gid).expect("group held")
    }

    /// PHASE 2, gate open: a Direct marker is in the signed context, the creator leaf lists the type,
    /// and an invitee with a current package joins and reads the SAME marker.
    #[test]
    fn an_open_gate_marks_a_direct_group_and_the_invitee_reads_it() {
        let mut alice = device("alice");
        let mut bob = device("bob");
        let gid = "g-direct";
        let kind = direct("bob", "alice");
        alice
            .create_group_gated(gid.to_string(), true, Some(&kind))
            .expect("marked creation");
        assert_eq!(
            kind_of(&alice, gid),
            ConversationKindReading::Marked(kind.clone())
        );
        let own = alice.groups.get(gid).unwrap().own_leaf_node().unwrap();
        assert!(
            capabilities_list_kind(own.capabilities()),
            "creator leaf lists the type"
        );

        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp[..]]).expect("add");
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(&welcome.unwrap(), Some(&tree))
            .expect("joins");
        assert_eq!(kind_of(&bob, gid), ConversationKindReading::Marked(kind));
        assert_eq!(
            kind_of(&bob, gid).to_parts(),
            vec!["direct".to_string(), "alice".to_string(), "bob".to_string()]
        );
    }

    /// A Group marker survives a membership change (the context is carried by every later epoch).
    #[test]
    fn a_group_marker_survives_a_commit() {
        let mut alice = device("alice");
        let mut bob = device("bob");
        let mut carol = device("carol");
        let gid = "g-group";
        alice
            .create_group_gated(gid.to_string(), true, Some(&ConversationKind::Group))
            .unwrap();
        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp[..]]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(&welcome.unwrap(), Some(&tree)).unwrap();
        let kp = carol.generate_key_package().unwrap();
        let (commit, welcome, _, _) = alice.add_members_bulk(gid, &[&kp[..]]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        bob.process_incoming_message(gid, &commit).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        carol
            .process_welcome(&welcome.unwrap(), Some(&tree))
            .unwrap();
        for m in [&alice, &bob, &carol] {
            assert_eq!(
                kind_of(m, gid),
                ConversationKindReading::Marked(ConversationKind::Group)
            );
            assert_eq!(kind_of(m, gid).to_parts(), vec!["group".to_string()]);
        }
    }

    /// An old-style KeyPackage (no capability) cannot be added to a marked group: openmls refuses
    /// the Add, so a marked group never silently loses its marker for a member.
    #[test]
    fn a_marked_group_refuses_an_old_style_key_package() {
        let mut alice = device("alice");
        let bob = device("bob-old");
        let gid = "g-refuse";
        alice
            .create_group_gated(gid.to_string(), true, Some(&direct("alice", "bob-old")))
            .unwrap();
        let old = bob.build_key_package_with(false, false).unwrap().public;
        assert!(alice.add_members_bulk(gid, &[&old[..]]).is_err());
    }

    /// A marked group leaves an old-style package out with a TYPED reason and still adds the current
    /// ones in the same commit (openmls would refuse the whole Add otherwise); no group is made
    /// unmarked to fit it.
    #[test]
    fn a_marked_group_skips_an_old_style_package_with_a_typed_reason() {
        let mut alice = device("alice");
        let bob_old = device("bob-old");
        let carol = device("carol-new");
        let gid = "g-typed-skip";
        alice
            .create_group_gated(gid.to_string(), true, Some(&direct("alice", "carol-new")))
            .unwrap();
        let old = bob_old.build_key_package_with(false, false).unwrap().public;
        let new = carol.generate_key_package().unwrap();
        let (_, _, added, skipped) = alice
            .add_members_bulk(gid, &[&old[..], &new[..]])
            .expect("the current package is still added");
        assert_eq!(added, vec![1]);
        assert_eq!(skipped.len(), 1);
        assert_eq!(skipped[0].index, 0);
        assert_eq!(
            skipped[0].reason,
            SkippedKeyPackageReason::ConversationKindUnsupported
        );
        assert_eq!(skipped[0].reason.as_str(), "conversation-kind-unsupported");
        assert_eq!(
            kind_of(&alice, gid),
            ConversationKindReading::Marked(direct("alice", "carol-new"))
        );
    }

    /// The commit that skipped a legacy package still welcomes the others: two current devices are
    /// added next to one skipped, and a joiner processes the Welcome and reads the marker.
    #[test]
    fn two_added_and_one_skipped_still_welcome_a_joiner() {
        let mut alice = device("alice");
        let bob_old = device("bob-old");
        let mut carol = device("carol-new");
        let mut dave = device("dave-new");
        let gid = "g-two-one";
        let kind = direct("alice", "carol-new");
        alice
            .create_group_gated(gid.to_string(), true, Some(&kind))
            .unwrap();
        let old = bob_old.build_key_package_with(false, false).unwrap().public;
        let c = carol.generate_key_package().unwrap();
        let d = dave.generate_key_package().unwrap();
        let (_, welcome, added, skipped) = alice
            .add_members_bulk(gid, &[&c[..], &old[..], &d[..]])
            .expect("the two current packages are added");
        assert_eq!(added, vec![0, 2]);
        assert_eq!(skipped.len(), 1);
        assert_eq!(skipped[0].index, 1);
        assert_eq!(
            skipped[0].reason,
            SkippedKeyPackageReason::ConversationKindUnsupported
        );
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        let welcome = welcome.expect("welcome");
        carol
            .process_welcome(&welcome, Some(&tree))
            .expect("carol joins");
        dave.process_welcome(&welcome, Some(&tree))
            .expect("dave joins");
        assert_eq!(kind_of(&carol, gid), ConversationKindReading::Marked(kind));
        assert_eq!(carol.get_epoch(gid).unwrap(), alice.get_epoch(gid).unwrap());
    }

    /// A device ALREADY in the tree is a dedup, not a capability skip, whatever its package lists:
    /// re-adding it (alone) reports AlreadyMember and no typed skip.
    #[test]
    fn an_already_member_is_not_reported_as_a_capability_skip() {
        let mut alice = device("alice");
        let mut carol = device("carol-new");
        let gid = "g-dedup";
        alice
            .create_group_gated(gid.to_string(), true, Some(&direct("alice", "carol-new")))
            .unwrap();
        let kp = carol.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp[..]]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        carol
            .process_welcome(&welcome.unwrap(), Some(&tree))
            .unwrap();
        // The same identity again, now under a legacy-style package: it is a member first.
        let legacy = carol.build_key_package_with(false, false).unwrap().public;
        let err = alice.add_members_bulk(gid, &[&legacy[..]]).unwrap_err();
        assert!(matches!(err, MlsError::AlreadyMember(_)), "{err:?}");
    }

    /// INERT WHILE SHUT: an unmarked group (every group while the gate is shut) judges nobody on the
    /// capability, so the old-style package is added and nothing is skipped.
    #[test]
    fn an_unmarked_group_never_skips_on_the_conversation_kind() {
        let mut alice = device("alice");
        let bob_old = device("bob-old");
        let gid = "g-shut";
        alice
            .create_group_gated(gid.to_string(), false, Some(&direct("alice", "bob-old")))
            .unwrap();
        assert_eq!(kind_of(&alice, gid), ConversationKindReading::Absent);
        let old = bob_old.build_key_package_with(false, false).unwrap().public;
        let (_, _, added, skipped) = alice.add_members_bulk(gid, &[&old[..]]).expect("added");
        assert_eq!(added, vec![0]);
        assert!(skipped.is_empty());
    }

    /// Absence is LEGACY, not "group": an unmarked group reads `Absent`, an unknown group errors, and
    /// a present marker this build cannot decode is `Unreadable`, never a guess.
    #[test]
    fn absence_is_legacy_and_an_undecodable_marker_is_unreadable() {
        let mut alice = device("alice");
        alice.create_group("g-legacy".to_string()).unwrap();
        assert_eq!(kind_of(&alice, "g-legacy"), ConversationKindReading::Absent);
        assert!(kind_of(&alice, "g-legacy").to_parts().is_empty());
        assert!(alice.conversation_kind_of("nope").is_err());
        for bad in [vec![9u8, 1], vec![1u8, 7], vec![]] {
            let ext = Extensions::<GroupContext>::from_vec(vec![Extension::Unknown(
                CONVERSATION_KIND_EXTENSION_TYPE,
                UnknownExtension(bad),
            )])
            .unwrap();
            assert_eq!(
                read_conversation_kind(&ext),
                ConversationKindReading::Unreadable
            );
        }
        assert_eq!(
            ConversationKindReading::Unreadable.to_parts(),
            vec!["unreadable"]
        );
    }
}
