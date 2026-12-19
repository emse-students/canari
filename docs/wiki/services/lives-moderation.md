# Lives: moderation

## Purpose

How staff and broadcasters act on a live: the cut, the strike ladder, reports (a live, a chat line), the 24 h alarm, the first-live rules and removing a viewer. Moderation
works like posts ([moderation and blocking](../moderation-and-blocking.md)); any member may broadcast, so this must hold before a live is open. A cut is always a person's act,
never a count of reports.

## Where it lives

| What | Where |
| --- | --- |
| Cut, standing, withdrawal | `apps/social-service/src/lives/lives.service.ts`, `live-strikes.ts` |
| Reported chat line | `live-chat-seal.ts`, `live-report-signature.ts`, report route in `moderation` |
| Alarm | `live-report-age.scheduler.ts`, `live-report-age.ts` |
| Tables | `live_cuts` (097, `strike` 099), `live_broadcast_withdrawals`, `live_rules_acceptances`, `live_removed_viewers`, `live_chat_reported_lines` (099) |
| Client | [live](../frontend/modules/live.md) (`ModerationLiveBlock`, `ModerationChatLineBlock`, pre-live rules screen) |

## How it works today

| Control | Who | Route | What it does |
| --- | --- | --- | --- |
| Report a chat line | any member who may watch | `POST /api/moderation/reports` `{ contentType: 'live_chat', contentId, liveId, reason, message }` | [below](#a-reported-chat-line) |
| Report a live | any member the live is visible to | same, `{ contentType: 'live', contentId: <liveId>, reason }` | a `content_reports` row (the posts' one store, same reasons, `409 ALREADY_REPORTED`); `reportedUserId` is read from the live row; the live must still have a row and be visible to the reporter by the rule of a post with no block, else `404 LIVE_NOT_FOUND` (no oracle). A viewer the broadcaster REMOVED may still report the live. No auto-hide, no rate limit beyond the dedup |
| Read the queue | content moderators | `GET /api/moderation/reports` | a live report carries `live: { state, broadcasterId, broadcasterName, associationId, startedAt, endedAt, endReason, cutReason, broadcasterCuts, broadcasterStanding }`; `state` is `open`, `ended`, `cut` or `gone` |
| Cut | `isContentModerator` (platform admin, or BDE member with `MODERATE`) | `POST /api/lives/:id/cut` | [below](#the-cut) |
| Remove a viewer | whoever speaks for the live | `POST /api/lives/:id/removed-viewers` | a durable `live_removed_viewers` row: key, manifest and listing refused (`403 LIVE_VIEWER_REMOVED`), seat freed at once; not a Redis set with a TTL, the row is the state and cascades with the live |
| Block | either person | core `user_blocks` | live hidden and refused (`404`) both ways, push not sent |
| Muted cannot broadcast | - | `POST /api/lives` | `403 LIVE_MUTED` |
| Suspended or withdrawn cannot broadcast | - | `POST /api/lives` | `403 LIVE_BROADCAST_SUSPENDED` / `LIVE_BROADCAST_WITHDRAWN` (broadcasting only, posts and chat untouched) |
| Hide a chat message | whoever speaks for the live, or staff | [lives-chat](lives-chat.md) | |

### The cut

ONE transaction under the live's row lock (the lock every segment, end and removal takes, so PostgreSQL orders them):

1. Recorded in `live_cuts`, once per live (a repeat answers the first with `newlyCut: false`).
2. An OPEN live is ended with `endReason = 'cut'`. A live already ended keeps its reason, the cut is still recorded (the cut row copies the live's end so the `410` after the purge is the
   `410` before), and no "stopped by moderators" notice is sent. **An ERASED broadcaster's live is never cut** (`410 LIVE_ENDED`, `endReason: 'erased'`, nothing recorded): every erased
   account shares `DELETED_ACCOUNT`, so a recorded cut would pool every deleted member into one repeat offender.
3. Every PENDING report on it is marked `reviewed` by that moderator. `content_reports.reviewedBy/reviewedAt` and `live_cuts.reviewerId/cutAt` ARE the trail (no separate audit log).

After the commit: the purge (seats released, segments and row deleted, or left to the sweep while a segment stores) and the notice to the broadcaster (`post_notifications` type `live_cut`,
`text` = the reason CODE, no actor) with its push. The broadcaster's own screen learns it from the `410` its next segment gets.

**`live_cuts` outlives the live row** and answers `410 LIVE_ENDED` with the live's own end afterwards: to a viewer (`assertMayWatch` finds no live row, asks `live_cuts` with the same rule of a
post, since the cut keeps `broadcasterId` and `associationId`, plus the same block check, so an outsider still reads `404`), and to the broadcaster (next `PUT` segment, `POST .../end` ->
`200 { endReason: 'cut' }`); another member's write stays `404`. A viewer whose key read began before the cut committed is refused by the take itself once the cut has closed the live in Redis
([viewers](lives-viewers.md#no-seat-is-taken-on-a-closed-live-2026-11-15)).

### The strike ladder

1st cut: a warning and the live cut. 2nd: the right to broadcast SUSPENDED 30 days. 3rd: the right WITHDRAWN by staff decision. The ladder counts cuts still on record (rolling 90 days). No
automatic cut: every rung starts from a person's cut. Code: `live-strikes.ts`.

- **The strike is fixed on the cut row** (`live_cuts.strike`): 1 + the broadcaster's other cuts on record when it is recorded. Standing is DERIVED from durable rows: **suspended** = a cut with
  `strike >= 2` whose `cutAt + 30 days` is still ahead (`suspendedUntil` = the latest such end); **withdrawn** = a `live_broadcast_withdrawals` row. Fixing the strike makes the 90-day prune of an
  older cut unable to lift a running suspension, and a suspension ends by the row aging, nothing sweeping it.
- Strike 3 and later also suspend, and the answer says `withdrawalDue`. The withdrawal is a moderator's decision: `POST /api/lives/broadcasters/:userId/withdrawal` (`409
  LIVE_WITHDRAWAL_NOT_DUE` below 3 cuts), lifted by `DELETE` on the same path. A withdrawal does not end a live already open (staff cut it, its own act).
- **Order**: a cut and a start both take the per-account advisory lock `pg_advisory_xact_lock(hashtextextended('live_standing:' || id, 0))` BEFORE the live's row lock, so two cuts of one
  broadcaster's lives are strikes 1 and 2, never 1 and 1, and a start racing a cut either commits first or reads the new standing.
- **A start** reads the standing under that lock, after the mute, the association right and the rules, before the hourly rate. `GET /api/lives/standing` is the caller's own standing;
  `GET /api/lives/broadcasters/:userId/standing` and `GET /api/lives/broadcasters/withdrawn` serve staff.
- **Notices and pushes** (`post_notifications`, `text` = reason code, no actor; pushed by `PostNotificationsService.createNotification` -> `pushContent`): `live_cut` (strike 1, when the cut ended the
  live), `live_suspended` (strike 2 and later, whether or not the live was open), `live_withdrawn`, `live_reinstated` (a staff lift that really removed the row; a repeat writes nothing; the
  sentence promises nothing while a suspension still runs). `contentKey`s `social_live_cut`, `social_live_suspended`, `social_live_withdrawn`, `social_live_reinstated`. Composed on the device
  (`notif_social_live_*` Android, `notif.social.live_*` iOS app and NSE, fr + en), no actor, no icon, no fragment; the server's French rides along for older builds. The 30 days appear in no
  sentence (`LIVE_SUSPENSION_MS` can change without touching a table). The tap opens the notifications list (`pushData.target = 'notifications'`, `NOTIFICATIONS_TARGET`, `push-target.ts`),
  because a `post/<id>` link would open nothing. The keys are deliberately ABSENT from `push-category.ts`, so no in-app setting silences a sanction (on Android the social channel can still
  be turned off in system settings; the bell row remains). Pinned by `push-content.spec.ts`, `push-category.spec.ts`, `nativeStrings.test.ts`, `deepLinkHostsDeclared.test.ts`.
- **Erasure**: the account's cuts and withdrawal are deleted; a withdrawal it DECIDED as moderator is anonymised. A withdrawal holds the account's cuts `FOR SHARE` before counting, so an erasure
  in flight (which deletes the cuts first) waits or is waited for and no row outlives it.

### A reported chat line

The live key is NOT kept: the reporter's client hands over the plaintext it sees and the server CHECKS it. In ONE transaction:

1. The message row is read; its live must be `liveId` when given.
2. The live must still have a row and be visible to the reporter with no block (`FOR SHARE`); the message must still be there, NOT hidden, its author not blocked either way; for a reporter the
   broadcaster REMOVED, the line must be written no later than their `removedAt` (compared in SQL). Every one is `404 LIVE_NOT_FOUND` (no oracle); the server's `debug` line names which.
3. The server OPENS the sealed line with the live key (`live-chat-seal.ts`, v1 format, pinned by a known-answer vector both sides open) and compares it to `message` byte for byte: `400
   LIVE_CHAT_REPORT_MISMATCH` otherwise (a `warn` the first time per reporter and line, `debug` after; the remembering set is cleared at 1000 pairs, never by a timer).
4. The `content_reports` row (one store, dedup `409 ALREADY_REPORTED`; `reportedUserId` = the author read from the row). Concurrent duplicates meet the unique index
   `content_reports_reporter_content_uniq` (partial: the erased tombstone is left out) mapped to the same `409`.
5. The kept line, `live_chat_reported_lines`: the text as UTF-8 BYTES (`bytea`, because a PostgreSQL `text` cannot hold U+0000 a sealed line may carry; the signature is over the decoded
   string), live, message id, `seq`, author, `clientId`, time, `keptAt` (database clock) and the SHA-256 of the sealed bytes (not the ciphertext, not the key), signed by three HMAC-SHA256
   (`live-report-signature.ts`) under `LIVE_REPORT_SIGNING_KEY`: over the content (`keptAt` included), over the report and the AUTHOR, over the report and the REPORTER. The key is named by
   `keyId`, an HMAC of a fixed label under it.

Other answers: `400 LIVE_CHAT_REPORT_MESSAGE_INVALID` (absent, empty or over 900 UTF-8 bytes, `LIVE_CHAT_REPORT_TEXT_MAX_BYTES`, what the largest stored sealed line holds, so every visible line is
reportable), `503 LIVE_REPORT_SIGNING_UNAVAILABLE` when the key is not configured (an error, nothing kept; the env manifest makes it REQUIRED on both estates).

**What staff see**: `contentPreview` = the kept text and `liveChat: { liveId, messageId, seq, authorId, authorName, text, messageCreatedAt, keptAt, keptUntil, integrity: { content, author,
reporter } }`. `content` is `verified`, `altered` or `key-rotated`; `author` and `reporter` add `erased` only when that id is the erased tombstone; every verdict reads `unverifiable` while the
estate has no signing key (logged at error). **`key-rotated` and `unverifiable` are PROOF ABSENT and are shown with the weight of `altered`** ("not proven"), because a rewritten `keyId` reads
`key-rotated`, and an id rewritten to the tombstone reads `erased`. A signature proves the SERVER recorded that text after checking it; it is not a signature by the author.

**How long**: until the report is handled (`status` no longer `pending`), never more than 90 days from `keptAt`, erased by the live sweep (within 30 s of handling). No foreign key to `lives`; a
cascading one to the report. A cut does not mark `live_chat` reports reviewed (a line is its own report); nothing hides a line automatically. The AUTHOR's erasure anonymises `authorId` on the kept
line and it stays until handled or 90 days; the REPORTER's anonymises `reporterId`, the line stays; that account's signature alone reads `erased`.

### The 24 h alarm

The owner's commitment to the stores: a live report is answered within 24 hours on WORKING days. `LiveReportAgeScheduler` (hourly at :53) reads every PENDING `live` and `live_chat` report and prints ONE
line `[LIVE_REPORT_AGE]`: empty queue `pending=0` at `log` (printed anyway, so a stopped alarm never reads as an empty queue); all inside the commitment, `log`; one or more past it, **`error`** every
hour until answered, with the count and the oldest age, and the pointer to `/admin/moderation`; the queue unreadable, **`error`** (`the 24 h commitment is unwatched this hour`).

- No user data in the line: counts and ages.
- Working time, not wall time (`workingMsBetween`, `live-report-age.ts`): the parts of the age falling Monday to Friday in `Europe/Paris`, each day cut at the zone's own midnights, a weekend
  with a daylight-saving change exact. Public holidays count as working days (no calendar), so the alarm may fire a day EARLY, never late. Overdue is strictly past 24 h.
- One clock, the database's: `now()` and the creation instants come from one statement (`content_reports."createdAt"` is a `timestamp` read back with `::timestamptz` in the same session zone).
- Runs whatever `LIVE_ENABLED` says, because a report filed while open is still owed its answer. Purely a report: it changes nothing.

### The first-live rules

`live_rules_acceptances`: one row per account, the version accepted and when. A start is refused `403 LIVE_RULES_NOT_ACCEPTED { rulesVersion }` unless the recorded version is at least
`LIVE_RULES_VERSION` (3), or the start carries `acceptedRulesVersion` EQUAL to it, which records it (raised, never lowered) even if the start is then refused for another reason; any other value is
refused, because a client showing older rules has not shown these. Checked AFTER the mute and the association right. `GET /api/lives/rules` tells the pre-live screen whether to show them. The client
shows a rules sheet (`live_rules_*`) replacing Start with "I accept the rules" while `acceptedVersion` is below `version`, sends `acceptedRulesVersion` only then, and on a `403` re-reads and shows
the sheet again.

## Rules in force

- A live is cut by a person, never by a count of reports, because a mass of reports is a tool for harassment and posts keep their own auto-hide at 5.
- Standing is derived from rows, never from a flag with a clock, because a pruned older cut must not lift a running suspension.
- Cut and start take the per-account advisory lock before the live's row lock, because two racing cuts would otherwise both be strike 1.
- A reported line is kept for at most 90 days and only until handled, because it is the evidence and nothing more should be kept.
- Proof absent (`key-rotated`, `unverifiable`) is shown with the weight of `altered`, because it cannot be told apart from tampering.
- The three sanction pushes are never muted by an in-app setting, because a sanction on the reader's own account must reach them.
- Raise `LIVE_RULES_VERSION` whenever the rules text changes, because every member must accept the new text.
- An erased broadcaster's live is ended, never cut, because the shared tombstone id would pool every deleted member into one offender.

## How to verify

`lives.integration.spec.ts` (races: cut during a stalled store, cut + segment + join, strike order, standing, report checks, erasure), `live-report-age.spec.ts` (weekend and DST arithmetic, the three
levels, no id in the line), `live-report-signature` specs, `push-content.spec.ts`, `push-category.spec.ts`. Logs: `[LIVE_REPORT_AGE]`, `[LIVE]`.

## See also

[lives](lives.md) - [lives-chat](lives-chat.md) - [lives-viewers](lives-viewers.md) - [moderation and blocking](../moderation-and-blocking.md) -
[moderation authority](../moderation-authority.md) - [register of processing](../compliance/register-of-processing.md)
