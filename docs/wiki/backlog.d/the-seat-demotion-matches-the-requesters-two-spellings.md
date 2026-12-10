## P2 - The stamped seat demotion matches the requester's two spellings, as the answer read them

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

### The gap

The ask route answers a live ask from the requester's seat (`askAlreadyAnswered`,
[no-holder availability](../protocols/mls-availability-no-holder.md#2-who-answers-a-further-devices-ask)),
and reads that seat and its queued Welcomes under BOTH spellings of the user id (the one sent and
the canonical one). The demotion that follows an `active` answer (`POST mls/invitations/status` with
`seatStamp`, `invitations.controller.ts`, into `deactivateDeviceMembership` with `ifActiveAtStamp`,
`messaging.service.ts`) is a conditional UPDATE that matches only the spelling the client sent.

### What it costs today

It fails safe: a seat stored under the other spelling matches nothing, so nothing is demoted and the
client reads `SEAT_CHANGED`. No join is undone. But that device is never re-added by this door: every
pass is answered `active` again, and its demotion matches nothing again.

### The fix

The conditional demotion matches the same set of spellings as the answer read (`In([sent,
canonical])`, as `acknowledgeSpentWelcome` already does), or the canonical form only once the seat
rows are all canonical. An integration case in `redundant-admission.integration.spec.ts`: a seat stored
under the canonical spelling, asked and demoted under the other, is demoted at its stamp and re-added.
