## P2 - A real two-person group flagged `isGroup: false` cannot be told from a DM by its tree (left from the review of #5363)

target: 1.12.4

After #5363 a DM is confirmed by its MLS tree (this account plus exactly one peer), never by the server's name. What stays: a genuine two-person GROUP that the server flags `isGroup: false` has the same tree as a DM with that person, so it can still be drawn as, and adopt the row of, that DM. The tree cannot carry the difference.

**Fix.** An MLS group-context extension the creator signs, naming the group as a 1:1 (and its two users), read by `directTreeVerdict` next to the tree. Decide the extension's shape with the openmls owner first ([mls-protocol](../protocols/mls-protocol.md)); never edit keys by hand.

### Design (2026-12-26) - NOT BUILT: it breaks old clients until a gate is lifted

**The cost, read in openmls 0.9.2 (the pinned line).** A group-context extension must be listed in the leaf capabilities of EVERY member: a joiner whose KeyPackage does not list it fails the Welcome with `WelcomeError::UnsupportedExtensions` (`group/mls_group/creation.rs`, valn1415), and a member whose commit path or Update leaf lacks it is refused (`commit_builder.rs`, `public_group/staged_commit.rs` valn1210, `validation.rs` valn0602). Every shipped client builds its KeyPackages (`Capabilities::default()`, plus `LastResort` for the fallback, `state.rs`) without our extension type. So a group created WITH the extension cannot be joined by an old client, nor by a new client whose pooled KeyPackage predates the capability, and an add of such a device is refused. That is a protocol change that breaks existing clients: per the brief, stop at the design.

**Shape (recommended, for the lead's yes).** One private-range extension type `canari_conversation_kind` in the group context, set at `MlsGroupCreateConfig` (`group.rs::create_group`, today with no extensions), value = TLS-encoded `{ version: u8, kind: Direct | Group, users: [UserId; 0..2] }` (`users` only for Direct: the two canonical user ids, sorted). `directTreeVerdict` reads it from the joined group (new `get_group_context_extension` through mls-core, mls-wasm and the Tauri commands) and returns one more verdict next to the tree: `confirmed` only when the tree AND a Direct marker naming the same two users agree; a Group marker is `third-party` whatever the tree holds. **No marker = LEGACY and stays ambiguous**: a pre-marker DM has none, so absence can never mean "group". Consequence to accept: a legacy two-person group is never separable from a legacy DM (nothing signed ever says), only groups created after the rollout are. Both kinds carry a marker, so a server cannot launder a new group as a DM by flagging it `isGroup: false` (and cannot strip the marker: it is in the signed context, bound by the confirmed transcript and tree hash).

**Rollout in two phases (the second is the break).**
1. *Advertise, harmless.* Every KeyPackage (regular and last resort) lists the extension type in `leaf_node_capabilities` (the `LastResort` precedent shows the shape; an unknown listed type is inert). Ship, then wait for the KeyPackage pools to turn over. Closes nothing by itself.
2. *Create marked.* New groups carry the marker, only once no supported client lacks phase 1 (a version floor, a dated row in [legacy-compatibility](../legacy-compatibility.md), the way `FURTHER_DEVICE_SELF_JOIN_OPEN` waits for its floor), and a creation that finds a member's KeyPackage without the capability must NOT silently drop the marker (a fallback is a signal, never a path): it refuses, names the device, or the creation of a DM falls back to an unmarked group, decided with the lead.

**Rejected.** (a) A leaf-node extension on the creator's leaf: needs no support from the others, but a leaf refresh or the creator's removal loses it, and it is one member's assertion. (b) A signed application message (kind statement): absent at Welcome time, when the verdict is needed, and replay depends on history. (c) A server-signed label: that is the label we refuse.

**Not buildable without the lead's decision** (questions): see the hand-back of the pull request; they are the version floor, the refusal-versus-unmarked fallback, the extension type number, and whether a legacy two-person group staying ambiguous is acceptable.

**Done when** a two-person group created as a group cannot be confirmed as a DM whatever the server flags, and a test shows it; then delete this entry.
