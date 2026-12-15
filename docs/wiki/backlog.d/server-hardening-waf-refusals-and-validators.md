## P2 - Server hardening: WAF body leaves, typed refusals, id validators and standing readers

target: 1.10.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - NO REFUSAL CAN BE TOLD FROM ANOTHER, BECAUSE ONLY SOME ENDPOINTS CLASSIFY AT THE THROW


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

The English-on-a-French-screen sweep is finished ([durable-rules](../durable-rules.md), [social-service](../services/social-service.md)).
Every frontend API module and the delivery and core services now classify at the throw (2026-10-10 to 2026-10-19: `ApiRefusalError`, `refusalFromResponse`, one stable code per actionable refusal worded by `describeRefusalCode`, [table](../services/chat-delivery.md#refusal-codes---one-stable-name-per-refusal-a-member-can-act-on-2026-10-19)). Worded but waiting for a caller that types the refusal: `NOT_A_MEMBER` on notification settings, `USER_BLOCKED` on add-member, `ADMIN_SELF_DEMOTE` (no admin screen calls it).
**2026-11-30, first slice shipped:** the ten answers every community and salon route shares are coded ([social-service](../services/social-service.md#the-community-and-salon-refusals-share-ten-codes-2026-11-30)). **Still owed:** the rest of the social-service refusals, about 480 sites (poll, validation, `associations`, `posts`, `forms`, `follows`, `moderation`), one registry and wording per service area. The
`sessionAuth.ts` site closed with step 2 of the damaged-MLS-state P1 (PK1): the init throws typed errors,
and `serverProse.test.ts`'s allowlist is empty.

### P2 - burn down the request bodies the WAF guard records as debts


`request-body-leaves.spec.ts` (every NestJS app) fails above 1000 JSON leaves per body DTO and records,
in `request-body-leaves.baseline.json`, what already existed the day it landed: `SetPosterEntriesDto` (1500 leaves, shaped by #4674), `CreateSpaceDto`
(up to 1930 leaves; move the opening hours onto the availability `PUT`), 17 unbounded arrays or
free-form objects in `social-service` (2026-12-15: `ReorderMembersDto.userIds`, `AddPartnershipCodesDto.codes`, `VotePollDto.optionIds` and both `requiredTags` are bounded) (`@ArrayMaxSize` each), and the bodies typed inline or as
`unknown` in the four apps, which the guard cannot measure (give each a DTO). Each fix deletes its
baseline line, and the guard fails if a line is left behind. Mechanism and rule:
[request-body-ceiling](../infrastructure/request-body-ceiling.md).

### P3 - Four readers still answer "is this caller a member of this group"


The group-keyed gates of `members.controller.ts` and `invitations.controller.ts` now share ONE read,
`standingOnGroupById` (`utils/group-membership.ts`), with a spec per gate
(`group-caller-standing.spec.ts`). What remains: it sits beside `callerSeatStanding` (the seat),
`standingOnGroupOfKind` (the acting read, admits a key group from an active device row) and
`assertCallerActsOnGroup`, and the two families answer a key-distribution group DIFFERENTLY on purpose
(the gates are roster-keyed and refuse it, the acting read admits it). Fold `standingOnGroupById` into
`standingOnGroupOfKind` as one function taking the intent (roster gate or acting route), so a group-keyed
route has one answer, and keep a spec per route.

### P3 - Id validators are sized by hand, not from the rule that mints the id (audit of 2026-10-28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

- Audited after the revoked-leaves 400 ([durable-rules](../durable-rules.md#a-validators-bound-is-derived-from-the-generator-of-the-value-and-its-spec-uses-a-value-of-real-length)):
  every other `sanitizeQueryValue` field in chat-delivery fits its generator today (UUIDs, 64-hex
  user ids, device ids of at most ~87 characters).
- The latent gap: a user id is minted under "visible ASCII, no ':'" with NO length bound
  (`core-service/src/users/user-id.ts`), the device id EMBEDS it, and the services refuse a user id
  over 128 or outside `[a-zA-Z0-9_.:@-]`, and a device id outside social-service's
  `[A-Za-z0-9_-]{1,128}`. A user id of more than ~40 characters, or holding `.` or `@`, mints a
  device that some route refuses. Holds today only because the provider's ids are 64-hex.
- Owed: one shared shape for the user id and the device id, asserted by the minting side and every
  validator, rather than four regexes that agree by accident.

**Plan (batch 15, 2026-11-12) - a count first, then one contract.** (1) A read-only count of user ids outside `^[a-zA-Z0-9_-]{1,64}$` on each estate (a column of `users`; the ids are not printed). (2) If 0: a `libs/contracts/user-id.json` like `device-id.json`, asserted by the mint rule (`core-service/src/users/user-id.ts`) and by every user-id validator's spec, and the device-id pattern derived from it. If not 0: the ids outside it are the decision, before any rule is tightened - the mint rule deliberately lets an older plain ASCII id keep signing in. No agent needed for (2).

_2026-11-25 (batch 10): not built, moved to 1.9.0. Step (1) is a read-only count on each production database, which a worker has no access to; step (2) depends on its answer._

### P3 - what the production log read of the `1.7.0` stable day left unexplained: one line remains (2026-11-18)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-23: lines 1 and 4 are fixed (PushService puts the error and the budget it ran out of in ONE
message; an association with no logo no longer warns, only `present but refused` does). Lines 2 and 3
stay: each needs a measurement this checkout cannot take._

WARN lines from the first 50 minutes of production on `1.7.0` still have no owner. The reading that
found them is in
[device-verification](../device-verification.md#the-production-reading-of-2026-11-18-the-170-stable-deploy).

_2026-12-02: line 2 is explained and fixed. The 21-byte frame after `disconnect` is a SECOND
`{"type":"disconnect"}` (exactly 21 bytes), 2 to 4 ms after the first: one departure has two senders,
the page's departure (`onPageDeparture`, `beforeunload` on `1.8.3`) and the screen's pause (`pauseSocket`,
at the `visibilitychange` an unload fires, or the page-leaving release on the phone). 17 lines in 48 h of production `1.8.4`, each followed by a reconnect seconds later - a
reload, never a client that stayed. The client now says it once per socket (`departureAlreadySaid` and `noteDepartureSaid` in
`BaseMlsService.ts`); the gateway's line stays, because any OTHER frame after `disconnect` is still
a client that did not leave. The edge's one `recv() failed (104: Connection reset by peer)` of the
same window (15:24:01 UTC) is the gateway ending one of those sockets, the same second. Line 3
remains._

**Line 3 - core-service: `CORS DENIED origin "null"`**, once. [nginx](../infrastructure/nginx.md) explains how
a `no-referrer` page makes a non-GET carry `Origin: null` and says WebKit and Firefox were never
measured - this is probably that. **Owed: that measurement on WebKit and Firefox (a POST from the
`no-referrer` receipt page), or the request's method and path in the line (four copies of
`cors-origins.ts`) so the next one names its page.**
