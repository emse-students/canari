## P1 - Hide community names from the server: move the readers to the device (push titles and the next server step)

target: 1.12.6

_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E2 follows E1 by a stable)._

**Built** ([the slicing](../protocols/sealed-names-slice-e2.md)): E2a (the lists), E2b (a join that drew a salon re-reads the opened records; the community link's name in its `#fragment`, writer OFF), the record event (`workspace.state.written`, ships OFF), E2d (`GET workspaces/:id/detail`, `by-slug` becomes by-id) and the delete confirmation compared on the device. The `channel_read` push title is neutral (`CHANNEL_READ_PUSH_TITLE`, #5369, verified 2026-12-26: both call sites in `channel.service.ts` send it with no name keys). The mirrored heal is built too (2026-12-23, [its entry](sealed-community-state-server-and-held-migration-1-10-5.md)). The readers moved so far are rows 1 to 5 of the slicing table; the SSR head of `/c/join` (row 9) goes with E3.

**Left:**

- **E2c, the PUSH TITLES** (a slice of its own, 4 PRs, gates E3; [the design](../protocols/sealed-names-slice-e2-cd.md#e2c---what-is-built-and-what-is-not)): **PR 1 built (2026-12-24, the sealed native copy of the names, written by the WebView, [page](../protocols/sealed-names-slice-e2-cd.md#e2c-pr-1-of-4---the-native-copy-of-the-names-built-2026-12-24))**; **PR 2 built (the additive server change, `PUSH_DEVICE_COMPOSED_TITLES`; the capability is `composedTitlesVersion` on register-device, migration 243); the dev variable has been set since 2026-12-28 and takes effect at the next dev deploy, production stays off**; **PR 3 built (2026-12-24: the Kotlin reader, and the Android native build states `composedTitlesVersion: 1`, every other build 0; unread on a phone, see the `Reading owed` entry)**. **PR 4 built (2026-12-26: the iOS extension and `canari_push.mm` readers, the App Group copy and its stem, iOS states the capability; unread on a phone)**. All four E2c PRs are built. Both phone readings passed (Mi 9T 2026-12-29, bench iPhone 2027-01-02, [as read](../protocols/sealed-names-slice-e2-cd.md#e2c-read-on-both-phones-and-switched-for-production-2027-01-02)) and `PUSH_DEVICE_COMPOSED_TITLES=1` is set on the production environment: it takes effect at the `1.12.6` stable deploy. Left: the E3 gates.
- _The two flips are done (2026-12-29, floor `1.12.4`): `COMMUNITY_INVITE_NAME_WRITER_ENABLED` is `true` and the `SEALED_STATE_EVENT_ENABLED` switch is removed ([legacy-compatibility](../legacy-compatibility.md#entries-1124-retires-the-floor-raise-of-both-estates-2026-12-29))._
- **E3 behind the floor carrying E2d (the re-read on a SEED's arrival is built). Scheduled one stable after the `1.12.5` floor, after the E2c production flip (set, live with `1.12.6`)** (lead, 2027-01-01, during the owner's absence, [decision](../decisions/2027-01-01/n4-preparation-and-the-e3-schedule.md)). Nothing buildable until both.

Safe alone: the plaintext columns are still written by E1. Principle 1 of [Nos principes](../../principes.md) is why it stays P1.

