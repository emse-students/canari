# Sealed nicknames: the community nicknames, as their own step after the names

Part of [sealed names](sealed-names.md) (the names: [E1](sealed-names-slice-e1-design.md), [E2](sealed-names-slice-e2.md)); the owner ordered the nicknames second, after the names (2026-12-16, [decision](../decisions/2026-12-16/the-sealed-state-hides-names-from-the-server-only.md)). Principle 1 of [Nos principes](../../principes.md): what names a member is part of the conversation, and the server should not read it. The decisions of this step are in [one file](../decisions/2026-12-27/sealed-nicknames-record-per-member-and-the-report-carries-the-text.md).

## What a community nickname is today, and who reads it

A nickname lives in the membership row (`channel_members.nickname`, `nicknameSetBy`, `nicknameSetAt`, migration 149). It is written by a moderator (any member of the community) or by the member clearing their own (`mayWriteCommunityNickname`), and the server re-checks the grant, the mute and the block on every write. An MLS group's nicknames are NOT this: they ride an MLS frame the server never reads.

Every server-side reader of the TEXT, enumerated from `origin/main` (2026-12-27):

| Reader | What it does | Moves in |
| --- | --- | --- |
| `CommunityNicknamesService.list` (`GET workspaces/:id/nicknames`) | serves every member's nickname to the community's members | the readers' step |
| the `workspace.updated` event of `announce` | carries the entry, text included, to the members' sockets | the readers' step |
| `listReports` (`GET .../nickname-reports`) | the reported version's text, to the community's moderators | **this step: the report carries the text** |
| `nicknamePreviews` (the platform admin's queue) | the same, to the platform admin | **this step** |
| `writeNickname` | writes it | the writers' step |

Nothing else reads it: the push notices of a reported nickname are content-free (`communityNicknameReportContent`), and a nickname shown in a notification is composed on the device from its own copy.

## The order of the steps (the names' order, the same reasons)

1. **N1 (this page, built 2026-12-27): understand, and carry.** The device learns the record's text, format and placement, and a report carries the text. Writes nothing sealed.
2. **N2: the table and the writers, OFF.** The server table, the PUT and the confirm, behind a switch of their own (`SEALED_NICKNAME_WRITER_ENABLED`, off) - **the server half is built (2026-12-30), the device writers are not** - and the device writers. It turns on only once `minClientVersion` carries N1: a build that does not know `state1:nickname:` refuses such a seed as an unknown salon, fills the 256-seed waiting list and can stall a repair (the reason E1a precedes E1b, [design](sealed-names-slice-e1-design.md)).
3. **N3: the readers move to the device**, the plaintext still written, the opened record winning where its `basedOnPlainRev` is at or above the revision.
4. **N4 (behind a floor carrying N3, with the names' E3 and E4): the server stops serving and then nulls the plaintext.** Until then the plaintext is the authority and nothing a sealed record says outranks it.

## N1 as built

### The record's text and format (client, `stateScope.ts`, `stateRecord.ts`)

- **One record per member row**, text `state1:nickname:<workspaceId>:<memberId>`, `memberId` being the membership row's id (the id a report already names). The only FOUR-segment state text; `stateScopeOf` stays the ONE parser. The community is in the text so the record is placed on the community's key group by the text alone, as a community's or roles' record is (a member row id carries no community). Why one record per member and not one map per community, as the roles do: a nickname is written by two kinds of person (the member it names, a moderator) under different rules, and the server enforces who may write which record from CLEAR columns; one blob for everyone could not be permissioned without being read.
- **Content** `{ kind: 'nickname', nickname: string | null }`, `null` being a reset. The body is held to the ONE nickname rule (`normalizeNickname`: NFKC, invisible characters dropped, trimmed, at most 100 code points) on seal AND on open, and only the normalized form is valid: the server cannot refuse a malformed value it cannot read, so every reader does, as it does for an MLS frame's nickname. A swap test pins that a nickname record opens as no other member's, no other community's and no other kind.
- **Placement needs no new rule.** Every site that decides by `stateScopeOf` reads `workspaceId` for a community or roles text; the nickname scope carries it, so it falls on that branch (accepted only on the community's own group, `other-salon-group` otherwise, never parked). The native `push.rs` mirror skips any `state1:` text by prefix.
- **`NameStateScope`.** The writer, the heal and the reader of the NAMES handle only the three scopes the server's `sealed_state_records` holds; their types say so (`Exclude<StateScope, { kind: 'nickname' }>`), so a nickname text reaching them is a compile error. An intent of the names' writer that names a nickname is ended and accused.

### The clear revision (server, migration 259)

`channel_members."nicknameRev"` (bigint, default 0), bumped in the SAME statement as every plaintext nickname write (`writeNickname`) and served as `rev` in the list entry (additive: an older server omits it and a client reads that as unknown, never 0). It is the counter a record is sealed against (`basedOnPlainRev`, the names' `plainRev`), comparable without opening anything. `nicknameSetAt` keeps dating a VERSION (it is what a report names); the revision never repeats where two writes share a millisecond. Additive migration, `ADD COLUMN IF NOT EXISTS`, classified schema-only for the local replay, rollback `DROP COLUMN`.

### The report carries the text

A nickname report now carries `carriedText`, the text THIS device shows (`createReport(..., carriedText)`, sent by `NicknamesPanel`), so a moderator keeps reading what was reported on the day the server holds no plaintext to look it up in. Rules, each proved:

- **The reporter's word, never the server's fact.** The server normalizes it with the nickname rule and refuses a text past the limit (`nickname_too_long`); it is accepted ONLY on a `nickname` report (`REPORT_CARRIED_TEXT_NOT_ALLOWED`, 400, logged). A moderator's device holds the community key and can open the sealed record to compare (the readers' step); a platform admin is no member and reads the carried text as evidence only. A report needs a reporter who could see the version (`assertReportableNickname`), and the version is the report's subject, so a forged text can only describe a version that existed.
- **Labelled, never silent.** The moderators' list says `textSource` (`server` or `reporter`) and the platform queue `previewTextSource`; when several reporters of one version carried different texts, the queue says so (`previewTextsDiffer`, and the server logs it) instead of preferring one. The privacy policy and register C27 say the text is not verified.
- **The version check and the insert are one transaction**, the member row locked `FOR SHARE` (the write's lock order: member row, then reports), so a nickname write cannot clear a version's carried text between the check and the insert.
- **The review is keyed on the VERSION, not on the plaintext** (`nicknameReportIsCurrentSql` is `nicknameReportVersionShownSql`): a moderator's rename reviews the old version's reports and the admin's conditional clear finds its version current once the plaintext column is empty (an integration case empties it). **Still for N4 to settle, named so it is not forgotten:** `assertReportableNickname` and the journal's `hadNickname` read the plaintext column, and need a reset marker the server can read.
- **Served only while its version is the one shown, and the plaintext first.** `nicknameReportVersionShownSql` (subject equals member row and set-at, nothing about the text) lets `listReports` and the admin queue answer `COALESCE(plaintext of the current version, carried text of the version shown)`. Today the server still holds the plaintext, so the carried text is never the answer; the column is read by nothing observable before the plaintext is gone.
- **It never outlives its version or its handling.** Cleared in the statement of every write that replaces the version (a replacement, or a member clearing their own name, which leaves the report pending), by the moderator's dismissal, the platform admin's clear, the closing with a departing member and the generic review. A handled report is purged by the weekly sweep as every report is.
- **Compatibility.** The global `ValidationPipe` whitelists: an older server drops an unknown `carriedText`, an older client sends none.

### What the server still reads, stated

Until N4 the server reads every nickname exactly as before. N1 changes nothing the server can read; it adds one thing the reporter's device chooses to tell it (the text of a version it already could read). When N4 lands the carried text is the only copy of a reported text the server holds, kept while the report is pending.

## The writers' design (N2: the server half built 2026-12-30, the device writers not)

- **A `sealed_nickname_records` table of its own** (migration 266, `SealedNicknameRecord`), not a fourth kind of `sealed_state_records`: that table's unique indexes key on `("workspaceId", "kind", "status") WHERE "channelId" IS NULL`, which a per-member record would collide with, and the running image's `ON CONFLICT ... WHERE "channelId" IS NULL` could not infer a changed index during a rolling deploy. Its `memberId` references `channel_members(id) ON DELETE CASCADE`, so a departure, an erasure of the target and a community deletion remove the record with no new deletion path. One `current` and one `pending` row per member (`UQ_sealed_nickname_member_status`).
- **Who may write which record, from a CLEAR column.** A record carries `isReset` (the writer states whether it is a reset). The server applies `mayWriteCommunityNickname` (the ONE definition) with that column: a moderator any record, the member named only `isReset = true`; the mute (`mutedActorRefused`) and the block (`isBlockedBetween`) are re-checked as on the plaintext write, at the PUT and again at the confirm. The sealed content must agree with the column and every reader refuses a record whose sealed `null` and clear `isReset` differ, so a writer cannot lie without every device refusing it (the reader is N3). It also gives the journal of a moderator's clear (`nickname_cleared`) its fact without reading the text.
- **Sealed against the revision the plaintext write produced** (`basedOnPlainRev`, the `rev` the nickname PUT answers). The confirm locks the member row `FOR SHARE` and refuses `409 sealed_nickname_plain_moved` when `nicknameRev` passed it, so a plaintext write in flight is waited for, never missed. Lock order: the member row first, the records after (the plaintext write locks the member row `FOR UPDATE` first).
- **The routes** (`community-nicknames.controller.ts`): `GET workspaces/:id/nickname-records` (`{ writerEnabled, records, myPending }` in one `REPEATABLE READ` snapshot, to a member), `PUT` (pending), `POST .../confirm`, throttled at 30 writes a minute per user. The refusals are typed and additive (`sealed_nickname_writer_off` 503, `_counter_stale` and `_counter_jump` 409, `_not_pending` 409 naming the current session, `_plain_moved` 409, `_bad_request` 400); a counter must be above the current row's and at most 1000 above it, in ONE conditional upsert. No `mirrored` origin and no tombstone: a record's row lives as long as its member row, so the counter floor is the current row's.
- **Who is named by the list**: `GET .../nickname-records` serves `minterUserId` (the setter) to every member of the community, exactly as the plaintext list serves `nicknameSetBy`. It is stated, not silent: the setter of a nickname is visible to the community's members, and an erased setter shows the anonymous marker. Registered under C27 in [register-canari-feed](../compliance/register-canari-feed.md).
- **An erased minter**: the record stays (the nickname is about its target); the erasure replaces `minterUserId` with its anonymous marker (`sealed_nickname_minters`, like `nicknameSetBy`), and the reader's author check, which compares the row's minter with the session's ENDORSED sender, must treat that marker as "rely on the endorsement alone" (N3). A pending row not confirmed within 7 days is swept (`SealedStateSweepScheduler`, its own try, never behind the switch).
- **The switch** `SEALED_NICKNAME_WRITER_ENABLED` is read on every call; the dev and production compose files do not carry it, so it is off there until the lead flips it. **Not built, and why:** the device writers (seed minting, intent journal, distribution on the community key group, resume, the nickname gestures) are the names' `stateWriter` machinery re-pointed at a per-member scope, about the size of the names' own E1b client half, and the table has no reader before N3; they are the next PR.

## Tests of N2 (server half)

`sealed-nickname-writer.service.spec.ts` (the switch is exactly `true` and is not the names' switch; 503 and 400 before the database is touched; the sweep deletes only pending rows; mutations named in the file) and `sealed-nickname-writer.integration.spec.ts` against PostgreSQL in CI only (migration idempotent, pending then current, one current row per member, stale and jump refusals, the `isReset` rule, non-member, mute and block, a not-pending session, `plain_moved` keeping the row pending, the grant re-checked at the confirm, cascade with the member row, the erasure statement, the sweep).

## Tests of N1

`stateScope.test.ts` (the four-segment text, every malformed shape null, no other kind accepts four segments), `stateRecord.test.ts` (the swap tests, the body rule), `NicknamesPanel.svelte.test.ts` (the report sends the shown text; mutation: dropping the argument fails it), `moderation.service.spec.ts` (normalized, null when empty, too long refused, any other type refused; mutation: dropping the type guard fails it), `community-nicknames.integration.spec.ts` against PostgreSQL in CI (migration 259 idempotent and writing no row, the revision bumped per member in one statement, the carried text served only while its version is shown and after the plaintext, cleared by every closing). `bun run check` types the three narrowed sites.
