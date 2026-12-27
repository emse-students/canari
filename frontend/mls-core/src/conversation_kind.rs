//! The conversation-kind marker: the capability every new leaf advertises (phase 1), and the pinned
//! value and wire shape of the group-context extension that phase 2 will set.
//!
//! WHY. A conversation's identity (a 1:1 or a group) must come from signed MLS state, never from a
//! server-supplied label (`docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md`). openmls
//! requires EVERY member's leaf capabilities to list a group-context extension type before a group
//! may carry it (a joiner lacking it fails the Welcome with `UnsupportedExtensions`), so the type is
//! advertised by every KeyPackage and external-join leaf first; only once no supported client lacks
//! that does a group get the marker (phase 2, NOT built here: nothing creates or reads a marker yet).
//!
//! WHAT PHASE 1 DOES NOT COVER. The creator leaf in `group.rs::create_group` still uses the openmls
//! defaults, and an existing leaf never gains the type through a commit or an Update (both keep the
//! capabilities of the leaf they replace unless given explicit `LeafNodeParameters`). So only leaves
//! born from a new KeyPackage or an external join advertise it.

use openmls::prelude::{Capabilities, Extension, ExtensionType, Extensions, GroupContext};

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
/// [`CONVERSATION_KIND_MARKER_OPEN`] is `false`; phase 2 builds the marker here (and must set the
/// creator leaf's capabilities in `create_group` along with it, see the module doc).
pub fn new_group_extensions() -> Result<Extensions<GroupContext>, MlsError> {
    new_group_extensions_with(CONVERSATION_KIND_MARKER_OPEN)
}

/// [`new_group_extensions`] with the gate given (`create_group_gated` passes it, tests open it).
pub(crate) fn new_group_extensions_with(open: bool) -> Result<Extensions<GroupContext>, MlsError> {
    if open {
        log::error!("new_group_extensions: the marker gate is open but phase 2 is not built");
        return Err(MlsError::OpenMls(
            "conversation-kind marker gate open but not built".to_string(),
        ));
    }
    log::debug!("new_group_extensions: gate shut, no group-context extension");
    Ok(
        Extensions::<GroupContext>::from_vec(Vec::<Extension>::new())
            .expect("an empty extension list is valid"),
    )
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MlsManager;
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
        assert_eq!(new_group_extensions().unwrap().iter().count(), 0);
        let mut alice = device("alice");
        alice.create_group("g-gate".to_string()).unwrap();
        let group = alice.groups.get("g-gate").expect("group");
        assert_eq!(group.extensions().iter().count(), 0);
        // THE WIRING: the creation reads the gate. Open, it refuses and creates nothing.
        let mut bob = device("bob");
        assert!(bob.create_group_gated("g-open".to_string(), true).is_err());
        assert!(!bob.groups.contains_key("g-open"));
        bob.create_group_gated("g-shut".to_string(), false).unwrap();
        assert_eq!(
            bob.groups
                .get("g-shut")
                .unwrap()
                .extensions()
                .iter()
                .count(),
            0
        );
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
}
