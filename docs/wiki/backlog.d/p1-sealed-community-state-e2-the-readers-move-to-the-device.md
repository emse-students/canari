## P1 - sealed community state, slice E2: the readers move to the device

target: 1.12.2

_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E2 follows E1 by a stable)._

**Sliced 2026-12-22 ([the slicing](../protocols/sealed-names-slice-e2.md)): E2a, the lists (community rail, salon rows, role labels), is BUILT on `feat/sealed-state-e2-list-readers`; what is left is E2b (socket events carry ids only, the invite name in the `#fragment`), E2c (push titles composed on the device with a native copy of the names, the delete confirmation compared on the device) and E2d (`by-slug` becomes by-id), then E3 behind the floor carrying E2d.** Every reader of the social-service table on [the sealed-names page](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) moves to the device: lists, socket events carry ids only, push titles are composed on the device, the delete confirmation is compared on the device, and `by-slug` becomes by-id. Safe alone: the plaintext columns are still written by E1. Principle 1 of [Nos principes](../../principes.md) is why it stays P1. Size, with E1: 2 to 4 weeks of the slice.

**Do not ask again at every list read (kept by E2a: `stateReadLedger.ts`).** A repair walk for a state record ends in exhaustion, and exhaustion clears the strikes (`heldNothing`), so a reader that asked for a missing record at every salon-list read would restart the whole walk each time, to the same decliners. The reader at E2 asks once per start and per listing CHANGE (a salon newly listed), never per read.
