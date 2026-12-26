//! The conversation-kind marker: the capability every new leaf advertises (phase 1), and the pinned
//! value and wire shape of the group-context extension that phase 2 will set.
//!
//! WHY. A conversation's identity (a 1:1 or a group) must come from signed MLS state, never from a
//! server-supplied label (`docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md`). openmls
//! requires EVERY member's leaf capabilities to list a group-context extension type before a group
//! may carry it (a joiner lacking it fails the Welcome with `UnsupportedExtensions`), so the type is
//! advertised by every KeyPackage and external-join leaf first; only once no supported client lacks
//! that does a group get the marker (phase 2, NOT built here: nothing creates or reads a marker yet).

use openmls::prelude::{Capabilities, ExtensionType};

/// The extension type: private range (0xF000-0xFFFF, RFC 9420 section 17.3). The only other
/// non-standard type this crate lists is `LastResort`, a registered one, so nothing collides.
pub const CONVERSATION_KIND_EXTENSION_TYPE: u16 = 0xF1CA;

/// The wire version of the marker value.
pub const CONVERSATION_KIND_VERSION: u8 = 1;

/// [`CONVERSATION_KIND_EXTENSION_TYPE`] as the openmls type.
pub fn conversation_kind_extension_type() -> ExtensionType {
    ExtensionType::Unknown(CONVERSATION_KIND_EXTENSION_TYPE)
}

/// The leaf capabilities of every leaf this device builds: the openmls defaults, the conversation-kind
/// type, and `LastResort` for the static fallback KeyPackage (a leaf validates locally that its
/// capabilities cover the extensions it uses, and a peer re-runs that validation).
pub fn leaf_capabilities(last_resort: bool) -> Capabilities {
    log::debug!("leaf_capabilities: last_resort={last_resort}");
    let mut extensions = vec![conversation_kind_extension_type()];
    if last_resort {
        extensions.push(ExtensionType::LastResort);
    }
    Capabilities::new(None, None, Some(&extensions), None, None)
}

/// What the marker says. Value of the group-context extension (phase 2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConversationKind {
    /// A 1:1 between exactly these two canonical user ids, stored sorted.
    Direct { users: [String; 2] },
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
    #[error("conversation-kind marker user id is empty or longer than 63 bytes")]
    BadUserId,
    #[error("conversation-kind marker has trailing bytes")]
    TrailingBytes,
    #[error("a direct conversation names two distinct users")]
    SameUser,
}

impl ConversationKind {
    /// Wire shape: `version: u8`, `kind: u8` (0 Direct, 1 Group), then for Direct two user ids, each a
    /// one-byte MLS variable-length prefix (1..=63) and the UTF-8 bytes, sorted ascending.
    pub fn encode(&self) -> Result<Vec<u8>, ConversationKindError> {
        let mut out = vec![CONVERSATION_KIND_VERSION];
        match self {
            Self::Group => out.push(1),
            Self::Direct { users } => {
                if users[0] == users[1] {
                    log::warn!("conversation kind: a direct marker with the same user twice");
                    return Err(ConversationKindError::SameUser);
                }
                out.push(0);
                let mut sorted = users.clone();
                sorted.sort();
                for user in &sorted {
                    let bytes = user.as_bytes();
                    if bytes.is_empty() || bytes.len() > 63 {
                        log::warn!("conversation kind: a user id of {} bytes", bytes.len());
                        return Err(ConversationKindError::BadUserId);
                    }
                    out.push(bytes.len() as u8);
                    out.extend_from_slice(bytes);
                }
            }
        }
        Ok(out)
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
                let mut users = Vec::with_capacity(2);
                for _ in 0..2 {
                    let [len, tail @ ..] = rest else {
                        return refuse(ConversationKindError::Truncated);
                    };
                    let len = *len as usize;
                    if len == 0 || len > 63 {
                        return refuse(ConversationKindError::BadUserId);
                    }
                    if tail.len() < len {
                        return refuse(ConversationKindError::Truncated);
                    }
                    let Ok(user) = std::str::from_utf8(&tail[..len]) else {
                        return refuse(ConversationKindError::BadUserId);
                    };
                    users.push(user.to_string());
                    rest = &tail[len..];
                }
                if !rest.is_empty() {
                    return refuse(ConversationKindError::TrailingBytes);
                }
                if users[0] >= users[1] {
                    // Equal, or not sorted: not what `encode` writes.
                    return refuse(ConversationKindError::SameUser);
                }
                let b = users.pop().expect("two users");
                let a = users.pop().expect("two users");
                Ok(Self::Direct { users: [a, b] })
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

    fn lists_kind(public: &[u8]) -> bool {
        use openmls_traits::OpenMlsProvider;
        let probe = device("probe");
        let kp_in = KeyPackageIn::tls_deserialize_exact(public).expect("key package");
        let kp = kp_in
            .validate(probe.provider.crypto(), ProtocolVersion::Mls10)
            .expect("valid key package");
        kp.leaf_node()
            .capabilities()
            .extensions()
            .contains(&conversation_kind_extension_type())
    }

    #[test]
    fn the_extension_type_is_pinned_in_the_private_range() {
        assert_eq!(CONVERSATION_KIND_EXTENSION_TYPE, 0xF1CA); // inside 0xF000..=0xFFFF
        assert_eq!(
            conversation_kind_extension_type(),
            ExtensionType::Unknown(0xF1CA)
        );
    }

    #[test]
    fn the_marker_wire_shape_is_pinned() {
        assert_eq!(ConversationKind::Group.encode().unwrap(), vec![1, 1]);
        let direct = ConversationKind::Direct {
            users: ["bob".into(), "alice".into()],
        };
        // version 1, kind 0, then "alice" and "bob" sorted, one-byte length prefixes.
        assert_eq!(
            direct.encode().unwrap(),
            [&[1u8, 0, 5][..], b"alice", &[3], b"bob"].concat()
        );
        let back = ConversationKind::decode(&direct.encode().unwrap()).unwrap();
        assert_eq!(
            back,
            ConversationKind::Direct {
                users: ["alice".into(), "bob".into()]
            }
        );
        assert_eq!(
            ConversationKind::decode(&[1, 1]).unwrap(),
            ConversationKind::Group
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
        // Not sorted: not what encode writes.
        let unsorted = [&[1u8, 0, 3][..], b"bob", &[5], b"alice"].concat();
        assert_eq!(ConversationKind::decode(&unsorted), Err(SameUser));
        let same = ConversationKind::Direct {
            users: ["a".into(), "a".into()],
        };
        assert_eq!(same.encode(), Err(SameUser));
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

    /// The old-style package really lacks it (so the next test proves something).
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

    /// An old client's KeyPackage still joins an unmarked group, and so does a new one.
    #[test]
    fn an_old_style_key_package_still_joins_an_unmarked_group() {
        let mut alice = device("alice");
        let mut bob = device("bob-old");
        let mut carol = device("carol-new");
        alice.create_group("g-unmarked".to_string()).unwrap();
        let old = bob.build_key_package_with(false, false).unwrap().public;
        let new = carol.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice
            .add_members_bulk("g-unmarked", &[&old[..], &new[..]])
            .expect("alice adds both");
        alice.merge_pending_commit_for("g-unmarked").unwrap();
        let welcome = welcome.expect("welcome");
        let tree = alice.export_ratchet_tree_for("g-unmarked").unwrap();
        bob.process_welcome(&welcome, Some(&tree))
            .expect("old-style joins");
        carol
            .process_welcome(&welcome, Some(&tree))
            .expect("new-style joins");
    }
}
