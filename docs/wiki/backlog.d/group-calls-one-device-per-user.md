## P2 - a group call holds one device per user: prove the second device replaces the first

target: 1.10.1

_2026-12-10: back on `1.10.1`: its 3-way bench reading gates `group_calls_mode` (lead, owner: a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

Group-call keys are per user, so two devices of one person must never both be in one group call
(decided 2026-11-13, reversible:
[open-questions](../open-questions.md#a-group-call-holds-one-device-per-user-decided-2026-11-13-reversible)).

**The call-service half is in (WP-GC8, 2026-11-16)**: the relay's wire is written in
[calls](../frontend/modules/calls.md#one-device-per-user-the-relays-wire-wp-gc8-2026-11-16) - the
replaced device gets `PeerLeft` naming nobody, every other participant ONE
`PeerReady { peer: <same user id> }` without `resumed`, no third leg - and pinned by
`tests/p2p_signalling.rs` (a sibling in a three-party mesh, and a participant away during the
replacement).

_2026-12-02: the client half is in._ `onPeerReady` / `legForPeerReady` already rebuilt the leg held
for a re-announced `peer` without `resumed`; what was missing was proof on the relay's real wire,
and the earlier test used a seat id (`bob:seat-b2`) the relay never sends. `CallService.p2p.test.ts`
now drives the same `peer` (a user id): the replaced device's leg closes and a new one is built, the
other leg and the call stay, a stale answer is survived, and the replaced device's `PeerLeft`
naming nobody ends its own call ([calls](../frontend/modules/calls.md#a-participants-second-device-replaces-the-first-the-client-half-wp-gc8-2026-12-02)).

**What is owed: the reading only** - a participant switching from the phone to the desktop mid-call
on dev (`group_calls_mode = mesh`), the two others keep hearing them. Delete when it is read.
