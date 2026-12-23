# chat-delivery: roster seats, invitations and link asks

## Purpose

How the server tells a seat on a group's roster from a device that holds the keys, who may enrol the
first member, how a fulfilled invitation is retired, and how an invitation-link ask is announced. It
is not the MLS commit protocol ([mls-protocol](../protocols/mls-protocol.md)).

## Where it lives

| What              | Where                                                                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roster and seats  | `dm_group_members`, `dm_device_group_memberships` (`status`, `kickedAt`, `skippedReason`, `admittedAtEpoch`, `awaitingAdmission`), `controllers/members.controller.ts`, `controllers/invitations.controller.ts`, `utils/group-membership.ts` |
| Creator bootstrap | `dm_groups."createdBy"` (migration `042_group_created_by.sql`), `isCreationBootstrap`, `writePendingSeats`                                                                                                                                   |
| Skipped reasons   | `utils/skipped-key-package-reason.ts`, migration `063_device_group_membership_skipped_reason.sql`                                                                                                                                            |
| Link asks         | `utils/join-ask-announce.ts`, `services/addressing.ts` (`publishIfAddressable`, `JOIN_ASK_CAPABILITY`)                                                                                                                                       |

## How it works today

**A roster seat is not a key.** `addGroupMember` writes a `pending` device row for every device of the
invited user that holds a KeyPackage in the retention window, but the Welcome reaches only the devices
the inviter's Add managed to add. A device whose package is refused lands in `skipped` (device and
typed reason). After an accepted Add the client posts that list to `POST mls/invitations/skipped`
(best effort). The server validates each reason against the closed allowlist
(`SKIPPED_KEY_PACKAGE_REASONS`: `undecodable`, `expired`, `not-yet-valid`, `missing-lifetime`,
`invalid-signature`, `unsupported-protocol-version`, `malformed`, `internal`, `identity-mismatch`,
`signature-key-changed`), refuses others with 400, requires an admitted member and writes
`skippedReason` on the PENDING seat only. Every writer that moves the seat past that Add clears it. The
row records no inviter, so any admitted member may write a reason on any pending seat of the group.
[The hourly stranded report](chat-delivery-mls-reports.md#stranded-seats) reads it.

**`kickedAt`** answers one question: was this device's leaf removed with a promise to add it back? It
is set by `kick-stale-device` and cleared by
`queueWelcome`, `activateDeviceMembership` and `updateInvitationStatus('active')`. A demotion to
`pending` does not clear it. Rows older than the column read as never kicked.

**A silent reader learns its seat from the groups list.** `GET mls/users/:userId/groups` carries
`deviceMembership` on each row: `{ status, welcomeQueued, addInFlight, admitted }` for the device
named by the self-asserted `X-Canari-Device` header, or `null` without the header or without a row.
`welcomeQueued` and `addInFlight` come from the same helper as `GET mls/device-memberships/...`
(`utils/pending-membership-facts.ts`); `admitted` is `admittedAtEpoch IS NOT NULL`. The log line
`[USER_GROUPS] ... stranded=N` fires when a seat is pending with all three false. Client side:
[mls-recovery-ladder](../protocols/mls-recovery-ladder.md#a-silent-reader-is-handed-to-the-roster-repair-by-the-groups-list).

**The creation bootstrap admits the creator alone.** `POST mls/groups/:id/members` enrols one person
itself: the group's recorded creator registering into the still-empty roster right after `POST
mls/groups`. The creation route records the authenticated caller (the HMAC-bound `x-user-id`, never a
body field) in canonical form (`canonicalUserId`) in `createdBy`; a body `createdBy` naming another
account is refused `403 MEMBERSHIP_NOT_ALLOWED` before any write. `GET mls/groups/:id` strips it.
`isCreationBootstrap` routes on it, and `writePendingSeats(..., 'creator')` re-reads `createdBy` and
the roster under the seat lock taken exclusive, answering `not_creator` (`409 MEMBER_NOT_ADMITTED`).
Anyone else is refused at the route guard (`403 MEMBERSHIP_NOT_ALLOWED`, WARN `[ADD_MEMBER] bootstrap
REFUSED`). A NULL creator is bootstrapped by nobody (rows before migration 042, key-distribution
groups); an account erasure anonymises it to `[deleted]`.

**A fulfilled invitation is retired by whoever can prove it.** `GET mls/invitations/pending/...`
serves every `pending` row in the caller's groups. The caller checks its own MLS tree
(`leafIsInLocalTree` in `frontend/src/lib/utils/chat/actions.ts`) and, when the leaf is already there,
vouches with `POST mls/invitations/status` `{status: 'active'}`, which any active member of the group
may call. A device reporting on itself and a member vouching make the same call through one writer; a
non-member may do neither (`invitations.controller.vouch.spec.ts`).

**A link ask is announced to every online member, and so is its outcome.** The audience is every
`active` device row of every ADMITTED seat (`ADMITTED_SEAT`) minus the asker. Each device gets one
Redis script (`publishIfAddressable` with `JOIN_ASK_CAPABILITY` = `join-ask-1`) that checks the
presence key and that every live session declared the capability, and publishes in the same call. A
device with a session that did not declare it gets nothing. The frame goes on `chat:messages` with
`isWelcomeRequest: true`, `proto` = the JSON frame and `requiresCapability: 'join-ask-1'`. Every frame
carries `askId`, the awaiting seat's row id.

- `group.join_ask` from `acceptGroupInvite`, after the seat is written.
- `group.join_ask.settled` with `outcome`: `declined`, `withdrawn`, `removed`, `expired` (each seat
  `expireUnansweredAsks` deletes) or `admitted` (after the transaction in which `liftAwaitingAdmission`
  cleared a flag commits, from the commit door and the Welcome door).

Announcing is fire-and-forget (`dispatch`); the commit door announces after the commit lock is
released. A retired replica finishes the join-ask work in flight at `beforeExit`
(`finishJoinAskWorkInFlight`), and the stale-pending cron is one tracked unit (`trackJoinAskWork`). An
offline member learns at its next sweep. Logs: `[JOIN_ASK] ANNOUNCED|SETTLED ... devices=N`, a failed
publish at WARN.

## Rules in force

- The creation bootstrap enrols the recorded creator and nobody else, because an unauthenticated
  roster write on an empty group would let anyone seat themselves.
- `createdBy` comes from the authenticated header and is compared in canonical form, because a body
  field is attacker-chosen.
- `kickedAt` is never a second `updatedAt`, because the report must tell a failed re-add from an
  invitation or a demotion.
- A reason is validated against the allowlist and never read out of a message, because a distinction
  carried in prose is read by one call site only.
- A vouch changes only `pending` to `active` on a leaf the caller's tree holds, because the same local
  read is already trusted for the more dangerous decision, not to Add.
- A join-ask frame goes only to sessions that declared `join-ask-1`, because an older build would log a
  frame no handler took.
- An awaiting seat never hears another seat's ask, because only `ADMITTED_SEAT` rows are the audience.

## How to verify

`add-enrolment.integration.spec.ts`, `members.controller.blocks.spec.ts`,
`messaging.one-active-writer.spec.ts`, `invitations.controller.kick-marker.spec.ts`,
`invitations.controller.skipped-reason.spec.ts`, `invitations.controller.vouch.spec.ts`,
`invitations.controller.departures.spec.ts`.

## See also

[chat-delivery](chat-delivery.md), [background Welcome](chat-delivery-mls-background-welcome.md),
[hourly reports](chat-delivery-mls-reports.md),
[mls-protocol](../protocols/mls-protocol.md#who-admits-a-new-person-2026-10-23).
