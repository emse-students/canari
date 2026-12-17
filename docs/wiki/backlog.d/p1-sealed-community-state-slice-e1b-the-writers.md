## P1 - sealed community state, slice E1b: the writers, behind the floor carrying E1a

target: 1.12.0

_2026-12-16: split from [E1a](p1-sealed-community-state-slice-e.md) after the design review (readers ship first). Retargeted `1.12.0`: it waits until BOTH stores serve E1a and `minClientVersion` carries it, so no build that would refuse a record is ever handed one._

The write path of the sealed community state ([the design](../protocols/sealed-names.md#slice-e1---the-design-2026-12-16-revised-after-review-e1a-built-2026-12-16-e1b-waits)): the `PUT`, the confirm, the durable intent journal resumed at boot, the writers (a rename, a role label, a creation, each `origin: authored`), the revision columns, and the permission check of a salon write (no need to have joined the salon: owner, 2026-12-16). What the design review left for here, so the code starts from it:

- **A write compares with the CURRENT row and replaces any pending one.** The `PUT` finds a `pending` row of another session and replaces it (it was never served); the writer whose pending row was replaced sees another `session_id` on resume and ends its intent without confirming.
- **Confirm names the `session_id`.** It succeeds only if that row is still `pending`, and RE-CHECKS the permission, the salon access (the caller can still read the salon) and `based_on_plain_rev` (the plaintext did not move under the write), then promotes it and deletes the previous row. A lost response is a win: on a 409 the writer compares `session_id` with its own intent and, if the row is its own, goes on to distribute.
- **After opening counter N, a device deletes the record's other state seeds with `firstIndex <= N`** (and calls `forgetGraineMirroredSessions`), keeping the note of the session it now reads from (`stateSeedNotes.ts`).
- **The counter jump is bounded**: the server refuses a counter more than a fixed step above the current one, so a hostile or buggy writer cannot burn the uint32 range.
- **The re-seal trigger is account erasure** (the author's endorsement can no longer be verified by a new member): a present permission holder re-seals, same content and origin. A departed device is covered by the server-published keys.
- **An old client's rename over an authored record**: a mirrored record never replaces an authored one by REFUSAL (it would bring the OLD name back at E3); the old client's plaintext write bumps the kind's revision, the record's `based_on_plain_rev` falls behind, and the plaintext stays the readers' authority while it is newer. How the divergence is settled (the mirrored heal, labelled `mirrored`, sequential, from the leader tab only) is its own step between [E2](p1-sealed-community-state-e2-the-readers-move-to-the-device.md) and E3, and E4 stays blocked on a measured proof that each record is current and was opened by a device other than its writer.

- **The public privacy policy changes in the PULL REQUEST THAT WRITES THE FIRST RECORD** (its "Communautés et salons" row says the server knows the names; the register row C4 already declares `sealed_state_records`, and says it is empty until then): the register and the policy move together.

- **A BOUND on how long an erased account's id stays must be settled BEFORE the first row is written.** The minter's id lives in `sealed_state_records."minterUserId"` (kept by `account-erasure.ts`: a reader opens a record with the session's ENDORSED minter, so rewriting the column breaks only the author check). Decide a server deadline or a deletion of such a record, not only a re-seal by a present device (which needs one to exist), and write it in the register row C4 and the privacy policy with the first writer.

Principle 1 of [Nos principes](../../principes.md) is why it stays P1.
