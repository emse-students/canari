## P3 - Three helpers answer "is this caller a member of this group" (2026-10-25)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

`assertCallerActsOnGroup` (`utils/group-membership.ts`) and the private member checks of
`invitations.controller.ts` and `members.controller.ts` (`assertCallerIsGroupMember`,
`assertCallerMayMutateMembership`) each read a caller's standing on a group in their own way. Fold them onto the one kind-aware read (`standingOnGroupOfKind`) with a spec per
route, so a group-keyed route has one answer to the question rather than three.

Re-read 2026-11-11 (batch 12): still real - `assertCallerIsGroupMember` (invitations and members controllers) and `assertCallerMayMutateMembership` are still private copies. Re-read again 2026-12-11.
