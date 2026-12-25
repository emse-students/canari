## P1 - sealed community state, slice E2: the readers move to the device

target: 1.12.4

_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E2 follows E1 by a stable)._

**Built** ([the slicing](../protocols/sealed-names-slice-e2.md)): E2a (the lists), E2b (a join that drew a salon re-reads the opened records; the community link's name in its `#fragment`, writer OFF), the record event (`workspace.state.written`, ships OFF), E2d (`GET workspaces/:id/detail`, `by-slug` becomes by-id) and the delete confirmation compared on the device. The mirrored heal is built too (2026-12-23, [its entry](sealed-community-state-server-and-held-migration-1-10-5.md)). The readers moved so far are rows 1 to 5 of the slicing table; the SSR head of `/c/join` (row 9) goes with E3.

**Left:**

- **E2c, the PUSH TITLES** (a slice of its own, 4 PRs, gates E3; [the design](../protocols/sealed-names-slice-e2-cd.md#e2c---what-is-built-and-what-is-not)): **PR 1 built (2026-12-24, the sealed native copy of the names, written by the WebView, [page](../protocols/sealed-names-slice-e2-cd.md#e2c-pr-1-of-4---the-native-copy-of-the-names-built-2026-12-24))**; **PR 2 built, OFF (the additive server change, `PUSH_DEVICE_COMPOSED_TITLES`, flipped by the lead after steps 3 and 4 ship; the capability is `composedTitlesVersion` on register-device, migration 243)**; **PR 3 built (2026-12-24: the Kotlin reader, and the Android native build states `composedTitlesVersion: 1`, every other build 0; unread on a phone, see the `Reading owed` entry)**. Left: the iOS extension and `canari_push.mm` with the App Group copy and its stem (iOS states the capability then), then the lead sets the switch once both readers are the store floor.
- The flip of `COMMUNITY_INVITE_NAME_WRITER_ENABLED` (`communityInviteName.ts`, still `false`) once the floor passes the build that reads the named form, and of `SEALED_STATE_EVENT_ENABLED` (social-service, off) once the floor reaches the build routing the record event.
- The `channel_read` pushes (`apps/social-service/src/channels/channel.service.ts`, two call sites, near lines 6969 and 7422) still send `channel.name` as the push TITLE with no name keys in `data`, so `carriesPushNames` never strips them: while they remain, the channel push is NOT the last plaintext reader of the names and E3 must not claim it is. Move them to the content-free form first.
- E3 behind the floor carrying E2d (the re-read on a SEED's arrival is built).

Safe alone: the plaintext columns are still written by E1. Principle 1 of [Nos principes](../../principes.md) is why it stays P1.

