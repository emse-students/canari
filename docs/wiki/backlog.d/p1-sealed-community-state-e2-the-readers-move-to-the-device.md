## P1 - sealed community state, slice E2: the readers move to the device

target: 1.12.2

_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E2 follows E1 by a stable)._

**Sliced 2026-12-22 ([the slicing](../protocols/sealed-names-slice-e2.md)): E2a (the lists), E2b (a join that drew a salon re-reads the opened records, coalesced; the community link's name in its `#fragment`, writer OFF) and the record event (`workspace.state.written`, ids only, published when a state record is confirmed, on which a peer re-reads through the same coalesced call) are BUILT; what is left is E2c (push titles composed on the device with a native copy of the names, the delete confirmation compared on the device), E2d (`by-slug` becomes by-id), the flip of `COMMUNITY_INVITE_NAME_WRITER_ENABLED` once the floor passes the build that reads the named form, and the re-read on a SEED's arrival (owed before E3), then E3 behind the floor carrying E2d.** The readers moved so far are rows 1 to 5 of [the slicing table](../protocols/sealed-names-slice-e2.md); the SSR head of `/c/join` (row 9) goes with E3. Safe alone: the plaintext columns are still written by E1. Principle 1 of [Nos principes](../../principes.md) is why it stays P1. Size, with E1: 2 to 4 weeks of the slice.

**Do not ask again at every list read (kept by E2a: `stateReadLedger.ts`).** A repair walk for a state record ends in exhaustion, and exhaustion clears the strikes (`heldNothing`), so a reader that asked for a missing record at every salon-list read would restart the whole walk each time, to the same decliners. The reader at E2 asks once per start and per listing CHANGE (a salon newly listed), never per read.
