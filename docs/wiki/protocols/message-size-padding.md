# Message size padding (owner, 2026-12-30)

The server sees the size of every sealed frame, which used to tell a reaction or a read receipt from a long
text. Both encryption layers now round the SEALED size to a 256-byte bucket ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 6; charter principle 1).

- **MLS (private conversations and groups).** `MESSAGE_PADDING_BYTES = 256` in `mls-core/src/group.rs`, set with `padding_size` on the three group configs (creation, external join, Welcome join). openmls pads the content of every private message the device seals and strips it on receipt, so no reader changes. The setting is part of a group's config, so a group already held keeps sending unpadded until it is created or joined again; a Graine page is unaffected (255 KiB is a multiple of the bucket, so padding adds at most one bucket, and `application_frame_overhead.rs` pins the three-to-a-pending-page budget).
- **Graine (salons).** AES-GCM has no padding, so `padToBucket` (`frontend/src/lib/utils/graine/payloadPadding.ts`) appends the protobuf field `AppMessage.padding = 30`, zeros, to the plaintext in `sealChannelMessage`, before the follower/leader split (a second pass adds nothing). A reader never reads the field and a build that does not know it skips it.
- **What stays visible.** The bucket, not the content: a frame is at least one bucket, and a long text still shows as long. Timing, sender and device are unchanged. Group config of a group held before this change is the one gap, closed as groups are recreated.

Tests: `payloadPadding.test.ts`, `channelSeal.test.ts`, `application_frame_overhead.rs`.
