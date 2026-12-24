## P1 - sealed community state, slice E2: the readers move to the device

target: 1.12.3

_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E2 follows E1 by a stable)._

**Built** ([the slicing](../protocols/sealed-names-slice-e2.md)): E2a (the lists), E2b (a join that drew a salon re-reads the opened records; the community link's name in its `#fragment`, writer OFF), the record event (`workspace.state.written`, ships OFF), E2d (`GET workspaces/:id/detail`, `by-slug` becomes by-id) and the delete confirmation compared on the device. The mirrored heal is built too (2026-12-23, [its entry](sealed-community-state-server-and-held-migration-1-10-5.md)). The readers moved so far are rows 1 to 5 of the slicing table; the SSR head of `/c/join` (row 9) goes with E3.

**Left:**

- **E2c, the PUSH TITLES** (not small, a slice of its own): composed on the device from a native copy of the names (native Rust, Kotlin and the iOS extension; the additive server change is BUILT, off, PR 2 of 4, `PUSH_DEVICE_COMPOSED_TITLES`, flipped by the lead after steps 3 and 4 ship; they must state `composedTitlesVersion: 1` on register-device, the capability the server reads, migration 243; [the design](../protocols/sealed-names-slice-e2-cd.md#e2c---what-is-built-and-what-is-not)). It gates E3.
- The flip of `COMMUNITY_INVITE_NAME_WRITER_ENABLED` (`communityInviteName.ts`, still `false`) once the floor passes the build that reads the named form, and of `SEALED_STATE_EVENT_ENABLED` (social-service, off) once the floor reaches the build routing the record event.
- The re-read on a SEED's arrival (owed before E3), then E3 behind the floor carrying E2d.

Safe alone: the plaintext columns are still written by E1. Principle 1 of [Nos principes](../../principes.md) is why it stays P1.

**Do not ask again at every list read (kept by E2a: `stateReadLedger.ts`).** A repair walk for a state record ends in exhaustion, and exhaustion clears the strikes (`heldNothing`), so a reader that asked for a missing record at every salon-list read would restart the whole walk each time, to the same decliners. The reader at E2 asks once per start and per listing CHANGE (a salon newly listed), never per read.
