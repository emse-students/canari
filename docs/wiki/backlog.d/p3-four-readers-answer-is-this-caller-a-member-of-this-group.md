## P3 - Four readers still answer "is this caller a member of this group"

target: 1.10.2

The group-keyed gates of `members.controller.ts` and `invitations.controller.ts` now share ONE read,
`standingOnGroupById` (`utils/group-membership.ts`), with a spec per gate
(`group-caller-standing.spec.ts`). What remains: it sits beside `callerSeatStanding` (the seat),
`standingOnGroupOfKind` (the acting read, admits a key group from an active device row) and
`assertCallerActsOnGroup`, and the two families answer a key-distribution group DIFFERENTLY on purpose
(the gates are roster-keyed and refuse it, the acting read admits it). Fold `standingOnGroupById` into
`standingOnGroupOfKind` as one function taking the intent (roster gate or acting route), so a group-keyed
route has one answer, and keep a spec per route.
