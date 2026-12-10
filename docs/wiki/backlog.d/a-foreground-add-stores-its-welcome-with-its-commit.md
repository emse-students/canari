## P2 - A foreground Add stores its Welcome in the same transaction as its commit

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

### The window this closes

The commit gate refuses an Add of a device whose seat already holds the answer (`admit_redundant`,
[no-holder availability](../protocols/mls-availability-no-holder.md#2-who-answers-a-further-devices-ask)).
It lets through an admitted `pending` seat with NO Welcome queued, because that is the genuine lost
Welcome (spent without a join, or never stored). A foreground Add (`addMember`, `replaceMember`,
`addMembersBulk`) stores its Welcome by a SECOND call after the commit is accepted (`sendWelcome`). For
that one round trip the admitted seat has no Welcome queued and reads as a lost one. A stale stored
ask drained to a member in that round trip, and answered with `replaceMember`, passes the gate and
replaces the leaf the first Add just wrote. The background Add (`POST mls/push/send-welcome-and-commit`)
has no such window: its Welcome is written in the advance's own transaction (`ValidateCommitBody.welcome`).

### Why the pending sweep is safe meanwhile

A member's pending-invitation sweep (`processPendingInvitations`) never replaces a leaf. Built on the
epoch before the first Add, its commit is refused `epoch_mismatch`; after the catch-up its tree holds
the device's leaf, so it vouches for the invitation instead of adding (`alreadyALeaf`,
`ALREADY_MEMBER`). Only an ask's answer (`handleWelcomeRequest`, which replaces a leaf it finds) is
exposed. A live ask is also answered by the server before any member sees it (`askAlreadyAnswered`),
so the exposure is a copy stored earlier and drained in that round trip.

### What it needs

- **The engine exports the staged tree.** The foreground commit's ratchet tree is exported only after
  the merge (`exportTree`, `BaseMlsService.ts`), and an inline Welcome needs it when the commit is
  submitted. The staged commit already holds the post-commit tree. The WASM stage
  (`stageAddMembers`, `stageReplaceDevice`) returns it beside the commit, the Welcome and the
  GroupInfo. This is an Opus-reviewed engine change.
- **The foreground route takes the Welcome.** `foregroundCommitBody` strips `welcome` today
  (`messaging.controller.ts`, and its spec `messaging.controller.commit-fields.spec.ts`). One target
  only, as the background route. A bulk Add's single Welcome for several devices needs a shape per
  target, or stays two calls for bulk Adds, which are member gestures and never an ask's answer.
- **The dedupe must not swallow the later `sendWelcome`.** `findQueuedWelcome` matches on the payload
  alone. A client that still sends the Welcome after the commit (an older build, or the durable
  owed-Welcome resend) must find the inline row and get the same answer, and an inline row must never
  lack the tree that a later copy carries. Either the inline row always carries the tree, or a
  matching copy completes it.
- **No migration**: the lead decided against recording "Welcome stored for this admission" on the
  seat (2026-12-02); the window is closed by ordering, not by a new column.
