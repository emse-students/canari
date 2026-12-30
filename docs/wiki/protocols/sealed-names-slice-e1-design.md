# Sealed names, slice E1 - the design (part 1: slicing, reuse, records, storage)

Part of [sealed-names](sealed-names.md); continues in [part 2](sealed-names-slice-e1-protocol.md). Split out to keep each page under the budget.


**Status.** E1a (the readers understand a record, nothing writes one) SHIPPED (`1.11.2`, stable `1.12.0`): `stateScope.ts`, `stateRecord.ts`, `stateSeedNotes.ts`, the placement, floor, repair, history-bundle, announce, mirror and retention rules at every site below, the server table (migration `220`), its read endpoint and its share of the live-session list. E1b (the writers) is [its own entry](../backlog.d/p1-sealed-community-state-slice-e1b-the-writers.md), `1.12.1`, built with the writers OFF and activated after the floor ([as built](sealed-names-slice-e1-writers.md#e1b-as-built-2026-12-20), [decision](../decisions/2026-12-20/the-sealed-state-writer-switches-on-after-the-floor-1-12-0.md)). The sections below say `E1a` or `E1b` where it matters.

E1 is additive: the plaintext columns stay and every reader keeps reading them; E2 moves the readers.
This section is the format and the sealing only. Everything was read from the code on 2026-12-16
(file and function names are the evidence); the first draft was reviewed the same day and nine
blockers were found and are corrected here, each marked B1 to B9.

### 0. The slicing of E1 itself: READERS SHIP FIRST

A build that does not know `state1:` REFUSES a seed whose `channelId` it cannot place, logs it, fills
the 256-seed waiting list (`awaitSalonListing`) and can stall a repair. So a writer must not exist
before the readers do:

- **E1a - understand.** The code that parses, places, keeps and opens `state1:` records and writes
  nothing: `stateScopeOf`, the scope and floor exemptions, the retention exemption, the format
  (`sealStateRecord` / `openStateRecord`), the author check, the server table, the read endpoint and
  the live-session list. Ships in one release.
- **E1b - write.** The `PUT`, the confirm, the intent journal and the writers. It turns on only once
  `minClientVersion` carries E1a (the floor is raised by its own gate, as slice C's was by
  `1.8.6`), so no build that would refuse a record is ever handed one.

The backlog entry is split the same way (E1a, E1b). E4 is BLOCKED on a measured proof that each
record is current and was opened by a device other than its writer (a writer opening its own record
proves nothing about a newcomer).

### 1. Reuse first: a state record IS a Graine v2 message of a one-message session

A record rides the machinery as it is (`canari-graine-v1` derivation, v2 header and signature, seed
distribution on the key group, repair by session id): **no new key kind, no new rotation rule, no new
proto frame.** A record is a v2 session minted for ONE write: a FRESH random 32-byte seed and a fresh
session id (`newGraineSeed`, `newGraineSessionId`), one message at `index = counter`, sealed by
`sealWithGraineV2`. Writes are rare, so there is no rotation trigger and no two-admins-mint-version-N
race: a session id namespace is the writer's own. The seed in `GraineMsg` carries
`first_index = counter` too: it is only a hint that lets a device spot a stale record (a record served at a counter below the
`firstIndex` of a session this device already holds for the SAME text), never an access rule.

What the code already gives:

- **Distribution and scope.** The seed goes out as the ordinary `GraineMsg` on the COMMUNITY key
  group, for EVERY record, a private salon's included (owner, 2026-12-16,
  [decisions](../decisions/2026-12-16/the-sealed-state-hides-names-from-the-server-only.md)). A private salon's own key group (roster
  `allowedUsers`, channel-encryption 13) is NOT used for its record: the seal hides names from the
  SERVER, not from the community.
- **Authorship.** The header `lp(label) || lp(channelId) || lp(sessionId) || lp(minterUserId) ||
  be32(index)` is AES-GCM additional data and is signed by the session's Ed25519 key, endorsed by the
  minting device's MLS credential key (`graineV2.ts`, channel-encryption 21). The minter is checked
  when the seed is stored, by `checkSeedEndorsement` in `graine/endorsement.ts`: against the key the
  key group's TREE holds for the device, else the keys the SERVER published for a device that has
  left (the weaker trust, reported as `source: 'server'`).
- **Missing seed.** `GRAINE_REQUEST_KIND_SESSIONS` by id, `missing_session_ids`, and the wait on the
  key group's drain (`salonReadGate.ts`).
- **Purge.** `StoredGraineSession.workspaceId` is stored, so `forgetCommunityGraine` removes a
  record's seed with the community.

### 2. What does NOT fit, and every place it must be fixed (B1, B3)

**One parser.** `stateScopeOf(channelId)` returns `{ kind: 'community' | 'salon' | 'roles', ... }` or
null, and is the ONLY place the reserved text is read. The texts are `state1:community:<workspaceId>`,
`state1:salon:<channelId>`, `state1:roles:<workspaceId>` (B4: roles have their own, so a roles blob
can never open as a community record or the reverse; a swap test pins it). Every consumer below calls
it; none does its own `startsWith`. Verified sites that decide by `channelId`:

| Site | What it decides today | What a state session needs |
| --- | --- | --- |
| `frameHandler.ts` `seedOutsideScope` (via `rawChannelId`, `scopeForChannel`), and the `awaitSalonListing` wait | which key group may hold a seed; an unknown salon is `unlisted` and parks, keyed by the salon id | every state record is placed on the COMMUNITY's group: a `salon` record only when its salon is registered in THAT community (a private salon's included), dropped quietly as `not-for-us` when the answered listing does not name it, never parked; a `community` or `roles` record only when it names that group's community |
| `frameHandler.ts` `seedsWeMayFloor`, `seedsWeMayKeep`, `absorbSeedBundle` | the floor of a received bundle; **one refusal drops the WHOLE bundle** | a state session is exempt from the floor, so a bundle carrying one is not dropped under `joined` |
| `repair.ts` `withheldFromUs`, `resolveRepairTargets` | whether the history rule forbids asking, and whom to ask | a state session is never withheld, and its target is found like a salon's |
| `historyBoundary.ts` (the floor, computed by the server from `channel_messages`) | the floor an answerer hands a seed at | not asked for a state session: it is handed at `firstIndex = counter` to an entitled member whatever `history_visibility` says |
| `salonReadGate.ts` `scopeForChannel` | whether a salon's group is drained before a row is judged | a state record waits for its scope's group |
| `retention.ts` `sweepExpiredGraineSeeds` | deletes a seed older than 365 days that no `channel_messages` row names (`liveGraineSessions`, `channel.service.ts`) | **see B1 below** |
| `gatherCommunityHistory` (the history bundle, cap 8 000 seeds) | what a newcomer is handed | state sessions are EXCLUDED: only the repair ask, by session id, serves them |
| the native `mobile/graine.rs` | opens a push before a WebView runs | ignores a `state1:` channelId (it never opens a record; a test, not new code) |

**Placement, exactly (E1a, revised by the owner decision of 2026-12-16).** `state1:salon:<cid>` is accepted ONLY on the community group of `<cid>`'s community, public or private salon alike; on any private salon's own group, or naming a salon of another community, it is refused as `other-salon-group` (no honest path sends it). A salon the community's answered listing did not name to this viewer (a private salon this member is not listed) is `not-for-us`: the seed is dropped without storing, at debug level (expected, not noise), and there is NO waiting list for it; if the salon is listed later the normal repair asks for the session by name. While the listing has not answered, the seed is kept as any salon seed is. A `community` or `roles` text is accepted ONLY on the community's own group, and only when its `<wid>` is that group's community; on a private salon's group, or naming another community, it is refused as `other-salon-group` (it accuses: no honest path sends it). **Who can answer a repair for a private salon's record:** anyone holding it, and only the devices the salon is listed for ever hold it, so the election walks the SALON's roster (`listMembers(<cid>, 'channel')`) on the community group; a device not listed the salon drops the seed and answers `missing_session_ids` (a seed it stored before the listing answered, for a salon the listing then did not name, is answered `missing` too, not in silence), so the walk ENDS at exhaustion. A record held only by devices the salon is not listed for is simply not found (said once at warn, `no reachable holder`); exhaustion clears the strikes, so the next ask starts the walk again. The asker that does not read the salon (an unjoined administrator) elects among the community, and a reader adds the minter of the session when still a member. **The limit, stated:** an answerer cannot tell who the server lists a private salon to (a community administrator who never joined is listed by the server's rule, not by the salon's roster), so it does not refuse a request for a private salon's seed by roster; the seed alone opens nothing, the sealed record is served only under the server's rule.

**Two sites the first draft missed (E1a).** `announceGraineRepair` never hands a state text to the listener that loads a conversation (a `channel_state1:...` history does not exist); and `gatherCommunityHistory` excludes state sessions from BOTH the sessions it reads for the answer AND the row count it compares (no false "rows do not open with this key" warning, and a store of state sessions only still answers "I hold nothing"). In `seedsTheAskerMayRead` the state sessions are split off after the roster check and BEFORE the cap, the history rule, the admission gate and the floor, not only the floor: a gate that answers silence must not silence them.

**B1 - retention.** `liveGraineSessions` answers only sessions that a `channel_messages` row names, so
a state session is never live and a community not renamed for 365 days would lose its name. Two
changes: the server's live list ALSO answers the `session_id` of every CURRENT record the caller may
read (same access rule as the read endpoint), and the client sweep EXEMPTS a stored session whose
endorsed `channelId` parses as a state scope, whatever the server answers (a failing query must never
delete a name). **The client exemption is not "every `state1:` session"** (any member could plant seeds kept for ever): it covers only the session named by a DURABLE LOCAL NOTE per record (`stateSeedNotes.ts`: counter and session id, written when this device OPENS a record, one entry per record, a newer counter replacing the older). A seed not yet opened has no note and falls under the 365-day rule and the server's live list. The exemption covers only the session of the current record: a superseded session is deleted on supersession
(below), not kept for ever.

**The `joined` exemption**, in one sentence: the current state is not history, so every entitled
member is handed a state session at its record's index whatever the setting. What this lets a
newcomer derive: older INDEXES of a one-message session, which are nothing (the session has one
message), and the server serves one row per record. The END-TO-END test starts from the newcomer: a
community set to `joined`, a device that joins after the write, asks for the record's session by
name, is answered, and opens the record. Each site above gets its own unit test and the mutation
"restore the floor at this site" must fail the end-to-end one.

### 3. The records (several, each served under the rule of the plaintext it mirrors)

NOT one blob: it would show a member the private salons' names it cannot see.

| Record | Sealed text | Holds | On | Served to | Written by |
| --- | --- | --- | --- | --- | --- |
| community | `state1:community:<wid>` | name, slug | community group | members, as `listWorkspacesForUser` is | `MANAGE_WORKSPACE` |
| salon | `state1:salon:<cid>` | name | community group, public or private salon | whoever the salon list shows it to (`channelIsListedFor`: a reader, or a community manager who has not joined); a public salon, every member | `MANAGE_CHANNEL` (no need to have joined the salon) |
| roles | `state1:roles:<wid>` | the `displayLabel` of each role | community group | members | `MANAGE_WORKSPACE` |

Corrections of the first draft: the permission is `MANAGE_CHANNEL` (singular, `CHANNEL_PERMISSIONS`),
and what is sealed for a role is its `displayLabel`, which is what members see, not
`channel_roles.name`. **The photo reference is left out of E1.** The photo is a media id the server
resolves and serves, so sealing the id alone hides nothing: E4 would need the photo's media blob to
be sealed under the record's key as well (the same CEK-on-the-device shape as every media), which is
its own work and is stated in E4's entry.

**Honest limit (owner decision, 2026-12-16).** The seal makes names opaque to the SERVER. For members, what hides a private salon's name from a community member outside it is the server's listing rule (`channelIsListedFor`: it serves the record to whoever the salon list shows the salon to, i.e. a reader or a community manager), NOT cryptography: every record's seed rides the community group, so a member outside the salon could hold the seed, but is never served the record. This is exactly today's guarantee (the server's rule), no regression; a cryptographic hiding between members was considered and dropped because an administrator who has not joined a private salon must keep seeing its name and the "Rejoindre" button.
PUBLIC salon's name is hidden from nobody in the community, as today.

**Community nicknames are not in E1** (a finding): a nickname is edited by the member it names AND by
a moderator, is dated by the server for ordering, and a report makes a moderator read its text on the
SERVER (`community-nicknames.service.ts`, `ReportedNickname`). Sealing it moves moderation.

### 4. The sealed content, the clear columns, the storage (additive)

The sealed plaintext: `{ v: 1, content, origin, basedOnPlainRev }`. `origin` is `authored` (a
permission holder wrote this on purpose) or `mirrored` (a device re-sealed whatever plaintext the
server served: only the server's word). **A mirrored record never silently replaces an authored one that is current against the plaintext revision**
(B6; since 2026-12-30 one BEHIND it may be re-sealed, judged from the revision the record signed, and a server omitting or replaying a record, or steering the plaintext revision and name, stays accepted for a device that never opened the scope until E3 removes the plaintext source, see [the heal](sealed-names-mirrored-heal.md#what-is-not-covered-and-stays-owed)), but this is NOT built as a refusal: an old client's rename over an authored record would then
come back as the OLD name at E3. How that divergence is settled is E1b's entry (the plaintext stays
the readers' authority while its revision is newer; the clear `origin_hint` column is stored for it).
`basedOnPlainRev` is ALSO a clear column (B2), so the server and a device can compare it with the
plaintext revision without opening anything.

One table `sealed_state_records`: `id`, `kind` (`community`, `salon`, `roles`), `workspace_id`,
`channel_id` (null unless `salon`), `counter`, `session_id`, `minter_user_id`, `based_on_plain_rev`,
`origin_hint`, the v2 parts (`nonce`, `ciphertext`, `signature`) as bytea (NO endorsement column: it is not verifiable from the row and the seed frame carries it), `status`
(`current` or `pending`), `updated_at`. `counter` is `bigint` with a CHECK (1 to 2^32 - 1). The roles record's content is a map from role id to `displayLabel`. **B5: `channel_id` is NULL for two kinds, and a NULL defeats a
plain unique index.** The key is TWO partial unique indexes, BOTH including `status` (at most one `current` and one `pending` row per record): (`workspace_id`, `kind`, `status`) where
`channel_id IS NULL`, and (`channel_id`, `status`) where `kind = 'salon'`, plus a CHECK tying `kind` to
nullness. E1a builds the table and the indexes; the writes (E1b) are ONE atomic conditional upsert (`INSERT ... ON CONFLICT ... DO UPDATE ... WHERE
counter < excluded.counter`), never read-then-write; two concurrent FIRST inserts of a record are an
integration test (exactly one wins, the other is refused with the winner's counter).

**B9 - one revision per record kind (columns land with E1b, their first reader being the writer).** `plain_rev` is a column on `channel_workspaces` for the
community and the roles (two columns: `plain_rev_state`, `plain_rev_roles`) and on `channels` for a
salon. A plaintext write bumps the revision of the kind it touches. (The public/private switch bump of the first draft is gone: the key group of a record no longer changes with visibility, owner decision of 2026-12-16.) A purely additive migration,
classified with `migration-class.mjs --write`.
