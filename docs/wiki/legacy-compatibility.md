# Legacy compatibility - the shims still standing, and the date each one may go

Every entry here is a branch that exists ONLY to keep working against something older than the
current protocol. Each one is dead weight the day its condition is met, and each one is a place where
a future reader has to reason about two protocols at once.

**Why this file exists rather than a comment per site.** A compatibility shim is invisible once it
works: nothing fails, nothing warns, and the condition that would retire it is never re-checked. So
the condition is written down HERE, and the removal becomes a diary entry somebody acts on rather
than an archaeology exercise. Every shim below also carries a comment at its site pointing back here.

**Nothing below is WORK.** Each entry is a date, and the code change behind it is minutes. What is
being waited on is the world, not a decision - do not "do" these early, and do not re-argue them.

## The floor rule: raised when both stores serve the latest update (owner, 2026-10-24)

**`minClientVersion` is raised, on both estates, to the latest stable as soon as BOTH Play AND the App
Store serve it** - read with `bun tools/play-vitals/vitals.mjs` and the App Store state, never inferred.
It replaces every per-entry "the user's gesture, when the time comes": a removal condition below names
the version the floor must pass, and this rule is what moves the floor there. The raise is a production
setting, so it is done by the owner or with the owner's go, and written into the entry it unblocks.

**The floor is `1.12.0` on both estates.** Read 2026-12-21 from `GET /api/version` on production AND on dev (so this line states a read, not an intention), once both stores served `1.12.0`; the entries it retires are the table [below](#entries-1120-retires-the-floor-raise-of-both-estates-2026-12-21). Before it the floor read `1.8.6` (raised 2026-12-06, owner's yes for production, once Play production and the App Store served `1.8.7`), and before that both estates read `1.8.3` (raised 2026-11-29, once both stores served `1.8.3`), and before that `1.7.0` (raised 2026-11-20 on the owner's decision of
2026-11-18; the entries that raise retired are the `1.7.0` table below). An older figure on this page
is the floor at the date its entry names.

### Entries `1.12.0` retires (the floor raise of both estates, 2026-12-21)

The test of the `1.8.3` table applies: a removal here is the floor ALONE or a date already past. Each row is
removed in the pull request of that day, with its test; a removal deploys only to an estate whose floor
reads `1.12.0` (both do).

| Entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Condition                                                                                                                                                                                                                                                           | Disposition at `1.12.0`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/minesweeper/stats` (kept for builds up to `1.11.1`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | floor past the stable carrying the player profile                                                                                                                                                                                                                   | **REMOVED**: the route is gone (`minesweeper.routes.spec.ts` pins it); `MinesweeperService.stats` stays, the player profile reads it                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| The client still declaring `admin-queues-1` on the socket (`ADMIN_QUEUES_CAPABILITY`, `SOCKET_CAPABILITIES`)                                                                                                                                                                                                                                                                                                                                                                                                                                    | both estates serve `1.8.4` or later and no rollback goes below it                                                                                                                                                                                                   | **REMOVED**: the constant, its list entry and the test's expectation; the gateway still reads the name as declaring nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| A cross-tab `outbox_entry_*` event with no `conversationId` (`onTabOutboxEvent`, dated 2026-12-15)                                                                                                                                                                                                                                                                                                                                                                                                                                              | a date, past                                                                                                                                                                                                                                                        | **REMOVED**: the shim block and its four tests; `conversationId` is required on the three event types and on their three publishers                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A visible system notice with no `message_id` (dated 2026-12-15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | the archive past 90 days AND a floor that mints the id                                                                                                                                                                                                              | **KEPT, premise refuted 2026-12-21**: a silent `groupNamed` statement draws a notice with no id of its own, so requiring one would drop it ([entry](#2026-12-15---a-visible-system-notice-with-no-message_id))                                                                                                                                                                                                                                                                                                                                                                         |
| A form editor that cannot draw a priced grid's "Obligatoire" switch (`productGridRequiredOnSave`'s `chosen = false` branch, `revisionItems`, the payload's `gridRequiredSwitch`)                                                                                                                                                                                                                                                                                                                                                                | floor `1.6.12` AND the `form_drafts` count of old-editor revisions at 0                                                                                                                                                                                             | **REMOVED**, count read 0 on both estates 2026-12-21: `productGridRequiredOnSave` reads `item.required === true` alone (both copies of the contract), `ProductGridFormContext` lost its two fields, `revisionItems`, `gridRequiredPayload` and the DTO field are gone, specs updated                                                                                                                                                                                                                                                                                                   |
| The client branches for a server older than the client, read from `GET /api/version` or the check: `rankedFeeds` (Pour toi and the ranked CanaReels list, `serverRankedFeeds`, `rankedFeedsKnown`, the `followed` and `feed=all` fallbacks, the `shape: 'followed'` stored marker), `formAnswerEdit`, `eventReach`, `formWaitlist`, `gridRequiredSwitch` (`gridRequiredSwitchOn`, the empty-ORDER rule and its `PRODUCT_GRID_EMPTY` and `PRODUCT_GRID_NOT_REQUIRED` words) and `myAnswers` (the `GET :id/submission` fallback, `getSubmission`) | each flag was introduced by a stable at most `1.8.0` (`git tag --contains`: `1.6.9`, `1.6.12`, `1.7.3`, `1.8.0`), both estates serve `1.12.0` or later and say `true` on `/api/version` (read 2026-12-21), and a rollback never goes below the last stable `1.12.0` | **REMOVED**: the `server*` readers, their fields in `appVersion.ts`, every `false` branch and its tests, the files `gridRequiredGate.ts` and `calendar/eventReach.ts`, five strings (`form_pgrid_refusal_not_required`, `form_view_error_order_empty`, `form_refusal_grid_empty` and the two guest twins); the server's `/api/version` fields stay, always `true`, and `GET :id/submission` was REMOVED 2026-12-23 (no client of the floor calls it). A stored Pour toi copy in the old `followed` shape is still deleted on read (`rowsInListShape`: a device copy, not a capability) |
| The `DEVICE_REVOKED` accusing wording, the keyset pull's `after` date form, the dated `sender_device_id`, `remove_reaction`, `pin`/`unpin` and `read_receipt` replays                                                                                                                                                                                                                                                                                                                                                                           | a date still ahead, or a rollback-floor or measured-silence half the floor does not prove, or native code and an MLS path                                                                                                                                           | **KEPT**: each is its own pull request (the keyset form is a hot path of the delivery service and wants a deep review)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

### Entries `1.8.3` retires (the floor raise of both estates, 2026-11-29)

**A removal stops carrying what an older build sends, so it deploys only to an estate whose floor
already reads `1.8.3` - both do.** The test applied to every entry of this page: is its removal
condition the floor ALONE? An entry whose condition also names a measured silence, a date, a
server-side switch or a count stays until that is met too (a floor read proves no silence: the floor is
enforced by the update gate in the client, and a build below it may still send until it meets the
gate). A legacy shape AT REST (old rows, old device state) is never retired by a floor: it needs a
measured backfill.

| Entry                                                                                                                                                                                           | Carried by                                                                          | Disposition at `1.8.3`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The `admin-queues-1` capability gate (gateway `requiresCapability` edge filter on `chat:channel_events`, `ADMIN_QUEUES_CAPABILITY` in gateway, social-service and client)                       | floor `1.7.1`                                                                       | **REMOVED on the server; the client's declaration went 2026-12-21** (it was kept one more release: a server rolled back to 1.8.3, or not yet deployed beside a 1.8.4 store build, still filters on it; see the entry below): the badges' frame goes to every session of the account; `publishChannelEvent` lost its `requiresCapability` argument; the gateway's channel-event fan-out no longer filters; a socket still naming `admin-queues-1` is read as declaring nothing. The `join-ask-1` and `addressed-history-1` gates stay (`chat:messages` path, hashes shared with chat-delivery) ([chat-gateway](services/chat-gateway.md)) |
| The restore options' `originsDigest` and the client's `dropLegacyOriginRefusal`                                                                                                                 | floor `1.8.0`                                                                       | **REMOVED**: `originsDigest()`, `allowedOriginsDigest()`, the response field and their specs; the client record drop and its test. A stale `canari_restore_origin_refused` record on a device is read by nothing ([account-restore](account-restore.md))                                                                                                                                                                                                                                                                                                                                                                                 |
| `PRODUCT_GRID_COLUMN_SET_DIVERGED` for a form editor that cannot word it                                                                                                                        | floor `1.8.0`                                                                       | **CLOSED**: nothing in the code was a shim (the refusal is the contract's own); the entry and the older-editor wording of the forms page are deleted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| An older build heads an anonymous answer's week "Date & heure"                                                                                                                                  | floor `1.8.0`                                                                       | **CLOSED**: a tolerated degradation with no branch; entry deleted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| An answerer on `1.7.3` or older answering one ask twice (#4061)                                                                                                                                 | floor `1.7.3`                                                                       | **CLOSED**: no shim was kept; the asker's `answered-already` refusal stays as the right answer, and a line of it is now a defect ([history-answer-addressing](protocols/history-answer-addressing.md#the-rules-as-built))                                                                                                                                                                                                                                                                                                                                                                                                                |
| The anonymous-form cursus join (`predatesAnonymousCursusJoin`, `ANONYMOUS_CURSUS_JOIN_MIN_CLIENT_VERSION`, `assertJoinAnnounced`'s `[LEGACY]` branch)                                           | floor `1.7.3`                                                                       | **KEPT**: also waits on a week of `[LEGACY]` silence on production, which only a log read can prove, and the floor was raised today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| The pre-`1.7.0` declared-questions branch (`predatesDeclaredFields`), `guestFields` alone, an export without identity or comment words, `GET /api/posts/my-scheduled`                           | the account fields, the declared questions, the choice comment, `scheduled-to-edit` | **KEPT**: each also waits on a week of `[LEGACY]` silence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A PIN check with no intent registers; a PIN from before salts re-registers                                                                                                                      | floor `1.7.2` + silence of two lines; counts at zero or 2027-02-20                  | **KEPT**: a measured silence and a date                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PUT associations/:id/lydia-business-key` answering `410` (with the `GET` status), and an explicit slug on association creation                                                                 | floor only                                                                          | **REMOVED** by the follow-up of #4253 (2026-11-29): both routes, `isLydiaBusinessKeySet`, `CreateAssociationDto.slug` and the explicit-slug branch of `AssociationsService.create` are gone, with their specs; a slug is only ever derived from the name ([associations](frontend/modules/associations.md#the-slug-is-a-technical-id-derived-by-the-server-never-shown-typed-or-edited-user-2026-10-26))                                                                                                                                                                                                                                 |
| The `X-Canari-Client-Version` floor of `/api/lives`, the `join-ask-1` gate, the send ledger's no-epoch parse, the plaintext native cache reader, the device-notice marker, the `klipy_cid` drop | floor (older state on a device)                                                     | **KEPT**: they touch MLS state, native code, the lives rig or data at rest on a device, which a floor does not retire; each stays regardless, as the `1.6.6` pass already ruled                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A group invite link with no name in its fragment, the carte directory line with no roster, a `notepad` row, live segments, the historical Lydia account, the old-format salon rows              | step 3 of sealed names, a roster backfill, a drain count, rows                      | **KEPT**: conditions beyond the floor, or a shape at rest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### The feed address forwards a search link to `/search` (2026-12-08)

**Shim:** `frontend/src/routes/posts/+page.ts` `load` forwards `/posts?q=<words>` (the URL the SEO
`SearchAction` advertised until 2026-12-08, so indexed by search engines) and `/posts?search=1` (the
magnifier of `1.9.0`/`1.9.1` clients and their bookmarks) to `/search` with a 307, before anything of
the feed is asked for ([universal-search](frontend/universal-search.md)).

**Removal condition:** the floor passes the release that ships the dedicated page (both estates read
it, see the floor rule above) AND the edge logs show no request for `/posts?q=` or `/posts?search=`
over 30 days (an indexed link is not retired by a floor). Until both hold, keep it: deleting it as
"unused code" turns every old link into a feed with the search silently ignored.

### The push-unregister route, REMOVED (2026-12-06)

`DELETE /api/mls/push/unregister/:deviceId` (`unregisterPushToken`) existed for builds up to `1.8.3`, which sent it at every sign-out. Its condition was the floor alone (`1.8.4`); the floor reads `1.8.6` since 2026-12-06, so the route and its `api` table line are gone (a revocation ends the device's push rows server-side, [sessions](sessions.md)). Nothing at rest depended on it.

### Removal once `minClientVersion` passes `1.9.0` - the journal's string `reason` (2026-12-06, dated 2027-01-15)

- **What.** `GET /api/moderation/journal` (`readJournal`, `moderation-journal.ts`) answers each row with
  the stored `reason` STRING and, beside it, `reasonParts: { code, note }` (built once by `splitReason`).
  Builds before `1.9.0` draw `reason` as text (`ModerationJournalList`), so the string stays for them;
  the `1.9.0` list draws `reasonParts` through the reason labels, as the notice does. Replacing the
  field by the object broke every store build into "Motif : [object Object]".
- **Removal condition.** `minClientVersion` >= `1.9.0` on both estates, and no sooner than 2027-01-15
  (the date the stable of `1.9.x` is expected to be served by both stores). Then drop `reason` from
  `JournalRow` and from the client type, and the assertion that carries both
  (`bde-moderation.integration.spec.ts`, "names the actor"). Nothing at rest depends on it.
- **Measured by.** Nothing needed; the floor is enforced by the update gate.

### Request bursts, second pass: the per-role permissions route and the batch route's absence (2026-12-20)

**Server shim.** `GET /api/channels/roles/:roleId/permissions` is no longer called by the app (the admin
panel reads each role's `permissions` from the workspace read), but builds up to `1.12.0` still call it
once per role, so the route stays. **Removal condition:** `minClientVersion` >= `1.12.1` on both estates
(the release carrying the batch); then delete the route, `getRoleBasePermissions` and its specs. Nothing
at rest depends on it.

**Client shim.** `getPostsByIds` answers `null` after one 404 (a server older than `POST /api/posts/by-ids`),
and `readPostCoalesced` then reads each post with `GET /api/posts/:id`. Only a dev/production version gap
(or a rolled-back server) reaches it. **Removal condition:** both estates serve a server carrying the route
(production at `1.12.1` or later); then drop the `null` branch, `postsByIdsRouteMissing` and its test.
`GET /api/posts/:id` itself stays: it is the single read everything else uses.

### The revoked-leaves read by `POST` (2026-11-30)

- **What.** `GET /api/mls/groups/:groupId/revoked-leaves` (`listRevokedLeaves`) answers the group's own
  device keys (`held`) and the revoked devices among them; the client intersects it with its tree and
  asks the `POST` about the leaves outside `held` only ([audit 4.3](frontend/weak-network-audit-2026-11-10.md)).
  **The server's `POST` is NOT the shim and stays:** it answers those uncovered leaves (a pending row
  cleaned up before a revocation, a Welcome never delivered, a purge that recorded nothing...) and a
  group the `GET` refuses with `413`. The shim is the client sending the WHOLE tree to a server whose
  `GET` answers `404` (`fetchRevokedLeaves` in `mlsDeliveryApi.ts`, one `[LEGACY]` warn per session).
  A `404` is what proves the route is the missing part: the `GET` is skipped for the rest of the
  session only after the `POST` that followed it ANSWERED. A `404` from an old instance during a
  rolling deploy switches that session to the `POST` too - still correct, it costs bandwidth only.
- **Removal condition.** Both estates serve the `GET` (read `GET .../revoked-leaves` on each, never
  inferred), which makes the `404` branch dead on the next client release: delete it, the
  `revokedLeavesGetMissing` flag and its spec cases.
- **Measured by.** The `[LEGACY] revoked-leaves` warn from clients (zero once both estates serve the `GET`).

### A legacy shape at rest: a carte directory line with no roster (2026-11-14)

- **What.** A carte published before the structured roster stores each directory entry as
  `{ assoId, line }`: the printed names, no account id
  ([carte-vie-asso](carte-vie-asso.md#rules)). Such a publication is **served as stored until the
  first account erasure or its map's next publication**. An erasure cannot tell whose name a line
  holds, so the first one after this change blanks EVERY non-empty line-only entry, in every map
  (`settleCarteDirectory`, matched by `LEGACY_DIRECTORY_LINE` in `account-erasure.ts`); the map stays
  live with that roster text withheld. No new one is written: a publish refuses it
  (`CARTE_ROSTER_UNSTRUCTURED`), and an editor older than the roster is told to reload.
- **Measured by.** The WARN the social service writes once per map an erasure blanks:
  `[CARTE] account erasure of user=... withheld N legacy directory line(s) of live map <id> until
  its next publication`, and the refusal's WARN `[CARTE] publish of map <id> refused:
  CARTE_ROSTER_UNSTRUCTURED`.
- **The step that closes the past (owner, 2026-11-14).** An account erased BEFORE this change is
  still on the live maps - a card with its id, a name in a line - and no later erasure matches its
  id. So the lead REPUBLISHES EVERY LIVE MAP ONCE, right after the release carrying #3526: a publish
  by the new editor keeps current members only and stores rosters, so those cards and the legacy
  lines go (the gesture, step by step:
  [carte-vie-asso](carte-vie-asso.md#after-the-release-that-carries-3526-republish-every-live-carte-once)).
  No migration. It is done when both counts below read `0` (cards and roster members whose
  `userId` has no `users` row) and the line-only count of the removal condition reads `0`:

  ```sql
  SELECT
    (SELECT count(*) FROM poster_projects p,
            jsonb_array_elements(CASE WHEN jsonb_typeof(p.publication -> 'units') = 'array'
                                      THEN p.publication -> 'units' ELSE '[]'::jsonb END) u,
            jsonb_array_elements(CASE WHEN jsonb_typeof(u.value -> 'cards') = 'array'
                                      THEN u.value -> 'cards' ELSE '[]'::jsonb END) c
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE id::text = lower(c.value ->> 'userId')))
      AS cards_of_no_account,
    (SELECT count(*) FROM poster_projects p,
            jsonb_array_elements(CASE WHEN jsonb_typeof(p.publication #> '{directory,zones}') = 'array'
                                      THEN p.publication #> '{directory,zones}' ELSE '[]'::jsonb END) z,
            jsonb_array_elements(CASE WHEN jsonb_typeof(z.value -> 'assos') = 'array'
                                      THEN z.value -> 'assos' ELSE '[]'::jsonb END) a,
            jsonb_array_elements(CASE WHEN jsonb_typeof(a.value -> 'members') = 'array'
                                      THEN a.value -> 'members' ELSE '[]'::jsonb END) m
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE id::text = lower(m.value ->> 'userId')))
      AS roster_members_of_no_account;
  ```

- **Removal condition.** No map stores a line-only entry any more - this count reads `0` - **and no
  restorable backup predates this change**: a restore brings line-only entries back, and the
  erasure replay that follows it must still blank them.

  ```sql
  SELECT count(*) FROM poster_projects
   WHERE publication IS NOT NULL AND EXISTS (
     SELECT 1
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(publication #> '{directory,zones}') = 'array'
                                      THEN publication #> '{directory,zones}' ELSE '[]'::jsonb END) z,
            jsonb_array_elements(CASE WHEN jsonb_typeof(z.value -> 'assos') = 'array'
                                      THEN z.value -> 'assos' ELSE '[]'::jsonb END) a
      WHERE a.value -> 'members' IS NULL
        AND COALESCE(a.value ->> 'line', '') <> '');
  ```

- **Then delete.** The blanking branch of `settleCarteDirectory`, its predicate
  `LEGACY_DIRECTORY_LINE` (and its use in `ERASURE_CARTES_TOUCHED` and `CANDIDATE_CARTES_SQL`), and
  `cartesWithheld` with the WARN `internal.controller.ts` writes from it. The publish refusal stays:
  it is the rule, not a shim.

### A PIN check with no intent still registers, unconfirmed (2026-11-20)

- **What.** `POST /api/mls/security/pin-check` registers an account's first PIN only on
  `intent: 'create'` (a first setup that asked the PIN twice) and answers `intent: 'unlock'` with
  `not-set` ([auth](frontend/modules/auth.md#pin-and-device-key)). An app older than #3909 sends no
  intent, so a body with none is answered as before: it REGISTERS on an account with no PIN, through
  the same conditional write (`checkPinVerifier`, `security.controller.ts`). That branch is the
  unconfirmed registration the PIN audit closed, kept open for those builds only.
- **Measured by.** The two lines the service writes for a body with no intent, a registration AND
  an unlock (an older app unlocks with no intent too):
  `[PIN_VERIFIER] legacy client (no intent) registering for <user> - unconfirmed` and
  `[PIN_VERIFIER] legacy client (no intent) unlocking for <user>`.
- **Removal condition.** The client floor passes the first stable carrying #3909 (`1.7.2` at the
  earliest), AND a week of silence of BOTH lines on production.
- **Then delete.** The registration of a body with no intent: such a body is then treated as
  `unlock` - never a `400`, so a build above the floor that somehow omits it still unlocks, and an
  account with no PIN is answered `not-set`. The spec case `LEGACY: a client sending no intent still
  registers` becomes "a body with no intent is an unlock", and both log lines go.

### A PIN reset with no attempt resets unconditionally (2026-12-02)

- **What.** `POST /api/mls/security/pin-reset` deletes the account's verifier only for the salt the
  client's `attempt` names, once per attempt ([auth](frontend/modules/auth.md#the-attempt-fence-2026-12-02)).
  An app older than the fence sends no attempt, so a body with none resets unconditionally, as before
  (`resetPin`, `security.controller.ts`). The other direction: a store build ahead of its server
  meets `POST pin-reset-fence` answered `404`, read as `unfenced` - the salt alone decides, as before.
  A third population: a reset STAGED by a build before the fence and left unsettled journals the
  bare salt fingerprint, which was never sent as an attempt. Its settle fences that value (always
  `fenced`) and decides by the salt as before; a changed salt is logged as "another reset (another
  device, or a request from before the fence)", since that old unconditional request may have been
  this very reset.
- **Measured by.** `[PIN_RESET] legacy client (no attempt) for <user> - reset unconditionally` on the
  server, and `[PIN_RESET] ERROR: the server does not fence reset attempts` in a client log (a 404
  counts only when the service itself answers it - JSON with `statusCode: 404`; a proxy's 404 is no
  answer).
- **Removal condition.** The client floor passes the first stable carrying the fence, AND a week of
  silence of the server line on production. The client's `unfenced` branch goes once every estate
  runs that stable's server (it is the store build's gap, closed by the stable's own deploy).
- **Then delete.** The unconditional delete of a body with no attempt (answer it `400`), the
  `unfenced` fate, its 404 branch in `fencePinResetAttempt`, and the spec cases `LEGACY: a body with
  no attempt` and `NO ANSWER from an OLDER server`.

### A PIN from before salts re-registers on its next check (2026-11-20)

- **What.** A `pin_verifier` row with `salt IS NULL` holds a verifier derived from the old
  predictable salt, which no client computes any more. `GET pin-salt` gives it a salt IN PLACE and
  marks its verifier `LEGACY_UNSALTED_VERIFIER` (`security.controller.ts`): `pin-status` reads it as
  registered, and the next `pin-check` - `unlock` included - re-registers the PIN typed, unconfirmed,
  as the pre-salt check did ([auth](frontend/modules/auth.md#pin-and-device-key)). Deleting the row
  instead told someone with a PIN that they had none.
- **Measured by.** One `GROUP BY` on production: `SELECT salt IS NULL AS unsalted, verifier =
  'legacy-unsalted' AS marked, count(*) FROM pin_verifier GROUP BY 1, 2`; and the service's lines
  `[PIN_SALT] new salt minted for <user> (legacy row, ...)` and `[PIN_VERIFIER] legacy unsalted PIN
  of <user> re-registered`.
- **Removal condition.** Both counts at zero, OR **2027-02-20**, whichever comes first. The date
  exists because the counts may never reach zero: an account dormant since the salts arrived (July 2026) never asks for its salt, and the shim would then live for ever.
- **On that date, what is left.** One migration turns every remaining row into a placeholder: a
  marked row loses its marker (`verifier = ''`, its salt kept), and an unsalted row is deleted (the
  next `GET pin-salt` mints a fresh placeholder). Those accounts are then asked to CHOOSE a PIN,
  twice, at their next unlock - their old PIN was never comparable since July, and no server fact
  can re-register it once the marker is gone.
- **Then delete.** The `IsNull()` branch of `getPinSalt`, the `LEGACY_UNSALTED_VERIFIER` branch of
  `checkPinVerifier`, the constant, and the spec cases `a PIN from before salts`.

### Entries `1.7.0` retires (the floor raise of both estates, once both stores serve `1.7.0`)

"Carried by" is read as for `1.6.6` below (`git tag --contains` on the squash commit found by its
`(#N)` subject, the first `vX.Y.Z` tag without a hyphen). **A removal REFUSES what an older build
sends, so it deploys only to an estate whose floor already reads `1.7.0`.**

| Entry                                                                                                                                       | Carried by                                                      | Disposition at `1.7.0`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A salon invitation notice sent as a localized sentence (`CHANNEL_NOTICE_IDS_WRITER_ENABLED`, `channelNotice.ts`)                            | #3676, `v1.7.0`                                                 | **REMOVED**: the inviter always sends `{ "newUsers": [id] }`, which every floor build draws in the reader's language ([chat](frontend/modules/chat-envelope-and-events.md)). **Stays:** the legacy-sentence branch of `channelSystemEnvelope` - rows are never rewritten, so a salon archive holds sentence notices for ever                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| An unsealed history answer, and an ask with no `answerKey` (`noteUnsealedAnswerOnce`, the answerer's unsealed branch in `sendBundleChunks`) | #3775, `v1.7.0`                                                 | **REMOVED**: an unsealed answer to a keyed ask is refused at error and nothing of it ingested; a `history_digest`, `history_range` or `history_pull` with no well-formed `answerKey` is malformed and answered nothing (as one with no `requestId` is, D211); `noteHistoryAsk` requires the secret, and only the join push stays unkeyed ([history-answer-addressing](protocols/history-answer-addressing.md#sealing-the-answer-to-the-asker---option-b-2026-11-17)). The withheld-device broadcast guard of `sendBundleChunks` went with it: an answer that cannot be addressed is now never sent at all. **Measured 2026-11-22:** a keyless `history_digest` still reached a `1.7.1` device, because the floor is enforced in the client only: a build below `1.7.0` that has not met the update gate can send one. The receiver says it ONCE per sender and conversation, typed `history-ask-without-answer-key`, AT ERROR (a current build sending one would be a defect or a forgery, and the frame carries no build to tell them apart); the line is the drain measure, and goes with the first floor that is enforced past it |
| The bound on register asks said at warn (`REGISTER_ASKS_MAX`, `endSpentRegisterAsks`)                                                       | #3777, `v1.7.0`                                                 | **RAISED, not removed**: the bound stays (a server that cannot address), its end line is now at error, naming its causes - every floor responder answers or declines `register` when it can, so what reaches it is a defect or a server that cannot address; an unvouched asker is declined as `'withheld'` and ends at info                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The iOS fold of the app's former seed mirror (`fold_legacy_seed_mirror`, `push.rs`)                                                         | #3768, `v1.7.0`                                                 | **REPLACED**, as this entry prescribed: `seed_mirror_home` deletes `{app_data_dir}/graine_seeds.json` unread (`remove_graine_mirror`, under the mirror lock) - a store update skips versions, so the floor does not prove every install folded, and the App Group's copy already holds what the last lifecycle copy put there; the function and its tests are gone, and `migrate_legacy_files` deletes that copy at the first start instead of resealing it. **Accepted loss, said:** a seed the older foreground stored after its last lifecycle copy (a background task, a crash) is in the deleted file only, so that salon session's pushes show the generic banner until it rotates; the app still opens it ([channel-encryption section 27](protocols/channel-encryption.md#27-the-iphone-held-two-seed-mirrors-and-the-one-without-the-extensions-seeds-won---fixed-2026-11-17))                                                                                                                                                                                                                                              |
| An unbounded booking space read by a build older than migration 153 (nothing to remove)                                                     | #3196, `v1.6.9`                                                 | **CLOSED**: entry deleted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| A media caption edit read by a build older than the caption edit (nothing to remove)                                                        | #3368, `v1.6.11`                                                | **CLOSED**: entry deleted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| An institution post from a build older than the reach (nothing to remove)                                                                   | #3314, `v1.6.10`                                                | **CLOSED**: entry deleted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| An institution event from a build older than the event reach (nothing to remove)                                                            | #3460, `v1.6.12`                                                | **CLOSED**: entry deleted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| The single pricing slice of a fill page (D32)                                                                                               | D32                                                             | **kept**: it has a server-version half and constrains a rollback; its own pull request                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `guestFields` alone, an export without identity words, an answer from a build without the declared questions, `GET /api/posts/my-scheduled` | the account fields, the declared questions, `scheduled-to-edit` | **kept**: each also waits on a week of `[LEGACY]` silence, which no floor read proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

**Met by an earlier floor and still standing - not judged in this pass:** the `1.6.6` and `1.6.2`
tables' kept rows, and the entries waiting on a count, a held migration or a later release (the `sig`
link, the categories route, KILL-2's ledger). Their removals are their own pull requests.

### Entries `1.6.6` retires or unblocks (the owner's raise of 2026-11-08)

"Carried by" is the first stable whose history holds the pull request (`git tag --contains` on its
squash commit as it sits on `main` - the `mergeCommit` GitHub reports for an older pull request may
no longer be on `main`, so read the commit by its `(#N)` subject:
`git log origin/main --format='%H %s' | grep -E "\(#N\)$"`, anchored on the SUBJECT - `git log --grep`
also matches commit BODIES, so a later commit that merely cites `#N` would be taken for it). **A removal REFUSES what an older
build sends, so it deploys only to an estate whose floor already reads `1.6.6`.**

| Entry                                                                                                                                                                                                                                                                   | Carried by                                                                             | Disposition at `1.6.6`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/associations/spaces/audiences`, the whole-table rule read of an older `/admin/spaces`                                                                                                                                                                         | #2951, `v1.6.3`                                                                        | **REMOVED** (route, `listAudiences`, its spec case): such a request now reaches `associations/:id/audiences` with `spaces` as the id, a `400` from its `ParseUUIDPipe`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| A body-less `PATCH /api/posts/:postId/pin                                                                                                                                                                                                                               | unpin`, pinned in the ONE space that fits (`onlySpace`, `space_required`)              | #2984, `v1.6.3`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **REMOVED**: `PinPostDto.spaceId` is required, a body naming no space is a `400`; `space_required` and `GOVERNS_ANY_SPACE_SQL` are gone |
| A list profile save resending its unchanged `parentAssociationId` (`dropUnchangedPlatformFields`, dated 2027-05-03, "or earlier once the floor is a build that stopped resending it")                                                                                   | #2964, `v1.6.3`                                                                        | **REMOVED** with its `[LEGACY]` line: any parent a non-admin sends is the typed `403`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| An admin preset without `EDIT_PROFILE` on a member add (`legacy-admin-presets.ts`, dated 2027-05-03, "or earlier once the floor carries the flag")                                                                                                                      | #2964, `v1.6.3`                                                                        | **REMOVED** with its `[LEGACY]` line: the mask is written as sent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| An institution's republication request accepted by a build that never showed its audience (nothing to remove)                                                                                                                                                           | #2965, `v1.6.3`                                                                        | **CLOSED**: no floor build can meet the stuck case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| A creator managing two BDEs reading an old build's generic creation error (nothing to remove)                                                                                                                                                                           | #2986, `v1.6.3`                                                                        | **CLOSED**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A post whose comments are withheld (`canSeeComments`), a live chat withheld (`withheld`), a moderation tombstone (`removedByModeration`) drawn by a build that knows none of them (nothing to remove)                                                                   | #2998, #3014, #2999, `v1.6.5`                                                          | **CLOSED**: three dead controls no floor build draws                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PUT /api/associations/read-grants/comments` answered `204` and ignored (the switch "voit les commentaires" is retired), `readers: []` on `GET /api/associations/read-grants`, and the tolerant `canSeeComments === false` / live `chatWithheld` branches of the client | the admin sheet of builds before 2026-12-23, and any client of a post served before it | **OPEN**: removed once the floor passes the stable that carries the retirement ([backlog](backlog.d/withheld-client-branches-removal.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| The CanaReels modes `singlePhotos`, `singleMedia` and the link kept out without `withLinks` (`full-screen-post-sql.ts`)                                                                                                                                                 | #3056, #3062, #3074, `v1.6.6`                                                          | **REMOVED** (2026-11-11, five entries): one clause, `FULL_SCREEN_POST_SQL`, read by `multiMedia` alone, links allowed; the three DTO fields are gone (the whitelisting pipe strips them, so a floor client that still sends them gets the same list); the cache key keeps `+carousel-links`, the one every floor client already used. A stale web tab of a pre-`1.6.6` bundle degrades rather than breaks: a `v1.6.5` bundle receives the link posts and drops them, and a tab older than `multiMedia` gets the reels only. The floor does not reach a web tab left open, so this is the tolerated cost; `list-posts-query.dto.spec.ts` pins the strip (never a `400`) |
| The client sending `singlePhotos`, `singleMedia` and `withLinks` beside `multiMedia` (`buildListPostsSearchParams`)                                                                                                                                                     | server version, not a floor                                                            | **REMOVED** in the same pull request: the client sends `multiMedia=true` alone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `kind=reel` on `feed=all` read as `feed=reels`                                                                                                                                                                                                                          | #2990, `v1.6.3` (server)                                                               | **kept**: the client switch to `feed=reels` is not made, so the floor that retires it is the stable that will carry it, then a week of `[LEGACY]` silence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| The further-device self-join held shut                                                                                                                                                                                                                                  | needs D2/D3 (`1.6.7` at the earliest)                                                  | not met                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

**Met by an earlier floor and still standing - not judged in this pass:** every row of the `1.6.2`
table below, and a salon access rewrite with no `baseAccessRevision` (#2445, `v1.5.0`), which that
table did not re-check. Their removals are their own pull requests; the ones owed a measurement
(the PKCE warning, the presence GET line) or touching MLS state, data at rest or native code (the
send ledger, the join-ask gate, the plaintext native cache, the device-notice markers) stay
regardless.

### Entries `1.6.2` unblocks (both estates read it, 2026-11-04)

"Carried by" is the first stable tag containing the pull request (`git tag --contains`). **Nothing is
removed by this change**: removal is its own pull request, and an entry with a second half keeps waiting
on it. The first eleven rows were already met by `1.6.0`; the last four need `1.6.1` or `1.6.2`.

| Entry                                                           | Carried by                                | Still owed besides the floor                                                                          |
| --------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Send-ledger entry with no epoch                                 | #2269, `v1.5.0`                           | -                                                                                                     |
| Member clients that still Add automatically                     | #2358, `v1.5.0`                           | - (the rule becomes true; nothing to remove)                                                          |
| The `join-ask-1` capability gate                                | #2442, `v1.5.0`                           | -                                                                                                     |
| Add-lock release with no token                                  | #2426, `v1.5.0`                           | -                                                                                                     |
| Plaintext native cache reader                                   | #2271, `v1.5.0`                           | -                                                                                                     |
| OIDC callback with no PKCE verifier                             | #2317, #2326, `v1.5.0`                    | the `without a PKCE verifier` warning silent for a week on production, and the redirect hardening     |
| `follow-status` answers `following: true` for a pending request | #2616 (WP-F4), `v1.5.1`                   | -                                                                                                     |
| Explicit slug on association creation                           | #2545, `v1.5.1`                           | -                                                                                                     |
| `PUT lydia-business-key` answers `410`                          | #2772, `v1.5.2`                           | -                                                                                                     |
| `X-Canari-Client-Version` on `/api/lives` routes                | #2812, `v1.6.0` (floor condition `1.5.4`) | -                                                                                                     |
| `klipy_cid` drop                                                | `v1.2.9`                                  | - (already met at floor `1.5.1`)                                                                      |
| Presence GET (server half)                                      | #2661, `v1.5.1`                           | the `legacy GET /api/presence served` line absent from production for a week                          |
| Paid-form tier codes of #2667 (wording only)                    | #2667, `v1.5.1`                           | -                                                                                                     |
| Device-notice marker named by the key in hex                    | #2871, `v1.6.1`                           | every build has run since and migrated its markers (data at rest: the floor alone does not retire it) |

**NOT unblocked by `1.6.2`** (judged at `1.6.6`, above): the entries whose carrying pull request first ships in `v1.6.3` (the
institution's republication consent, #2965; WP-PIN's body-less pin, #2984; `GET spaces/audiences`, #2951;
`kind=reel` on `feed=all`, #2990; the creator-with-several-BDEs error, #2986), a restored message with
no author signature (#2276, `v1.5.0`; the oldest unsigned message must also leave retention), and the
refresh cookie on `tauri://localhost` (a desktop measurement). Entries not named here were not re-checked.

---

## What the 2026-08-17 gate actually retired, and what it did not

`minClientVersion` went to **0.14.0** on 2026-08-17. The gate is enforced IN THE CLIENT ONLY:
`isBelowMinClientVersion` and `shouldBlockSessionUnlock` (`stores/appVersionCheck.svelte.ts`) block
the login and the MLS unlock of a build that carries them. The server refuses no old client, so the
gate says what a build that obeys it can do, never what reaches the server.

It was assumed at the time that this retired most of this page. **Measured, it retired exactly one
entry**, and the distinction is worth keeping because it is the one this page was getting wrong:

- **A shim that humours a LIVE PEER is retired by the gate.** Only one was:
  `history_bundle` with no `since`, deleted 2026-08-17.
- **A shim that decodes DATA AT REST is not**, whatever the fleet is running. The bytes were written
  before the change and they are still there; the gate says nothing about them. Four entries below.
- **A shim that protects the SERVER's response shape is not either**, because the replacement has
  never shipped. One entry below, and it has no date for that reason.

**And a date is only worth what the mechanism under it is worth.** These four were dated on the claim
that `history:{groupId}` expires after `RETENTION_WINDOW_MS`. It did not: the key carried a TTL
_refreshed on every write_, and `HISTORY_STREAM_MAXLEN` bounds the entry COUNT, so a group under the
cap kept every row it had ever held, for ever. Measured on production 2026-08-17: **four of five
streams still carried rows from before 2026-08-15**, at 1 to 11 entries each, in streams nowhere near
the 8 000 cap. The write path now trims by `XTRIM ... MINID` at `RETENTION_WINDOW_MS`
(`messaging.service.ts`), which is what makes the dates below mean something.

**One deliberate break, recorded here so it is not read as an oversight.** `DELETE
/api/channels/workspaces/:id` requires a `confirmationName` since 2026-08-18, and a client that does
not send it is refused. No shim was written on purpose: that route stopped archiving and now destroys
a community outright, while older clients still ask "are you sure?" in the words of the reversible
action. Accepting their call would let them destroy something behind a warning that no longer
describes it, so the missing argument IS the protection - see
[social-service](services/social-service-communities.md#deleting). It retires itself when no client
below 0.15.0 remains; there is nothing to delete when it does.

**And one deliberate NON-break, recorded for the same reason.** `DELETE /api/channels/:channelId`
made the identical archive -> destroy move on 2026-08-20 and took **no** new argument. The rule the
entry above establishes is not "a delete that becomes real needs a token" - it is _check what the
deployed clients are promising before changing what the server means_. Here they were already
promising it: `chat_delete_channel_confirm` has read "Supprimer definitivement le canal #x ?" since
`5babb466` (2026-06-16), the first version of the string that shipped. A gate would have broken
working clients to protect them from a warning that was accurate all along - see
[social-service](services/social-service-communities.md#deleting).

---

## Removable at floor 1.2.7

**Audited 2026-10-15, against `main` at `9f7ccfef8`**, when the user reported `1.2.7` served by BOTH
stores (Play `1.2.8`, the App Store `1.2.7`), so that `minClientVersion` could rise from `1.0.3` to
`1.2.7`. A removal marked "with the floor" REFUSES what an older build sends, so it may only deploy
once `minClientVersion` reads `1.2.7` or more **on the estate it deploys to**: `platform_config` is
PER ESTATE (production and `dev.canari-emse.fr` each hold their own row), so the floor is raised in
`/admin/platform` on BOTH, dev included, or a pre-release carrying a refusal breaks a dev tester on an
older build. "First release" is the first stable tag containing the replacement (`git tag --contains`);
a shim is removable by the floor only when that release is `<= 1.2.7`. A floor never retires DATA AT
REST: those rows need a count, then a migration.

| Shim (entry below)                                                                                                                                                                                                                                   | Condition                                                                                                                                                                                                                                                                                                                                                                                                                                      | Met at floor 1.2.7?                                                                                                                                                                               | Data at rest                                                                                           | Removal size                                                                                                                  | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `paymentMethod: 'stripe'` STORED                                                                                                                                                                                                                     | rows written before 2026-10-08                                                                                                                                                                                                                                                                                                                                                                                                                 | no - data                                                                                                                                                                                         | `purchase_records` and `submissions`                                                                   | none                                                                                                                          | KEPT for good (2026-11-19): live readers tell it apart from `online` and NULL, and on a form-source purchase it is the only processor marker ([diary](#no-date-yet---a-stored-paymentmethod-of-stripe-written-before-the-stripe-removal))                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Salon push held for a sender with no `seedFrame`                                                                                                                                                                                                     | floor >= first release sending `seedFrame`                                                                                                                                                                                                                                                                                                                                                                                                     | version YES (`v0.18.28`); proof NO                                                                                                                                                                | none                                                                                                   | server refusal + Kotlin hold registry, native                                                                                 | NOT removed: nothing has measured that EVERY admitted send carries the frame (the server never stores it), so a required field could refuse an honest send. Owed: a log of frame-less non-silent sends, read for a week, then a native PR                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Server `legacyTitle`/`legacyBody` on social/form pushes                                                                                                                                                                                              | clients reading `contentKey` (2026-08-19)                                                                                                                                                                                                                                                                                                                                                                                                      | version YES (`v0.14.1`)                                                                                                                                                                           | none                                                                                                   | ~-50 lines server + Kotlin + Swift arms                                                                                       | NOT removed: dropping them leaves an iOS alert EMPTY whenever the NSE does not run, a visible behaviour change, not a removal. Needs a decision and an iPhone reading                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Reaction push keeps wire type `social` + a generic `body` (`notify-reaction`; had no entry here)                                                                                                                                                     | clients knowing `reaction: 'true'` (2026-08-15)                                                                                                                                                                                                                                                                                                                                                                                                | version YES (`v0.14.0`)                                                                                                                                                                           | none                                                                                                   | server + Kotlin dispatch                                                                                                      | NOT removed, same iOS-alert question as the row above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Post `images` field (in and out, `posts.service.ts`; had no entry here)                                                                                                                                                                              | clients sending `media`                                                                                                                                                                                                                                                                                                                                                                                                                        | not established                                                                                                                                                                                   | `posts.images` is the column itself                                                                    | DTO + normaliser                                                                                                              | NOT removed: the client switch is undated; find it before judging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Pre-MLS send path + `queued_message.content`                                                                                                                                                                                                         | log silence (`LEGACY_CONTENT_PATH`/`_ROW`), dated 2026-11-19                                                                                                                                                                                                                                                                                                                                                                                   | not a version question                                                                                                                                                                            | the column                                                                                             | `else` arm + migration                                                                                                        | owed: log read + count + migration                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Graine v1 reader                                                                                                                                                                                                                                     | 0 unsigned rows                                                                                                                                                                                                                                                                                                                                                                                                                                | NO                                                                                                                                                                                                | 373 rows (2026-10-14; re-read 2026-11-14: unchanged, newest 2026-10-09, 0 unsigned rows written since) | -                                                                                                                             | revisit 2027-10-13                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `read_receipt` (both entries), `remove_reaction`, `pin`/`unpin` undated, no `sender_device_id`, no `message_id`                                                                                                                                      | live peers (met) AND archive retention                                                                                                                                                                                                                                                                                                                                                                                                         | live half YES, archive NO                                                                                                                                                                         | Redis history streams                                                                                  | per entry                                                                                                                     | dates 2026-11-13 to 2026-12-15 stand                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Refresh cookie on `tauri://localhost`                                                                                                                                                                                                                | floor AND a desktop measurement                                                                                                                                                                                                                                                                                                                                                                                                                | floor YES, measurement NO                                                                                                                                                                         | none                                                                                                   | -                                                                                                                             | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| MiConnect `formation`/`promo` claims                                                                                                                                                                                                                 | WP9                                                                                                                                                                                                                                                                                                                                                                                                                                            | NO (not a version)                                                                                                                                                                                | Authentik attributes                                                                                   | -                                                                                                                             | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /history` bare array                                                                                                                                                                                                                            | replacement shipped, then floored                                                                                                                                                                                                                                                                                                                                                                                                              | NO (never shipped)                                                                                                                                                                                | none                                                                                                   | -                                                                                                                             | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `LEGACY_PERMISSION_MAPPING` (`channel-role.entity.ts`; no entry here)                                                                                                                                                                                | no `channel_roles` row holds an old key                                                                                                                                                                                                                                                                                                                                                                                                        | not a version question                                                                                                                                                                            | `channel_roles.permissions`                                                                            | 1 map + 1 hook                                                                                                                | owed: count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Form `dependsOn`/`dependsValue` (`forms/visibility.ts`; no entry here)                                                                                                                                                                               | no stored form uses the pair                                                                                                                                                                                                                                                                                                                                                                                                                   | not a version question                                                                                                                                                                            | `forms.items`                                                                                          | reader branch                                                                                                                 | owed: count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| State blob v1 header WRITER (`frame_v1`, CORRUPT-1/2)                                                                                                                                                                                                | floor >= the reader (`v0.18.18`)                                                                                                                                                                                                                                                                                                                                                                                                               | YES                                                                                                                                                                                               | it CHANGES device data at rest                                                                         | 1 line + `serverProse.test.ts`                                                                                                | FLIPPED in its own MLS PR (PK1, 2026-10-17, unshipped until a tag carries it); the LEGACY reader stays for blobs not yet rewritten ([backlog](backlog.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `MLS_STATE_SEAL_V2_WRITER_ENABLED`                                                                                                                                                                                                                   | `minClientVersion` AND the web rollback floor >= the tag carrying the HARDENED v2 reader (#2074) - a v2 reader alone (`v1.2.7`) is not enough: `v1.2.7` and `v1.4.0` misread a refused v2 blob, the second as `STATE_ALTERED`                                                                                                                                                                                                                  | NO (floor `1.2.7`; the hardened reader is in no tag yet)                                                                                                                                          | it CHANGES device data at rest                                                                         | 1 line in its own PR, then the encrypt worker                                                                                 | NOT done: #2074 ships the reader with the writer OFF ([mls-protocol](protocols/mls-protocol.md#v2---the-browser-seals-with-webcrypto-every-platform-reads-it-2026-10-12))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SEALED_STATE_WRITER_ENABLED` (social-service env, off by default; `frontend/src/lib/utils/graine/stateWriter.ts` asks the records answer's `writerEnabled`; [sealed-names E1b](protocols/sealed-names-slice-e1-writers.md#e1b-as-built-2026-12-20)) | `minClientVersion` >= `1.12.0` on the estate the writer writes to (the first stable carrying the readers, E1a: a build without them refuses a `state1:` seed, fills the waiting list and can stall a repair)                                                                                                                                                                                                                                   | NO (floor `1.12.0` on dev AND production since 2026-12-21; the switch is ON on dev since 2026-12-21 and set ON in production in the 1.12.1 deploy)                                                | it CHANGES server data (a record per write)                                                            | the env line, in its own PR with the privacy policy                                                                           | the order is decided ([decision](decisions/2026-12-20/the-sealed-state-writer-switches-on-after-the-floor-1-12-0.md)): floor on dev, switch on dev, floor on production, switch on production                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CHAT_REEL_WRITER_ENABLED` (`reels/chatReelWriter.ts`, [reels-in-chat](frontend/modules/reels-in-chat.md#7-the-work-packages-in-order) item 6)                                                                                                       | `minClientVersion` on the estate the writer writes to >= `v1.2.2`, the first stable carrying the reader (#1659, RC-1: a reel message is drawn as a tile, never as a downloadable chat video); a push says "CanaReel" from `v1.3.1` (#2112, RC-7), below it "video" - a softer line, not a misread. RC-6's "CanaReel supprime" (#2911) is NOT part of the floor: an older reader draws the player's expired state on the same `410`             | YES on both estates, read 2026-11-02 from `GET /api/version`: production `1.5.1`, dev `1.2.7` (the push half too on production; on dev a `1.2.7`-`1.3.0` device would announce a reel as "video") | none                                                                                                   | the floor is a precondition, nothing to remove                                                                                | MET - re-read 2026-11-16 from `GET /api/version`: both estates serve `minClientVersion` `1.6.6`, above the reader, the push line and the `410` tombstone (#2911, `v1.6.3`), so every admitted client draws a chat reel as a tile and a purged one as "CanaReel supprime"; **the switch is a constant `true` since the `1.7.0` production flip** ([21.1](frontend/modules/reels-in-chat.md#211-the-switch-and-the-flip-pr))                                                                                                                                                                                                                                                        |
| The `1.2.1` key-group epoch floor (backlog owed line)                                                                                                                                                                                                | floor >= `1.2.1`                                                                                                                                                                                                                                                                                                                                                                                                                               | YES                                                                                                                                                                                               | -                                                                                                      | -                                                                                                                             | closed (floor `1.5.1` on production, read 2026-10-31)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Group removal hold (#1878)                                                                                                                                                                                                                           | floor >= the release carrying it                                                                                                                                                                                                                                                                                                                                                                                                               | YES on production since 2026-10-29 (floor `1.2.9`)                                                                                                                                                | -                                                                                                      | -                                                                                                                             | floor met                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET mls/groups/:id` and `GET mls/group-info/:id` answer `{ found: false }` / `{ groupInfo: null }` instead of a bare `null` (an empty untyped 200), #2428                                                                                           | the server deploys                                                                                                                                                                                                                                                                                                                                                                                                                             | not a version question: a deploy-order WINDOW                                                                                                                                                     | none                                                                                                   | -                                                                                                                             | A stable ships both stores BEFORE production deploys, so for days new native clients talk to the old server. There, an empty untyped 200 reads as `error`, so a group deleted for everyone is not auto-purged on those clients until the server ships. That costs cleanup, not data. Once the server deploys, OLD clients change too: `fetchGroupInfo` returns `null` instead of throwing on an unpublished base (benign), and their `GroupInfo fetch failed` warn goes quiet ([chat](frontend/modules/chat-outbox-sending.md))                                                                                                                                                   |
| Send answered without `receivedAt` read as accepted-undated (`postApplicationMessage`, #1878)                                                                                                                                                        | no estate runs a chat-delivery older than #1878                                                                                                                                                                                                                                                                                                                                                                                                | not a client version question                                                                                                                                                                     | none                                                                                                   | the `null` arm                                                                                                                | kept: harmless (the copy is undated); only the API's PARSEABLE JSON reaches it since 2026-10-25 - a non-JSON 2xx is no answer ([chat](frontend/modules/chat-outbox-sending.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `canari_post_feed_kind` drop (`posts/retiredFeedKind.ts`, run by the feed's `load`)                                                                                                                                                                  | every device that ran a `1.2.9-alpha.2`/`.3` has opened the feed once on a later build                                                                                                                                                                                                                                                                                                                                                         | not a version question (alphas only)                                                                                                                                                              | one device-global `localStorage` key                                                                   | 1 module + 1 call                                                                                                             | remove with the first stable after `1.2.9` ([reels](frontend/modules/reels.md#the-canareels-entry---an-icon-beside-the-tabs-that-opens-the-viewer-user-2026-10-16))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Plaintext native cache reader (`native_cache::open_file`/`open_line`, the `Plaintext` arm, and the one-pass migration)                                                                                                                               | floor >= the release carrying the at-rest seal                                                                                                                                                                                                                                                                                                                                                                                                 | NO (unreleased)                                                                                                                                                                                   | `graine_seeds.json`, `fcm_message_cache*.ndjson` on devices not yet updated                            | 2 match arms + 3 migration functions                                                                                          | waits for the floor ([diary](#no-date-yet---a-plaintext-native-cache-written-by-a-build-older-than-the-at-rest-seal))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| OIDC callback with no PKCE `code_verifier` (`auth.controller.ts`, `oidcCallback`)                                                                                                                                                                    | floor >= `1.5.0` (the first stable carrying the client half; MET, floor `1.12.0` since 2026-12-21), AND the `without a PKCE verifier` warning silent for a week on production                                                                                                                                                                                                                                                                  | the floor half YES; the warning is read at removal                                                                                                                                                | none                                                                                                   | 1 branch: refuse instead of warn                                                                                              | waits for the floor ([diary](#no-date-yet---an-oidc-callback-with-no-pkce-verifier))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `klipy_cid` drop (`utils/chat/retiredKlipyCustomerId.ts`, run at the root layout's mount)                                                                                                                                                            | every install older than 2026-10-16 has started once on a later build - a CLIENT FLOOR, since an install that never updates keeps the key and also keeps sending it                                                                                                                                                                                                                                                                            | `minClientVersion` past the release carrying it                                                                                                                                                   | one device-global `localStorage` key, the per-install id older builds sent to KLIPY                    | 1 module + 1 call                                                                                                             | remove with the first stable after the floor passes that release ([chat](frontend/modules/chat-gif.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Send-ledger entry with no epoch (`sendRatchetLedger.ts`, `parseKey`)                                                                                                                                                                                 | floor past the first stable carrying #2269                                                                                                                                                                                                                                                                                                                                                                                                     | NO (unreleased)                                                                                                                                                                                   | `mls_send_ledger_<user>` in `localStorage` on devices not yet updated                                  | 1 parse branch + 1 debt arm                                                                                                   | waits for the floor ([diary](#no-date-yet---a-send-ledger-entry-with-no-epoch-written-by-a-client-older-than-2026-10-23))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Plaintext live key: the `"liveKey"` column, `openLiveKey`'s plaintext arm, `LivesService.sealPlaintextKeys` (migration 110)                                                                                                                          | 0 rows with `"liveKey" IS NOT NULL` on both estates, read AFTER the first deploy carrying 110 has fully replaced the previous replica                                                                                                                                                                                                                                                                                                          | not a version question (server only)                                                                                                                                                              | `lives."liveKey"`                                                                                      | 1 arm + 1 sweep step + a migration dropping the column, the index and `lives_key_one_form`                                    | owed: the count below, then that migration ([lives](services/lives.md#the-live-key-at-rest))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `follow-status` answers `following: true` for a PENDING follow request (`posts.controller.ts`, `getUserFollowStatus`; WP-F1)                                                                                                                         | floor past the first stable carrying the request screens (WP-F4), which read `status`                                                                                                                                                                                                                                                                                                                                                          | NO (unbuilt)                                                                                                                                                                                      | none                                                                                                   | drop `following`, or make it mean accepted                                                                                    | waits for the floor. An older client's button shows the leave action for a request, so its user can withdraw what they asked; reading `following` as "accepted" would show "Suivre" and leave the request unwithdrawable there ([profiles-and-access](profiles-and-access.md#follow-requests-member-reposts-and-visibility-between-spaces---the-decisions-of-2026-10-25-all-shipped))                                                                                                                                                                                                                                                                                             |
| The account-seat `awaitingAdmission` on the groups list read off `deviceMembership.awaitingAdmission` when a row lacks it (`syncAdmissionFlags`, `admissionState.ts`; #2894)                                                                         | production's chat-delivery serves the top-level field (one read of `GET mls/users/:userId/groups` on production showing it)                                                                                                                                                                                                                                                                                                                    | not a client version question: a deploy-order WINDOW, a store build ahead of production                                                                                                           | none                                                                                                   | the `??` arm and its WARN line                                                                                                | remove once production serves the field; until then each pass that takes it logs `[DISCOVERY] [WARN] ... read off this device's seat`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| The `join-ask-1` capability gate: `group.join_ask` / `group.join_ask.settled` reach only devices every session of which declared `join-ask-1` (chat-delivery `JOIN_ASK_PUBLISH_LUA`, gateway `requiresCapability`)                                   | floor >= the first stable carrying the ask frames (#2442), raised once BOTH stores serve it                                                                                                                                                                                                                                                                                                                                                    | NO (unreleased)                                                                                                                                                                                   | none - the gateway's twin hash `addressing:join-ask:*`, one field per session with a TTL               | the twin hash + its script + the `requiresCapability` field + `JOIN_ASK_CAPABILITY` in three places; the presence check stays | waits for the floor: an older build routes only `channel.`/`workspace.` frames and would log each ask as reaching no handler, so until the floor the gate is what keeps that line from every older client ([mls-protocol](protocols/mls-protocol.md#who-admits-a-new-person-2026-10-23), [chat-gateway](services/chat-gateway-presence.md#presence))                                                                                                                                                                                                                                                                                                                              |
| A `closed` admission classification dropped at load (`drop_closed_admission_policies`, `mls-core` `state.rs`; review of #2817)                                                                                                                       | every device that ran a dev build of #2815 has loaded its state once on a later build - dev and alpha builds only, nothing shipped `closed` to a store                                                                                                                                                                                                                                                                                         | not a version question (dev/alphas)                                                                                                                                                               | `PersistedState.admission` in `mls.bin`                                                                | 1 function + 1 call + 1 test                                                                                                  | remove 2027-02-01, or when the fix-forward re-arms the rule - whichever is first, since a re-armed rule writes `closed` again and must not have it dropped ([mls-protocol](protocols/mls-protocol.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `canari_admission_frozen` removed at session setup (`forgetLegacyAdmissionFreeze`, `setupMessageHandler.ts`; review of #2817)                                                                                                                        | every device that ran a dev build of #2815 has opened a session on a later build                                                                                                                                                                                                                                                                                                                                                               | not a version question (dev/alphas)                                                                                                                                                               | one device-global `localStorage` key, read by nothing                                                  | 1 function + 1 call + 1 test                                                                                                  | remove 2027-02-01 ([mls-protocol](protocols/mls-protocol.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `posts.pinned`, the retired global pin: read by nothing since WP-PIN, and UNMAPPED from the entity since 2026-11-04, so no INSERT names it any more (#3023); dropped by migration 134 (#3024, held: a DROP)                                          | 128 applied on BOTH estates (MET: dev through `v1.6.3-alpha.6`, production through `v1.6.3`, 2026-11-03 - its one flagged post carried, `INSERT 0 1`); AND **each estate the drop reaches already serving a build with the unmapping** - production (`git merge-base --is-ancestor <#3023 squash commit> prod-released`) AND dev: no pre-release carrying 134 is cut while dev runs an image without the unmapping, since dev applies it first | MET (2026-11-07): #3023 first shipped in `v1.6.4-alpha.3` (dev) and the stable `v1.6.5`; `prod-released` (`v1.6.6`) and `dev-deployed` both contain it                                            | the column; one `true` row on production, already carried into a space pin                             | migration 134 `ALTER TABLE posts DROP COLUMN IF EXISTS pinned`                                                                | **not in the release that unmaps it**: migrations apply BEFORE the rolling replacement, and every image up to `v1.6.4-alpha.2` names `"pinned"` in the column list of each `INSERT INTO posts` (TypeORM lists every mapped column, `DEFAULT` for an unset one), so a drop in the same deploy fails every post created by an old container until the rollover ([durable-rules](durable-rules-release-deploy.md)). **AND A ROLLBACK FLOOR, for good once 134 ships**: a rollback to ANY image older than #3023 fails every post INSERT on that estate, so the oldest image a rollback (the emergency path included) may reach is `v1.6.4-alpha.3` on dev and `v1.6.5` on production |
| `internal/reel-purge` with NO `reason` read as the pre-RC-14 delete (`purgeReels`, `media.service.ts`; review of #2898)                                                                                                                              | BOTH estates run the social-service carrying RC-14, which always names one                                                                                                                                                                                                                                                                                                                                                                     | not a client version question: a deploy-order WINDOW (media-service may be replaced before social-service, or rolled back past it)                                                                | none                                                                                                   | the `undefined` arm, its warn and the controller's absent-reason branch                                                       | remove once both estates deploy RC-14: then a missing reason is a `400`. Until then the old caller gets the old delete for a file no LIVE chat hold keeps; for a file a live chat hold keeps, the post hold is RELEASED and the answer is `refused` (the old caller drops its post row on any answer, and an older reel worker counts outcomes by name, so `released` would read as NaN), since that caller cannot say moderator from post end and the release is the safe reading - each call logs `Reel purge ... with NO reason - an older social-service` ([media-service](services/media-retention.md#reel-files-and-holds))                                                 |
| `X-Canari-Client-Version` floor on every `/api/lives` route (`live-client-version.ts`, `LiveEnabledGuard`; new 2026-10-31, shipped with `1.5.4`)                                                                                                     | the global `minClientVersion` floor >= `1.5.4` AND production serves `1.5.4` on both stores - then every client that can reach a lives route sends the header                                                                                                                                                                                                                                                                                  | NO (lives are off in production until `1.5.4`)                                                                                                                                                    | none                                                                                                   | the header constant, `liveClientVersionAllowed` and one guard branch (~40 lines), the web client's `withClientVersion`        | owed at the floor: a request with NO header is REFUSED (that is what a `1.5.1`-`1.5.3` build sends, the only evidence the server has), so the rig and `tools/live-bench` send `1.5.4`; once the floor covers them the branch is dead and goes ([lives](services/lives.md))                                                                                                                                                                                                                                                                                                                                                                                                        |
| `kind=reel` on `feed=all` (or no feed) read as `feed=reels`, the CanaReels viewer's list (`resolveListFeed`, `posts/list-feed.ts`; 2026-11-03)                                                                                                       | (1) BOTH estates serve `feed=reels`, then the client sends it; (2) `minClientVersion` >= the first stable sending it, and the `[LEGACY]` line silent                                                                                                                                                                                                                                                                                           | (1) MET (#2990, `v1.6.3`, on both estates); the client still sends `feed: 'all'` (`reels/allReels.ts`), so (2) has not begun                                                                      | none                                                                                                   | 1 branch + its spec cases + 1 log                                                                                             | owed: the client switch, then a floor past the stable carrying it, then a week of silence ([diary](#no-date-yet---kindreel-on-feedall-read-as-the-canareels-viewer-list-2026-11-03))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**Owed to the user, read-only, before any migration above** (production Postgres, as
[databases](infrastructure/databases.md#reaching-it-from-a-workstation) describes):

```sql
SELECT count(*) FROM queued_message WHERE content IS NOT NULL;
SELECT count(*) FROM channel_roles WHERE permissions ~ '(MANAGE_WORKSPACE|MANAGE_CHANNELS|MANAGE_ROLES|MODERATE_MESSAGES|INVITE_USERS|SEND_MESSAGES)';
SELECT count(*) FROM forms WHERE items::text LIKE '%"dependsOn": "%';
SELECT count(*) FROM channel_messages WHERE "signature" IS NULL AND "senderSessionId" IS NOT NULL;
SELECT count(*) FROM lives WHERE "liveKey" IS NOT NULL;
```

---

## The diary

### The referents' push left the opt-in set (2026-12-23, removal at floor `1.12.3`)

**What:** `referent_activity` was an opt-in category in `1.12.0` to `1.12.2` and is an ordinary opt-out one now
([decision](decisions/2026-12-23/vss-the-first-real-scheme.md)). **What an old app does:** it still sends the id in
`enabled` on every save; `PUT /mls/notification-preferences` DROPS it (never a 400, which would fail every save of
that account) and logs `[NOTIF_PREF] legacy opt-in id referent_activity dropped` with the client version. An old
app's switch is false when the account never chose, since it reads the enabled set. **Removal:** the
`LEGACY_OPT_IN_REFERENT_ACTIVITY` filter in `notification-preferences.controller.ts`, once `minClientVersion` is
at or above `1.12.3` (floor rule above), and that alone; the line going silent is a second witness to read, not
the condition.

### A frame an old app does not know: `calendar_personal` (2026-12-19)

**What:** a snapshot of the Calendrier's personal layer, a silent control event on the account's own "Mes notes" thread
([decision](decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md)). **What an old app does:** it ignores the
unknown event and ACKs it, so nothing blocks the delivery queue; it has no personal layer and shows none. It keeps
the Calendrier as before. **Removal:** nothing to delete (the frame is the design); no old path is kept alive for it.

### Frames an old app does not route (2026-12-17)

**What:** `live.list.changed` (social-service, a live went on air) and `calls.sibling.changed` (chat-delivery,
a device's call presence changed) are content-free frames the feed card and the sibling-call notice are told by
([live](frontend/modules/live.md#the-feed-card-is-told-not-polling-2026-12-17), [chat-delivery](services/chat-delivery.md)).
**What an old app does:** it routes neither prefix, so each frame costs one unhandled-type line in ITS in-app
log and nothing else; it keeps its own poll of `GET /api/lives` and its own sibling check on resume, so it loses
no behaviour. **A NEW client on an OLD server** (a client built before the server that sends the frames is deployed, or a server rolled back): no frame ever comes, so the live card appears at the next feed load or socket reopen instead of within seconds, and the sibling-call notice at the next session start or socket reopen; nothing breaks, it is only later. That is the assumption, accepted: the estates deploy the server first.
**Removal:** nothing to delete on the server (the frames are the design); the old polls leave with
the client that carries them, at the floor raise past the release shipping the signal.

### `workspace.state.written` is gated behind a server switch (2026-12-22)

**What:** social-service publishes `workspace.state.written` (ids only) when a sealed state record is confirmed, so a peer re-reads its opened names ([E2](protocols/sealed-names-slice-e2.md)). **What an old app does:** `workspace.` is routed, but a client older than the first build that handles this type ends at `channelEventHandler`'s last branch and prints `[ERROR] Unhandled channel event type` plus a `console.error` on EVERY member device at every rename, role edit and salon creation, and the unknown type stays accusing on purpose. So the publish is OFF unless `SEALED_STATE_EVENT_ENABLED=true`, which ships unset. An old app loses nothing while it is off (it re-reads at its next listing, as before).
**Removal:** the lead sets `SEALED_STATE_EVENT_ENABLED=true` once `minClientVersion` is at or above the first build that routes the frame (the one carrying `onStateRecordWritten`, `1.12.2` if it ships there); then the switch itself is deleted (the frame becomes the design) at the next floor raise.

### Media batch fields 19 and 20 (2026-12-09)

**Site:** `MediaMsg.batch_id` and `batch_count` (`libs/proto/canari.proto`), read by `mediaBatchFromProto`.
**Why nothing is kept alive for old clients:** they skip the two unknown fields and draw the photos of one
send as separate messages, as before. A new client reading an old message sees a media sent alone.
**Removal condition:** none - the fields are optional by design and stay; there is no shim to retire
([media batch stack](frontend/modules/media-batch-stack.md)).

### The shared MiGallery key (2026-12-06)

**Site:** `AvatarService` (core-service, `MIGALLERY_AVATAR_API_KEY || MIGALLERY_API_KEY`) and
`resolveGalleryPreviewKey` (chat-delivery `url-guard.ts`, `MIGALLERY_PREVIEW_API_KEY || MIGALLERY_API_KEY`),
each logging WARN once when it takes the shared key; plus the `MIGALLERY_API_KEY` lines of both
compose files, `.env.example`, `env-manifest.tsv`, the two workflows and `MIGRATION.md`.
**Why it exists:** one key read by two services meant narrowing it for one purpose broke the other
(avatars `403` for 18 minutes, 2026-12-06). The split needs two keys minted by a human, so the code
accepts the old one until they exist, as a signal and not a path.
**Removal condition:** `MIGALLERY_AVATAR_API_KEY` and `MIGALLERY_PREVIEW_API_KEY` are set in production
AND dev (a deploy with no `using the shared legacy MIGALLERY_API_KEY` WARN in either service's log), then the old
key is deleted in MiGallery and in GitHub. The removal is minutes of code; the owner's steps are in
[MIGRATION](../../infrastructure/MIGRATION.md).

### Removal once every account has opened its state on a build with KILL-2 - the `localStorage` ledger migration (#2515)

`mls-client/stateLedgerMigration.ts` moves the seen-ciphertext marks
(`history_seen_cipher:<user>:*` and its index) and the send ledger (`mls_send_ledger_<user>`) from
`localStorage` into the MLS state, once per state without the `ledger-format` key. A count of states
without the format is not measurable server-side (the state is sealed), so the condition is the
floor (`minClientVersion`) at the first stable carrying #2515, plus one release cycle. Removing it
early costs one re-walk per account that had not migrated - never a lost message.

### Removal when fewer than 10 distinct pair links are seen over 7 days, floor at the token release - the `sig` agenda link (owner, 2026-11-14)

**Site:** the `sig` branch of `GET /api/associations/calendar/feed.ics` and of the anonymous
`calendar/feed` (`assertAgendaAccess`, `assertAgendaSignature`, `legacySelectionRead` and its
`DailySightings` in `associations.controller.ts`), `POST calendar/feed-signature` and
`AssociationsService.signAgendaFeedSelection`, and `legacyAgendaLinkShape` / `logDigest`
(`agenda-signature.ts`).
**What a `sig` read is answered:** a link names no holder, so the JSON feed answers it the events
with every field naming an account (`createdBy`, `validatedBy`, `rejectedBy`) at `null`
(`withoutAccountIds`); the `.ics` never carried one.
**What it humours:** a calendar subscription saved from a selection link (`?campus=..&formation=..`,
`?campus=..`, `?associationId=..` with `&sig=`, D40 amended 2026-10-06), and a store build older than
the token link, whose modal still asks `feed-signature` and builds such links. Since 2026-11-14 a link
is its holder's (`?token=`, [D40 re-decided](profiles-and-access.md#d40-re-decided-2026-11-14---the-link-is-its-holders));
a `sig` names no one, so it serves only what EVERY reader who could hold it sees: a PAIR (campus AND
formation, with or without an association) as before - every legitimate holder was in that space -
and ANY OTHER SHAPE (a campus alone, a formation alone, an association alone) a valid EMPTY calendar
(200, no event): the link still resolves, the app keeps it, it shows nothing. `feed-signature` signs
pairs only; any other shape is the typed 403 `AGENDA_SELECTION_FORBIDDEN` the old modal already shows.
**The cost while it stands:** a second agenda link that names no holder and cannot be revoked alone
(only a key rotation ends it).
**Measured by:** ONE LOG line (INFO, never a WARN: it is the measurement the removal waits on, not a fault) per distinct link per process per UTC day,
`[AGENDA_LEGACY_LINK] shape=pair|campus|formation|association link=<8 hex>` - the link is named by the
first 8 hex characters of SHA-256 of its `sig`, which names no one and cannot be turned back into the
link. **Count distinct `link=` values, never lines:** N replicas log one link up to N times a day, and
a calendar app that polls a hundred times a day is still one link.
**Removal condition:** fewer than 10 distinct `link=` values of `shape=pair` over 7 consecutive days
(the other shapes already serve nothing, so they do not hold the shim up), AND NOT BEFORE
`minClientVersion` is at least the store version that ships the token link (the floor rule above).
Why 10 and not zero: a saved subscription is polled for as long as the calendar app lives, by people
who never open Canari again, so zero may never come; under 10, ten people re-subscribing once costs
less than keeping a second, unrevocable link kind alive. Then, in one pull request: the `sig` branch of
both feeds (a `sig` is then the 403 it was without a signature), `feed-signature`,
`signAgendaFeedSelection`, `legacySelectionRead`, `DailySightings`, `logDigest`, their
specs, and this entry. The one-event link (`eventId` + its own `sig`) is NOT part of it.

### A tolerated degradation: a build older than the conversation-keyed store, reinstalled over it (2026-11-24)

- **What.** The message store is keyed by `(conversation, id)` since SQLite v23 and IndexedDB v15
  ([history-reconciliation](protocols/history-reconciliation.md#a-stored-message-is-keyed-by-its-conversation-review-of-2936-the-key-itself-2026-11-24)).
  An OLDER build opening such a store cannot write messages to it: on SQLite its upsert names
  `ON CONFLICT(id)`, which the new key no longer matches, so each of its message writes fails, said
  in its own log; in a browser it asks for a version below the stored one and cannot open the store.
- **Who.** A device that goes back to an older build: a desktop package installed over a newer
  one by hand, or a TestFlight or Play testing build left for the store's older release (the
  testing programmes run ahead of the stores, so leaving one can install a lower build). The web
  always serves the current bundle.
- **Why accepted knowingly.** A key cannot be both the pair and the id alone; keeping a unique index on
  the id would keep the very collision the new key removes. Nothing is lost: every row is still on
  disk, and the next current build opens it as it was.
- **Removal.** Nothing to remove: no shim was added for it.

### A tolerated degradation: ranked Minesweeper for a build older than generator 2 (owner, 2026-11-13)

- **What.** `POST /minesweeper/challenges` answers `426 generator_update_required` to a client that does not
  say it can make the latest generator (`issuedGeneratorVersion`, `minesweeper.service.ts`;
  [minesweeper](frontend/modules/minesweeper.md#generator-v2-owner-2026-11-13)). An older build, which sends no
  `maxGeneratorVersion`, cannot start a ranked game: it falls back to an unranked one (its screen
  treats any failure to start as "play casual") and shows nothing about why.
- **Who.** Native apps older than the first release carrying generator 2 (they embed their own engine); the web
  app is always current.
- **Why accepted knowingly.** The owner's decision: the ranking compares times, and a time on an easier board
  is not comparable. Issuing such a build the old generator would have kept it ranked, on boards nobody else
  plays. It still plays the game; it only is not ranked.
- **What stays in the code, and its removal.** The engine still replays generator 1, for the challenges
  issued with it before the deploy and still open (two hours). Two hours after the deploy, with no open row
  at `"generatorVersion" = 1`, drop the `generator === 1` branch of `placeMinesFor` and its fingerprint test
  (`placeMines` stays: generator 2 starts from it). The refusal itself is not removed: it is how a future
  generator 3 closes the ranking to generator 2.

### Removal once no association is left with a historical active account - the Lydia account bridge (owner, 2026-11-13)

**Site:** `apps/social-service/src/associations/lydia-account-bridge.ts` and every caller of its three
definitions (`managedVendorTokenSql`, `HELD_BUSINESSES_SQL`, `vendorTokensHeldBy`), the bridge branches
of `AssociationsService.setLydiaReadiness` (`standbyReadinessStep`, `switchBackOnRefusal`), the
re-issue in `ProductsService.openCheckoutAttempt` and in `FormsService`'s paid submit, the code
`LYDIA_BUSINESS_PENDING_VALIDATION` (social, core, the contract, the frontend), the admin panel in
`LydiaBusinessOnboardingForm.svelte`, the `meta.bridge` wording in `NotificationRow.svelte`, the strip
in `copy-strips.sh`, the historical-account exclusion of the platform's flux
(`measureLydiaFlux`'s `h` join, `lydia-contract-flux.ts`), and the table `lydia_account_bridges`
(migration 167).
**What it humours:** an association that collected through a Lydia account it held before Canari's
enrolment (the BDE and Le Cercle): it keeps collecting there until Lydia validates the Business the
enrolment created, then switches by itself
([payments](frontend/modules/payments.md#a-historical-account-collects-until-the-enrolled-business-is-validated-owner-2026-11-13)).
**The cost while it stands:** a second place a Business lives, every row-token lookup through a union,
and the owner's error-5 re-issue - a path that exists for the bridge alone.
**Removal condition:** no association left with a historical active account: `SELECT count(*) FROM
lydia_account_bridges WHERE state = 'historical'` answers 0 on production, AND every switched bridge's
historical account has nothing left to refund (its rows deleted by an admin, payments page). Then, in
one pull request: a held migration dropping the table, the module and its callers back to the
association's columns, the code, the panel, the wording, the strip and this entry.

### Removal with WP6, once `[PROFILE_CURSUS_BEHIND]` is silent for 7 days - the legacy pair as a cursus view (D32, 2026-11-14)

**Site:** `cursusViewsOf` (`apps/core-service/src/users/miconnect-profile.ts`), served as
`cursusViews` by `internal/users/:id/public-profile`; the legacy half of `cursusEntryFilter`
(`users/cursus-filter.ts`, the directory's promo and formation filters) and of `FORMATIONS_SQL`
(`internal/internal-users.controller.ts`, the criterion editor's formation picker).
**What it humours:** people whose `users.promo` / `users.formation` columns are set while `cursus` is
empty or has no entry carrying that pair - the WP3 backfill not applied to them and no sign-in since
([profiles-and-access](profiles-and-access.md)). Before D32 every price, question condition, audience
and directory filter read those columns; D32 reads every cursus entry. So the pair stays a VIEW (D32
only ever adds): nobody is priced higher, refused, shown fewer questions or dropped from the directory
or the picker than before it. Each time it is added, core-service logs WARN
`[PROFILE_CURSUS_BEHIND] user=<8-char prefix> legacy promo=.. formation=.. is in no cursus entry`.
**The cost while it stands:** a second source for one fact on every profile-priced operation, and two
`OR` branches in two queries.
**Measured on production, 2026-11-14** (read-only count authorised by the owner, the query in #3530's
body): `not_array` 0, `legacy_only` 0, `first_entry_disagrees` 0, `multi_cursus` 0 over 563 accounts.
So that day nobody depended on the legacy pair alone, the first entry agreed with the columns
everywhere, and nobody had two cursus yet: the shim was a guard, not a rescue.
`[PROFILE_CURSUS_BEHIND]` stays the witness of any later drift (a write path that sets the columns
without the cursus).
**Removal condition:** no `[PROFILE_CURSUS_BEHIND]` line for 7 days, then WITH WP6 - dropping the
`promo`/`formation` columns is that later chantier, not D32's pull request: delete the legacy half of `cursusViewsOf`, of
`cursusEntryFilter` and of `FORMATIONS_SQL`, their spec cases and this entry.

### Removal once `minClientVersion` passes the release carrying D32 - the single pricing slice of a fill page (2026-11-14)

**Site:** `pricing` and `productGridPrices` in `FormsService.hasSubmission` (`/forms/:id/check`) and
`FormsService.getPublic` (`apps/social-service/src/forms/forms.service.ts`), beside `cursusSlices`; and
on the client, the branch of `cursusSlicesOf` (`frontend/src/lib/forms/fillPricing.ts`) that reads a
server serving no `cursusSlices`.
**What it humours:** a fill page older than D32 reads the single slice: it is served the FIRST cursus's
(what it showed when one cursus was all anybody had), and the server still charges the cheapest, so it
can only overstate or close what a newer page opens - never undercharge. The other way round, a page
carrying D32 that reaches a server older than it (a rollback window) reads that server's single slice
as its one slice, logged `[FORMS] the server serves no cursusSlices`.
**The cost while it stands:** the first slice sent twice per answer, and one client branch.
**Removal condition:** `minClientVersion` on both estates passes the first stable carrying D32, and no
estate older than it is served. Then delete the two fields from both answers and their types, the
`cursusSlicesOf` branch, its test and this entry.

### Removal once `minClientVersion` passes the release carrying the account fields - a form editor that sends `guestFields` alone (2026-11-16)

**Site:** `legacyGuestFieldsMerge` (`apps/social-service/src/forms/guest-identity.ts`), called by
`FormsService.update` when an edit carries `guestFields` and no `respondentFields`, logged
`[LEGACY] edit of ... sends guestFields without respondentFields`.
**What it humours:** an editor older than [the respondent's account fields](frontend/modules/forms.md#the-respondents-account-fields-owner-2026-11-16)
knows the guest's name and e-mail only, and sends them as the whole `guestFields` list on every save
(`[]` on a form that is not public). Taken as sent, it would erase the declared asks (promo and
formation, status, campus) the new editor ticked. Its names and e-mail are taken, the stored declared
asks kept; `respondentFields` is absent from its body, so it keeps the stored value as any absent field.
**The cost while it stands:** one branch on the edit path.
**Removal condition:** `minClientVersion` on both estates passes the first stable carrying the account
fields, and the `[LEGACY]` line is absent from production for a week. Then delete the helper, its
branch, its test and this entry.

### Removal once `minClientVersion` passes the release carrying the account fields - an export asked without identity words (2026-11-16)

**Site:** `LEGACY_IDENTITY_EXPORT_LABELS` (`apps/social-service/src/forms/export-labels.ts`), used by
`FormsService.exportSubmissions` when the form writes a promo, status or campus column and the
request's labels carry no `identity`, logged `[LEGACY] export of ... without identity words`.
**What it humours:** a store build older than the account fields sends the export words it knows,
and none for those columns. Refusing it would leave an organiser on an old app with no export at all
(lead, 2026-11-16: an old client's ordinary request is never refused); the columns are written in
French, the words that build's own French catalogue holds (`form_respondent_*`).
**The cost while it stands:** one constant and one branch; an English-speaking organiser on an old
build reads those four headers in French.
**Removal condition:** `minClientVersion` on both estates passes the first stable carrying the account
fields, and the `[LEGACY]` line is absent from production for a week. Then make `identity` required
in `parseExportLabels`, delete the constant, its branch, its test and this entry.

### Removal once `minClientVersion` passes the release carrying the choice comment - an export asked without the comment word (2026-11-22)

**Site:** `FormsService.exportSubmissions` (`apps/social-service/src/forms/forms.service.ts`), where
`labels.comment` is absent while a question takes a comment or an answer holds one, logged
`[LEGACY] export of ... without the comment word`.
**What it humours:** a store build older than the choice comment sends no word for the `Question -
Commentaire` header. Refusing it would lock that organiser out of the export (lead, 2026-11-22).
**The cost while it stands:** one branch; the export of such a form lacks the comment columns.
**Removal condition:** `minClientVersion` on both estates passes the first stable carrying the choice
comment, and the `[LEGACY]` line is absent for a week. Then make `comment` required where the column
is written, delete the branch, its test and this entry.

### Removal once `minClientVersion` passes the release carrying G-EXPORT - an export asked without the payment method and reference words (2026-12-17)

**Site:** `FormsService.exportSubmissions`, where `labels.method` or `labels.reference` is absent on a paid
form, logged `[LEGACY] export of ... without the accounting words`.
**What it humours:** a store build older than the accounting columns sends neither word. Refusing it would lock that
organiser out of the export; the file is written without the two columns instead.
**The cost while it stands:** one branch; such an export lacks the method and reference columns.
**Removal condition:** `minClientVersion` on both estates passes the first stable carrying them, and the
`[LEGACY]` line is absent for a week. Then make `method`, `reference` and `methods` required, delete the branch,
its test and this entry.

### Removal once `minClientVersion` passes `1.7.0` - an answer from a build that cannot draw the declared questions (2026-11-16)

**Site:** `predatesDeclaredFields` and the `olderClient` branch of `declaredIdentityFor`
(`apps/social-service/src/forms/respondent-identity.ts`), fed by `X-Canari-Client-Version` on both
submit routes (`forms.controller.ts`, `public-forms.controller.ts`), logged `[LEGACY] answer to
form=... from a build older than 1.7.0`.
**What it humours:** a store build older than `RESPONDENT_FIELDS_MIN_CLIENT_VERSION` (`1.7.0`) cannot
draw "Promo et formation", "Statut" or "Campus" on an ANONYMOUS form (or a guest page it embeds), and
names no build on a submit. Its answer carrying NONE of them is taken, stored
`{ source: 'declared', notDeclared: [...] }`, and the organiser reads "Non déclaré" in those columns of
the responses list and the export - never a blank that looks like an answer, never a refusal. A
build that names `1.7.0` or later is judged in full (`FORM_GUEST_IDENTITY_MISSING`), and so is any
declared field an older build does send. The version is a FACT the client states, not inferred from
what is missing: a current build that forgot a field is refused, not marked.
**The cost while it stands:** one branch on the submit path; such answers stay marked for good (the
data's meaning, not a shim - the cell keeps reading "not declared" after the removal).
**Removal condition:** `minClientVersion` on both estates passes `1.7.0` and the `[LEGACY]` line is
absent from production for a week. Then delete the `olderClient` branch, `predatesDeclaredFields`, the
header plumbing of the two submit routes, their tests and this entry; keep `notDeclared` on the read
side.
The answers given before migration 174 carry no snapshot and read the account's name live, as every
answer always did: that is the data's meaning, not a client shim, and has no removal date.

### Removal once `minClientVersion` passes `1.7.3` - an anonymous form that reads the cursus from the account, seen by a build that cannot announce it (2026-11-21)

**Site:** `predatesAnonymousCursusJoin` and the first branch of `respondentIdentityFor`
(`apps/social-service/src/forms/forms.service.ts`, `respondent-identity.ts`), logged `[LEGACY] an anonymous
form joining the cursus, answered by a build older than 1.7.3 (or announcing nothing): asked it instead` (no
form id: the logs of an anonymous submit name neither the form nor the user).
**What it humours:** a form can read an anonymous member's promo and formation from the account
(owner, 2026-11-21). A build older than `ANONYMOUS_CURSUS_JOIN_MIN_CLIENT_VERSION` (`1.7.3`) - or naming
none - cannot SAY so before sending (principle 1: nothing leaves the account unannounced), so the join
is not made for it: it is asked the cursus like a guest, its answer stored `declared` (or "not
declared" before `1.7.0`). Three more facts about such builds: an editor older than `1.7.3` opens the form with the cursus ticked
(the server serves `respondentFields: ['cursus']`, the editor unions both lists) and a save from it
sends `respondentFields: []`, so the join turns into "asked" - the SAFE direction, written to the
form, never a silent loss of what leaves the account. **A pre-`1.7.0` editor is different, and the join
STANDS:** it sends `guestFields` alone (the [LEGACY] merge above), so the stored `respondentFields` is
kept - it can neither show nor remove the join. That is harmless to principle 1 (only a build announcing
the join is joined) but the organiser on that build cannot turn it off; the floor raise below ends it. **It can also be REFUSED by the new rule:** if that organiser unticks
"Promo et formation" while the stored join stays (its save sends `guestFields` without the cursus and no
`respondentFields`), the save is refused `FORM_ANONYMOUS_CURSUS_NOT_ASKED` - a code that build cannot word,
so it shows its generic failure. The cause is the join it cannot see; the answer is the floor raise (or
the organiser editing from a current build).
The fill page of an old build asks the member the cursus (the cursus stays in `guestFields` for guests),
which the server accepts for it.
**A second shim, the same removal (review, 2026-11-21): a submit announcing nothing.** The page
sends `announcedFields` (the join it displayed) and the server refuses `FORM_RESPONDENT_FIELDS_CHANGED`
when the form changed since. A build older than `1.7.3` sends none: on an ANONYMOUS form it is never
joined (above); on a NAMED form it is joined as before, logged `[LEGACY] a submit to a form joining
account fields announces none`, because refusing an old client's ordinary named submit would break
forms for no reason - the notice it drew was the form's at load, which is the very gap the new build
closes.
**The cost while it stands:** two branches; an organiser editing from a `1.7.0`..`1.7.2` build silently
turns the join off, and one on a pre-`1.7.0` build cannot.
**Removal condition:** `minClientVersion` on both estates passes `1.7.3` and the `[LEGACY]` line is
absent from production for a week. Then make `announcedFields` required on the member submit, delete the `[LEGACY]` branch of
`assertJoinAnnounced`, the branch above, `predatesAnonymousCursusJoin`, the constant, their tests and this
entry.

### The keyset pull cursor is the only form: the pull's `after` date form, REMOVED (2026-12-21)

`MessagingService.pullMessages` no longer serves the date form (`legacyAfter`, the `date_trunc('milliseconds', ...)` comparison and the `sameInstant` tie rule are gone, and so is the `after` parameter of the service methods): a request with no `cursor` is a 400 typed `pull_cursor_required` (`cursor=start` asks a first page), and an `after` query parameter is ignored. The client's date fallback in `MlsDeliveryApi.pullPendingMessagesJson` (`afterCreatedAt`, the one-millisecond relist, `olderServerReported`) is gone too: a page with rows and no paging header ends the pull as `PendingPullIncompleteError`, never a fallback. Removal condition met: `minClientVersion` is 1.12.0 on both estates (2026-12-21), and the keyset client shipped in 1.11.2 (`e96ed2dbb4`, #4998; every client at or above the floor sends `cursor` on every page). No other caller of the route exists in the repo (the harness's GAP-3 rewrite added an `after` that the keyset server already ignored, which left the row inert since 1.11.2; it now rewrites `cursor=start` to the keyset token of the 2050th row and counts as fired only when the answer began past the oldest queued row, `gaprows.mjs` `pullMoved`). Tests: `messaging.pending-page.spec.ts` and `messaging.pull-keyset.integration.spec.ts` (a pull with no cursor is refused), `mlsDeliveryApi.pending.test.ts` (no fallback). A server rolled back below 1.11.2 would meet a client that cannot page it: no rollback goes there. Page: [chat-pull-keyset-cursor](frontend/modules/chat-pull-keyset-cursor.md).

### The dashboard dot counting a whole queue when the server sends no `unseen`, REMOVED (2026-12-20)

`adminQueueCounts.news` (`frontend/src/lib/admin/adminQueueCounts.svelte.ts`) fell back to the WHOLE agenda and reported-post queue when the server answered a count with no `unseen` (a server older than migration 192), and accused it once per account. The removal date (2026-12-15) passed, so the `?? counts[key]` fallback, the `accusedOlderServer` branch of `applyAnswer` and its test are gone: a seen queue with no `unseen` now lights nothing (`adminQueueCounts.svelte.test.ts`, "a seen queue with no unseen lights nothing"). Nothing at rest depended on it.

### A community invite link with no name in its fragment (2026-12-22)

**Shim:** the card of `/c/join/<token>` (`routes/c/join/[token]/+page.svelte`) and the in-chat card (`fetchCommunityInvitePreview`) name the community from the server's `GET invites/:token` while it answers a name (the ordinary path, silent), and from the link's fragment only when the server names none. The named form is `g=<grant>&name=<name>` (`communityInviteName.ts`); the bare grant is what every build up to `1.12.1` writes AND reads, and none of them can read an appended name (it would join with no past), so **the writer ships OFF** (`COMMUNITY_INVITE_NAME_WRITER_ENABLED`). **Removed when:** the floor is past the build that reads the named form, the writer is flipped, and one stable later the server's preview and the SSR head of `/c/join` (`communityInviteSeo`) stop naming the community (E3, [sealed-names](protocols/sealed-names-slice-e2.md)); a bare link then shows "a community" until re-shared, the cost group links paid. **Kept until then:** the plaintext is still the server's.

### REMOVED with sealed names slice C - a group invite link with no name in its fragment (2026-11-21, removed 2026-12-06)

The card of a `/g/join/<token>` link read the server's `groupName` when the link carried no name in
its `#fragment` (a link minted before `1.7.3`). Slice C of [sealed-names](protocols/sealed-names.md)
removed both halves in one pull request: the preview answers no name, and `inviteCardName` reads
the fragment alone. **Accepted:** a link minted before `1.7.3`, or for a group no frame has named,
shows "a group" until it is re-shared. The client's `[LEGACY]` line it would have been measured by
was a WebView debug line no estate collects, so the cost was not counted before it was paid; the
floor (`1.8.6`, 2026-12-06) is three releases past the build that started writing the fragment.

### REMOVED with sealed names slice C - the server accepting and serving a group's name (2026-12-01, removed 2026-12-06)

Slice C ([sealed-names](protocols/sealed-names.md#slice-c---built-2026-12-06-the-server-knows-no-groups-name))
was gated on the floor `1.8.6` on both estates (read 2026-12-06) and the native device-held name copy
(slice B, shipped in `1.8.6`): `POST mls/groups` refuses a group `name` (400 `GROUP_NAME_REFUSED`),
`PATCH mls/groups/:groupId` is gone, and the list, the group row, the invite preview, the message
push (`groupName: ''`) and the join-request push name no group. **Every build the floor admits** sends
no name and no rename, and titles a killed app's group push from its own copy. A group's `name` is
served as the EMPTY STRING, never `null`: a build from `1.8.6` to `1.9.0-alpha.6` labels a joined
group `str(name) ?? senderNorm`, and a `null` named it after its sender; `''` makes it draw the group
by its members. What the earlier entry accepted for builds below `1.8.6` is now moot: the
floor refuses them. The column still holds what older builds wrote, until slice D's held migration.

- **What stays at rest, unchanged.** A row an older build saved may hold `nameSync.serverCopy`; this
  build drops the half on read (`[LEGACY] stored nameSync owes a server copy of a group name`,
  `noteLegacyServerCopyDropped` in `groupName.ts`). Inert; the branch goes when the line has been
  silent on production for a week.
- **Accepted (decision taken here, reversible):** the step-2 one-time RESTATEMENT of a group named
  before names were dated read the server's list to tell a chosen name from a placeholder. With the
  list silent it is over. One member device per group sufficed, and any device on `1.7.2` or later
  ran it at its first sweep; a device dormant on an older build updates straight to this one and
  restates nothing (never measured: frames are opaque to the server). A group no member device
  restated keeps its undated name on each device, puts no name in its invite links, and hands none
  to a newcomer until its next rename. A row a build up to `1.8.5` labelled by a push's SENDER keeps
  that label on a device updating straight from such a build, until the group's next rename.
- **Accepted until the floor passes the stable carrying slice C:** on a build from `1.8.6` to
  `1.9.0-alpha.6`, a re-Welcome (a re-add, a welcome-request repair) into a group whose row holds a
  dated name writes the served `''` over it - the group is drawn by its members until its next
  rename. This build's Welcome keeps the row's name; raising the floor to it ends the cost.
- **Measured by.** `[CREATE_GROUP] ... REFUSED a group name stated` in chat-delivery's log: zero is
  expected (a build the floor admits never sends one); any line is a forged call or a bug of ours.

### Removal once `minClientVersion` passes the stable carrying `packedMoves` - the Minesweeper submit's `moves` array (2026-12-09, dated 2027-02-01)

- **What.** `SubmitMinesweeperDto.moves` (`apps/social-service/src/minesweeper/dto/submit-minesweeper.dto.ts`)
  and the `[LEGACY]` branch of `MinesweeperController.submit`. A build before 1.9.3 sends the moves as an
  array of four-leaf objects; the shared host's WAF refuses any body above 1000 leaves, so such a build
  already loses its long games, but a short one still arrives and must still be read. Newer builds send
  `packedMoves`. Wire format and the ceiling: [request-body-ceiling](infrastructure/request-body-ceiling.md).
- **Removal condition.** `minClientVersion` on both estates passes the stable carrying `packedMoves`, and
  no sooner than 2027-02-01. Then delete the `moves` input path, the `[LEGACY]` branch, and the
  `exemptProperties` entry of the four `request-body-leaves.baseline.json` files.
- **Measured by.** The `[LEGACY] submit carries the moves array` line, logged at `log` (info) level so
  production keeps it, falls silent in the social-service log.

### Removal once `minClientVersion` passes the stable carrying sealed names slice C - a group push title from a `groupName` the push carries (2026-12-06, dated 2027-01-15)

- **What.** The three native group titles (`groupTitle` in `CanariFirebaseMessagingService.kt` and
  `canari_NSE/NotificationService.swift`, `CanariGroupTitle` in `canari_push.mm`) take, after the name
  the device holds, a `groupName` the push still carries, logged `[LEGACY]` once per process per
  group; the join-request composers (`heldGroupName`, `CanariHeldGroupName`) take a `contentArg`
  likewise. A server with slice C sends none (`groupName: ''`, no `contentArg`), so the branches serve
  only a build talking to an estate that does not run slice C yet: production until the stable
  carrying it deploys.
- **Removal condition.** Both estates serve slice C, `minClientVersion` on both estates passes the
  stable carrying it, and no sooner than 2027-01-15. Then drop the `serverName` argument and branch
  of the three titles, and the `contentArg` fallback of the join-request body. The push keeps
  `groupName: ''` while a build the floor admits still reads the key; it goes with that floor.
- **Measured by.** The native `[GROUP_LABEL] ... [LEGACY] titled by the name the push carried` lines
  (Android logcat, the iPhone's syslog) fall silent once production serves slice C.

### Removal once `minClientVersion` passes the release carrying "Mes notes" - a self group kept from a build that does not know it (2026-11-22)

- **The shim.** A build before "Mes notes" reads a self group (`dm_groups.kind = 'self'`, migration
  056 of chat-delivery) as an ordinary group: Welcomed into it, it builds a `group` row named after
  the account and offers rename, invite and DELETE - and its delete would end the notes on every
  device of the account (charter principle 2). So every device states its build's capability on each
  `register-device` (`key_package."selfConversationVersion"`, `SELF_CONVERSATION_VERSION = 1`), and a
  device below it is given no pending seat (`writePendingSeats`), no Admit or external join in a
  commit (refused whole, `SELF_CONVERSATION_DEVICE_UNAWARE`), no stored Welcome (`lockWelcomeSeat`)
  and no relayed welcome request; a `DELETE mls/groups/:id` of a self group without `?kind=self` is
  refused (`SELF_CONVERSATION_KIND_UNSTATED`). The creating client adds only its own devices that
  stated it (`devicesKnowingSelf`). One predicate decides every door
  (`apps/chat-delivery-service/src/utils/self-conversation.ts`).
- **What the older build still sees, and what it costs.** Its group listing names the self group;
  with no `kind` it reads a 1:1 whose peer it cannot resolve, and its listing pass builds nothing from
  it (`peer-unresolved`). It never holds it, so it can neither open nor delete it. **But it is not
  silent:** on EVERY connection it finds a listed group it holds no state for and sends a
  `requestReAdd` (welcome request) for it, which the server refuses to relay; the group is marked
  not-ready, and its watchdog repeats the group meta, membership and roster reads for it. That is the
  price of the gate - a few reads per connection per older device, no write and no loss - and it ends
  when the device updates: its next registration states the capability, and the next registration
  writes its seat.
- **The other direction: a NEW client on an OLD server** (a store build ahead of production in the
  stores-before-deploy window, or a server rolled back below 056). That server drops `kind: 'self'`
  and writes an ordinary group that would seat every device - no "Mes notes" on any other device,
  and devices would diverge on which group is theirs. So `createRemoteGroup` believes the notes only
  from the answer's own `kind: 'self'`; any other answer is a typed `SelfConversationUnsupportedError`
  carrying the ordinary group's id, and `createOwnedGroup` deletes that group as an ordinary one (no
  `?kind=self`, which such a server does not read) and refuses the creation
  (`self-conversation-unsupported`, "Mes notes n'est pas encore disponible sur le serveur"). Nothing
  to remove: the check is the creation's ordinary reading of its answer.
- **Removal condition.** Once `minClientVersion` passes the stable carrying "Mes notes" (`1.8.0`), no
  admitted build lacks the capability: the gates and the `?kind=self` check go, and the column with
  them. The capability itself stays the way the next kind is introduced.

### Removal once no row holds a notepad - the personal notepad routes, answering `410 NOTEPAD_MOVED` (2026-11-26)

- **The shim.** `GET /users/me/notes`, `GET /users/me/notes-key` and `PUT /users/me/notes` stay, for
  two readers: the `1.8.2` client moving a notepad into "Mes notes" (`notepadMigration.ts`), and a build
  older than `1.8.2`, whose profile page still shows the notepad. To an account holding NO notepad -
  moved, or never written - all three answer `410 NOTEPAD_MOVED` (`apps/core-service/src/users/notepad.ts`):
  no notepad is read, no key minted, none created. A save is accepted only over a notepad still held,
  in the statement that checks it, so an older build may finish editing one that has not moved yet.
- **What the older build sees once the notepad moved.** Its notepad page shows its load error, and a
  save shows its save error; the notes are in "Mes notes" on the account's `1.8.2` devices. Nothing is
  lost: the move deletes only the notepad whose digest it read (`409 NOTEPAD_CHANGED` otherwise), so an
  edit an older build made in between is moved by the next run, as a second message.
- **The fact is asked first (2026-12-10).** `readNotepadForMove` calls `GET /users/me/notepad-held` (always `200`, `{ held }`) before `me/notes`, so a new device holding no notepad never asks for the `410` the browser would print as a console error. The `410` stays for the race where another device moves the notepad between the two calls. The held-check goes with the routes below.
- **Removal condition.** No row holding a notepad (the count in
  [the entry](backlog.d/held-migrations-and-dead-schema.md#p3---drop-the-three-notepad-columns-of-users-once-every-notepad-has-moved)) AND `minClientVersion`
  past `1.8.2`: the three routes, `POST /users/me/notes/moved`, `users/notepad.ts`, the client's
  `notepadMigration.ts`, `GET /users/me/notepad-held` and the three columns go together (a held migration).

### Removal once both estates log `drained=0` - live segments an older release left in Garage (2026-11-09)

**Site:** `LiveSegmentsService.drainObjectStore`, run by `onApplicationBootstrap`
(`apps/media-service/src/media/live-segments.service.ts`).
**What it humours:** a media-service before live replays WP-R3 wrote live segments and posters into
the backed-up object store (Garage) under `live/`; since WP-R3 they live outside it (a volume, then since
slice 4 of the media-service gap the `garage-live` node) ([live-replays](live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)), and
`StorageService` refuses a `live/` key. The segments of a live on air at that deploy stayed in Garage,
where no purge and no reaper looks any more. Each boot deletes every live segment key of the object
store (`live/<uuid>/<uuid>`, an allowlist: any other `live/` object is logged at WARN and kept) and
logs `[LIVE_STORE] object store drained of old live segments: drained=N leftAlone=M` (an ERROR line if
the store failed; the next boot retries). A rollback to an older image writes there again, and the
next forward deploy drains it.
**The cost while it stands:** one empty prefix listing of Garage per boot.
**Removal condition:** the release carrying WP-R3 deployed on both estates and, after it, one boot of
each logging `drained=0`. Then delete the method, its hook, its two spec cases and this entry.
**Read:** production logged `drained=0 leftAlone=0` at the `1.7.1` boot, 2026-11-20 ([reading](device-verification.md)); dev's boot is the other half.

### Removal at the portail's deploy + one silent week - the public carte read that names no space (2026-11-08)

**Site:** `PosterService.getSoleLegacyPublished` and the no-`space` branch of
`PublicController.getPublishedCarte` (`apps/social-service/src/associations/poster.service.ts`,
`apps/social-service/src/public/public.controller.ts`).
**What it humours:** a portail-etu deployed before it sent `?space=` ([carte](carte-vie-asso.md#rules)).
While EXACTLY one map is live anywhere it is served, logged `[LEGACY] GET public/carte with no space`;
otherwise the call is a typed 400 (`CARTE_PUBLIC_SPACE_REQUIRED`), never a guess.
**The cost while it stands:** a second space publishing a map makes that old showcase lose its map
(the 400) - the right failure, and the reason the window is short.
**Removal condition:** the portail-etu deploy that sends `PUBLIC_CANARI_CARTE_SPACE` is in production,
then a week with no `[LEGACY] GET public/carte` line. Then make `space` required, delete the method,
its branch, their spec cases and this entry.

### Removal when the floor passes the release carrying `scheduled-to-edit` - `GET /api/posts/my-scheduled` (2026-11-13)

- **What.** The editors' strip at the top of `/posts` reads `GET /api/posts/scheduled-to-edit`
  (whole cards, for whoever may edit). Builds before it read `GET /api/posts/my-scheduled`, which
  used to answer the author's own `{ id, markdown, scheduledAt, createdAt }` rows. It now answers
  the SAME list as the new route (`getMyScheduledPostsLegacy`, one `[LEGACY]` line per call): a
  superset of those fields, so an old strip still draws, now with the association posts its reader
  may edit as well.
- **Removal.** Delete the route and its controller method once `minClientVersion` passes the first
  release carrying the new route and the `[LEGACY] GET /api/posts/my-scheduled served` line has
  been silent on production for a week.

### REMOVED 2026-12-23 - `GET /api/associations/categories`, for a build older than the per-map carte zones

The floor (`1.12.0`) is past the release carrying migration 147, so the controller, its anonymous-surface and
auth-request-coverage lines are gone. The drop of the table stays a held migration
([backlog](backlog.d/held-migrations-and-dead-schema.md#p3---drop-association_categories-and-associationscategoryid-left-in-the-schema-by-migration-147)).

### No date yet - the full roster pass for a server without key-group versions (2026-11-22)

**Site:** `ChannelService.readKeyGroupVersions` (`frontend/src/lib/services/ChannelService.ts`).
**What it humours:** a client carrying the key-group versions asks `GET /api/channels/workspaces/key-group-versions`
once per community listing; a server older than the route answers 404, the client logs
`[KEY_GROUP_VERSIONS] warn: ... each runs its full roster pass` - it warns once per load (a cold start,
every resume), not once - and every community
runs the pass it always ran. A server older than the `salons` field of each item (2026-11-23) names
no salon: every private salon runs its full pass, silently, since the community versions answered. An
older CLIENT never asks the route, or ignores `salons`, and needs nothing: the per-community and
per-salon routes it reads are unchanged
([offline-and-weak-network](frontend/offline-and-weak-network.md#a-return-re-reads-the-key-group-only-of-a-community-that-changed-2026-11-22)).
**The cost while it stands:** none - the 404 branch IS the behaviour before the route, and the server ships
before the stores take the client.
**Removal condition:** none to remove. The 404 branch is the same code as a failed request (a
dropped link), which the client must handle anyway; this entry exists so a `[KEY_GROUP_VERSIONS] warn`
line on a 404 reads as an estate behind its client, never as a defect of the route.

### Revisit 2026-12-31 - a `DEVICE_REVOKED` refusal that does not say who revoked the device

**Site:** `classifyRevokedDeviceRefusal` in `frontend/src/lib/mls-client/mlsDeliveryApi.ts`.
**What it humours:** a delivery service older than migration 040, whose `DEVICE_REVOKED` carries no
`reason`. It cannot tell an id its own install retired from a device its owner revoked, so a client
reads it as the owner's - a sign-out and a wipe, said at `error` - and only `reason: 'retired'`
licenses a re-enrolment. That reading is the safe one and stays; what goes is only the ACCUSATION
wording about an older server, once no server without the reason can answer.
**The other direction needs nothing:** a client older than `DEVICE_REVOKED_BY_OWNER` reads it as an
unknown 403 and does not re-enrol (the code is new precisely so it cannot), and still re-enrols on
`DEVICE_REVOKED`, which a current server sends only for a retired id. A `revoked_device` row written
before the column holds NULL and is read as the owner's for good - data at rest, not a shim, so it
has no date.
**The window this opens, and it is a real one:** the stores can ship this client BEFORE production
runs migration 040. In that window an install whose own rotation retired its id gets a reasonless
`DEVICE_REVOKED` and is signed out and wiped instead of taking a fresh id - the fail-safe direction,
paid by the few installs that rotate in it. The same client's `?reason=retired` is ignored by such a
server, which records a plain ban (read as the owner's once 040 lands - see below).
**Old clients record retirements as owner bans, for good:** a client older than `?reason=retired`
deletes its abandoned id without a reason, which a current server records as the owner's. The id is
abandoned, so nothing re-enrols it; the cost is only that the delete also ends the sessions bound to
that id (never the caller's own, which is the one the install is using). Permanent data at rest, no
date.
**Condition:** every estate serves migration 040 (one deploy of each). The date is when to check.

### A tolerated breakage: a client older than `1.5.0` retiring its abandoned id (2026-11-17)

**Site:** the own-device refusal of `DevicesController.deleteDevice` (chat-delivery,
[auth](frontend/modules/auth.md#a-removed-row-whose-device-the-server-no-longer-lists)).
**What breaks:** a client older than `1.5.0` (the `?reason=retired` parameter, #2450) retires the id
its own rotation abandoned with a plain delete, read as an owner's; while its session is still bound to
that id (until its next unlock rebinds it) the server now answers `409 OWN_DEVICE`, and the id is
retired at a later round instead. Nothing is lost: the abandoned id holds no state the install uses.
**Measured 2026-11-17 on production:** the KeyPackages published in the last 7 days name only
`1.6.0` and later (the web is always current), so the population is ZERO.
**Condition:** none - no shim was added.

### No date yet - a frontend image older than the target lists, drained by DNS (2026-11-01)

**Site:** `rotation_is_legacy` and the `legacy` branch of `rotation_apply` in
`infrastructure/lib/rolling.sh`.
**What it humours:** a frontend nginx from before the target lists, which reads no
`targets/frontend.conf` and names every service by `<service>:<port>` - by `set` before any list, by
1.6.2's `upstream` list at rest since (2026-11-02). The first deploy carrying the target lists finds
one running, and so does every deploy after a rollback to a release older than them. Kept for the same
reason: `infrastructure/edge/rotation/` and its `.gitignore`, where 1.6.2's frontend reads its list
and 1.6.2's library writes it on a rollback; this library never touches it. Its retiring replica is kept
up `ROLLING_RESOLVER_TTL_SECONDS + 1` while that nginx re-resolves - the drain every deploy made
before the lists - with a `::warning` naming it, rather than refused
([cicd](cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)).
**Only a transition takes it:** the branch compares the proxy's running image with the one the plan
says this release deploys (`rotation_runs_this_release`, the plan's fifth field). The previous
release's image is the transition, warned and drained; THIS release's own image reading no list is a
release built wrong, refused at `::error`; an image that cannot be compared is drained and logged at
`::error`. `deploy-replace.test.sh` asserts the first two.
**Condition, and its trigger:** no release a rollback may still target predates the target lists -
the GHCR prune keeps 30 pushes, so once the 30 newest releases of each estate carry them. Measured,
not remembered: `git tag --contains <the squash commit that brought the target lists> | grep -cE '^v[0-9]+\.[0-9]+\.[0-9]+(-alpha\.[0-9]+)?$'`
reaching 30. Then delete the branch and `edge/rotation/`, so a proxy that reads no target list is
refused like any other. The
resting DNS form of the lists is NOT part of this entry: it is the design, and stays.

### No date yet - a notification TYPE the client does not know, from any new server type

**Site:** `NotificationRow.svelte` and `notificationHref` in `frontend/src/lib/posts/notificationTarget.ts`.
**The defect in released clients (v1.0.3 up to main before the release carrying PR #1911):** an unknown
`type` fell into the row's final `{:else}`, the COMMENT branch ("<actor> a commente : <title>", comment
glyph), and `notificationHref` answered `/posts/<id>`, a dead link when the id is not a post. Native
pushes are not affected: Android and iOS (NSE and `canari_push.mm`) keep the server's own wording for
an unknown `contentKey` and log it. An unknown deep-link HOST of our scheme used to open the app and go nowhere; it
now lands on `/notifications`. **But a push for a new type does not get there by itself:** the server
(`socialDeepLink`, `apps/social-service/src/push/push-target.ts`) and Android
(`CanariFirebaseMessagingService.kt`) map ANY `postId` to `fr.emse.canari://post/<id>`, so a new type whose
id is not a post keeps a DEAD tap on every client.
**Consequence for the ones already shipped:** `profile_correction_*`, `coorganise_proposed` and
`repost_proposed` (and the agenda's types before their own rows) show the comment sentence on a client
older than the release carrying their rows.
**THE MINIMUM CLIENT VERSION MUST COVER THIS FIX BEFORE ANY NEW NOTIFICATION TYPE SHIPS** - the release
carrying PR #1911 (`v1.2.9`), the floor moving by [the floor rule](#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24). A new type shipped
earlier reaches the floor clients as a wrong sentence and a dead link, which no server change can undo.
**Checklist - a NEW notification type** (no other checklist existed; this is it):

1. The floor above covers PR #1911 first.
2. The server sends an EXPLICIT `deepLink` (or a dedicated host) for it in `socialDeepLink`; never rely on the `postId` -> `post/<id>` default when the id is not a post.
3. Add the type to `KNOWN_NOTIFICATION_TYPES` and the `notificationHref` switch (`notificationTarget.ts`), and give `NotificationRow` its glyph, colour and Paraglide sentence; the tests walk every known type through both.
4. Native tables (`composeServerNotification`, NSE, `canari_push.mm`) get its `contentKey`.
5. **Declare its client floor** in `apps/social-service/src/push/notification-client-floor.ts` - the
   type in `NOTIFICATION_TYPE_MIN_CLIENT` and every push key in `PUSH_KEY_MIN_CLIENT` - as the
   version of the release that first DRAWS it (the [section below](#the-client-floor-of-every-notification-type-owner-2026-11-10)).
   `createNotification(s)` take a `NotificationType`, so an undeclared type does not compile, and
   `notification-client-floor.spec.ts` fails when the floor table and `KNOWN_NOTIFICATION_TYPES` (or
   the `PushContentKey` union) disagree.
   **Removal condition:** none; this is a floor requirement, not a shim.

**`alumni_merge_done` (2026-12-11)**: the notice an alumnus gets when an admin's "Rattacher" completes, a bell row only (no push key), floor `1.10.1` (`ALUMNI_MERGE_DONE_MIN_CLIENT_VERSION`) ([decision](decisions/2026-12-11/the-merged-alumnus-is-told-by-an-in-app-notice-only.md)).

**`form_stale_open` (owner, 2026-11-21)**: the question put to a form left open, a bell row only (no push key,
no native table), floor `1.8.0` (`FORM_STALE_OPEN_MIN_CLIENT_VERSION`): a build below it is never served the
row, so it draws nothing unknown ([forms](frontend/modules/forms.md#the-question-put-to-a-form-left-open-owner-2026-11-21-migration-180)).

**`community_nickname_report` (owner, 2026-12-01)**: a reported nickname told to its community's moderators,
a bell row AND a push key (`social_community_nickname_report`, with its Android and iOS tables), floor `1.8.5`
(`COMMUNITY_NICKNAME_REPORT_MIN_CLIENT_VERSION`) for both: a moderator on an older build is told nothing until
they update, and still finds the report in "Modifier les pseudos" ([admin](frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).

**`form_waitlist_promoted` and `form_waitlist_promoted_payment_due` (owner, 2026-11-23)**: a waiting answer
became a registration (the second: its place is held for an online payment), each a bell row AND a push
key (with its Android and iOS tables), floor `1.8.0` (`FORM_WAITLIST_MIN_CLIENT_VERSION`) for all four: a build
below it is never served the rows nor the pushes ([forms](frontend/modules/forms.md#a-waiting-list-on-a-limited-form-owner-decision-of-2026-11-23-180)).

**`form_paid_over_capacity_refund`, `delegation_requested` and `form_cash_pending` (owner, 2026-12-01)**: the
payment-queue notices, bell rows only (no new push key: the refund notice reuses `form_paid_over_capacity`'s),
floor `1.8.5` (`PAYMENT_QUEUE_NOTICE_MIN_CLIENT_VERSION`) for all three. A refunder on an older build is
still served the managers' row when they manage the form (written to every manager; a `1.8.5` build
hides it behind the refund row of the same payment), so no push opens an empty bell
([decisions](decisions/owner-decisions-of-2026-12-01.md)).

### The client floor of every notification type (owner, 2026-11-10)

**The rule: the server never sends a notification type to a client too old to render it.** The 1.6.9
deploy sent `campus_trend` rows to 1.6.8 builds, which drew "Une notification que cette version de
l'application ne peut pas afficher" ([engagement](engagement.md#the-deploy-of-2026-11-10-and-what-it-changed)).
The unknown-type row above is a SIGNAL that this rule failed, never the path.

- **One table, the server's**: `notification-client-floor.ts` (social-service) gives every bell type
  (`NOTIFICATION_TYPE_MIN_CLIENT`) and every push key (`PUSH_KEY_MIN_CLIENT`) the first release that
  draws it; `null` means every build the update gate admits draws it. The floors were read from the
  release tags (`KNOWN_NOTIFICATION_TYPES` and the native tables at each tag).
- **The client names itself**: `X-Canari-Client-Version` (`CLIENT_VERSION_HEADER`, one spelling in
  `frontend/src/lib/utils/appVersion.ts`, the lives routes' header), sent on the bell read.
- **The bell read filters on it** (`getNotifications` / `bellPageQuery`: `type IN` the types the build
  draws). **A read with no header is a build up to 1.6.9** (`HEADERLESS_CLIENT_VERSION`): every one of
  those sent none, so it is served what 1.6.9 draws - the types it was already served - and every type
  added from now on takes a floor ABOVE 1.6.9, so no headerless build ever receives it. A header that
  does not parse is served only the `null`-floor types (fail closed).
- **Pushes carry their key's floor**: `PushService.notifyContent` writes `minAppVersion` from
  `PUSH_KEY_MIN_CLIENT` AFTER the caller's data (a caller cannot lower it), and chat-delivery's
  `sendPushToUser` skips every device whose registered build (`key_package.deviceAppVersion`) is below
  it - the lives mechanism of 2026-10-31, now one table for every key. A device whose build was never
  reported is kept and counted in the log. **Consequence**: since this change a device below a key's
  floor stops receiving that key's push (it drew it only as the server's legacy sentence before).
- **Not at the WRITE**: the inbox row is written for every recipient, whatever their device - a reader
  has several devices of several builds, and the row is drawn on the next read by whichever device
  reads it, an updated one included.
- **The same rule for the notification CATEGORIES** (review of #3312, D1): a build draws a switch only
  for the categories it knows, so its save of the switches is no choice about the others. chat-delivery
  holds `CATEGORY_MIN_CLIENT` (`services/push-category.ts`, the first release drawing each switch,
  read from the tags) and `PUT mls/notification-preferences` keeps the STORED choice of every category
  the caller's build cannot name (`categoriesNameableBy`, the same header, none = a build up to 1.6.9,
  through the shared `keysKnownBy` of `utils/app-version.ts`), merged in one `INSERT ... ON CONFLICT DO
  UPDATE`. From `1.6.10` the client also keeps the switched-off ids it does not know and sends them
  back (`preferencesApi.ts`), so either side alone suffices. A new category takes the version of the
  release that adds its switch; the record type makes a missing floor a compile error.
  **One gap, accepted (lead, 2026-11-10): a `1.6.8` save erases a stored "Anniversaires" choice.**
  No header reads as `1.6.9`, which names `birthdays`, so a headerless save is taken to speak for
  it; a `1.6.8` phone saving its switches therefore switches "Anniversaires" back on if another
  device had switched it off. Covering it would need the server to tell a `1.6.8` from a `1.6.9`
  without a header, which nothing allows. Birthdays shipped in `1.6.9`, so the population - a reader
  who switched them off on a `1.6.9` device and then saves from a `1.6.8` one - is near zero, and it
  ends with the update. Every category from `suggestions` on is covered, by the header.
  **SWITCHED ON at the `1.7.0` floor (2026-11-20, owner decision of 2026-11-18): `form_paid_over_capacity`, `lydia_payments_active`, `lydia_payments_paused` and `lydia_cashier_added`.** `FORM_ORGANISER_ALERT_ENABLED` (#2228, `v1.4.0`), `LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED` (lot 2, `v1.5.3`) and `LYDIA_CASHIER_NOTIFICATIONS_ENABLED` (lot 3, `v1.6.0`) are `true`; each flip condition below is met, since every one of those builds is below the floor, and each constant stays as the kill switch (nothing to remove). The three owe a phone reading on the next alpha. The paragraphs that follow keep the rule each was held under. `LYDIA_REFUND_NOTIFICATIONS_ENABLED` followed on 2026-12-12 (below).

**Built 2026-10-22, ON since the 1.7.0 floor (2026-11-20): `form_paid_over_capacity`**, the organiser alert for a
payment that landed on a full form ([forms](frontend/modules/forms.md#the-organiser-is-told-when-a-payment-lands-over-capacity-d3-built-2026-10-22-switched-off)).
**Step 1 is MET (2026-10-29):** production's `minClientVersion` was raised from `1.2.7` to `1.2.9` by the
owner's explicit decision, read back from the public version endpoint as `1.2.9`; both stores serve `1.5.0`,
far above the floor, so the raise cannot lock out a shipped client (compare the v0.14.0 incident above). A new
notification type, bookings included, may now ship once its own flag flips. Dev's floor is a separate row
([backlog](backlog.md)). Steps 2-4 are done for `form_paid_over_capacity`, which is behind `FORM_ORGANISER_ALERT_ENABLED`, now `true` (`apps/social-service/src/forms/organiser-alert.service.ts`).
**The exact precondition to set it to `true` (user, 2026-10-22):** `minClientVersion` at or above the
version that CARRIES #2228 (`v1.4.0`, not merely `1.2.9`: that build also declares the `form-responses` host and
knows the type), on BOTH estates, by [the floor rule](#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24). The switch stays
ONE one-line constant; the flip is a follow-up pull request changing the constant and the spec that
pins it, run by someone else.

**Switched on by the flip pull request (2026-10-29), on the `1.2.9` floor: the bookings' four** - `booking_cancelled`,
`booking_withdrawn`, `booking_added`, `booking_reminder` ([bookings-chantier](bookings-chantier.md#wp-n-as-built---the-bookings-notices-and-the-reminder-d53-2026-10-29)).
Steps 2-4 are done in the same pull request (target `bookings`, the four rows, the three native
tables). They ship behind `BOOKING_NOTIFICATIONS_ENABLED = false`
(`apps/social-service/src/bookings/booking-notifications.service.ts`) and its client mirror
`BOOKING_NOTIFICATIONS_LIVE`. A `1.2.9` client draws them as the neutral unknown-type row, shows the
push's French legacy sentence, and on Android a tap opens the app where it was (no `bookings` host);
the version CARRYING this pull request draws all of it. That degraded display between `1.2.9` and
the release carrying #2692 was ACCEPTED (2026-10-29); the floor passed that release: both estates read `minClientVersion` 1.6.6 (2026-11-13).
The flip is a one-line pull request of its own, merged once the floor read-back showed `1.2.9`.

**Built 2026-10-31, ON since the 1.7.0 floor (2026-11-20): `lydia_payments_active` and `lydia_payments_paused`**, the
notices telling an association's `MANAGE_PAYOUT_ACCOUNT` holders that its Lydia payments became active or were
paused (Lydia enrolment lot 2). They are behind `LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED`, now `true`
(`apps/social-service/src/associations/lydia-payments-notifier.service.ts`); while it is off nothing is
written and the caller's ERROR/WARN line plus the payments screen state carry the fact. **Flip condition:**
`minClientVersion` at or above the first release carrying Lydia enrolment lot 2 (PR to be numbered), on BOTH
estates, once Play and the App Store serve it - then a one-line pull request sets the constant to `true` and
changes the spec that pins it. A client older than that release draws them as the neutral unknown-type row.
Steps 2-4 are done: the push keys and French legacy sentence, the `forms` push category, the native
tables (Android, the iOS app and its notification extension), the client row, `KNOWN_NOTIFICATION_TYPES` and the
`payments` section of the association edit page. The push opens the notifications list (`notifications`
host): no deep-link host exists for an association's edit section. The type names are shared through
`libs/contracts/lydia-refusal-codes.json`.

**Shipped UNSWITCHED, accepted on review (2026-11-03): `delegation_revoked`,
`delegation_receiver_not_ready`, `delegation_resumed`**, the notices telling a list's `MANAGE_PRODUCTS`
holders that its payment delegation paused or resumed its collection (owner review of #2967: "pause +
notify", so they are not behind `LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED`). The floor rule's step 1 is met
(`1.2.9`); steps 2-4 are done in the same pull request (the push opens the `notifications` host, the
three native tables, the `forms` push category, the row opening the list's delegation section). A
client older than the release carrying them draws the neutral unknown-type row and the push's French
legacy sentence - the same degraded display accepted for the bookings' four
([payments](frontend/modules/payments.md#payment-delegation-parent-association-routing)).

**Built 2026-10-31, ON since the 1.7.0 floor (2026-11-20): `lydia_cashier_added`**, the bell row telling a member
they were added as a cashier of an association's Lydia Business (Lydia enrolment lot 3). It is behind
`LYDIA_CASHIER_NOTIFICATIONS_ENABLED`, now `true` (`apps/social-service/src/associations/lydia-payments-notifier.service.ts`);
while it is off nothing is written and Lydia's own SMS reaches the person. **Flip condition:**
`minClientVersion` at or above the first release carrying Lydia enrolment lot 3, on BOTH estates, once
Play and the App Store serve it - then a one-line pull request sets the constant to `true` and changes the
spec that pins it. A client older than that release draws it as the neutral unknown-type row. It is a bell
row only, no push (so no push key, category or native string is owed); the client row, the type in
`KNOWN_NOTIFICATION_TYPES` and its link to the Lydia Pro help page (`/help/lydia-pro`) ship with lot 3.

**Built 2026-11-20, floor `1.7.3`: `lydia_responsable_handed_over`**, the bell row telling the heir of a
Lydia Responsable hand-over that they are the Responsable now (no acceptance step, owner, 2026-11-20;
[payments](frontend/modules/payments.md#handing-the-responsable-over-owner-2026-11-19)). Same shape and
switch as `lydia_cashier_added` (bell row only, no push, the Lydia Pro help page), and written only while
the hand-over itself is switched on. Its floor is `1.7.3`, not `1.7.2`: the `1.7.2` pre-releases already
out do not draw it, and a floor compares the version core only, so a `1.7.2` floor would serve them the
neutral unknown-type row. `notification-client-floor.ts` keeps it from every older build.
The type name is shared through `libs/contracts/lydia-refusal-codes.json`.

**What a client older than Lydia enrolment lot 3 (1.5.1, 1.5.2) shows on the Responsable's step.**
While the number change is switched off (`LYDIA_CASHIER_ADD_ENABLED = false`), core answers another
number with `LYDIA_RESPONSABLE_PHONE_LOCKED`, the code those clients already word ("the Responsable's
number cannot be changed yet"); a lot 3 client reads the same code as "not possible yet" through the
same flag. **After the flip (1.7.1, owner, 2026-11-18)**, those clients can reach a number change and meet codes they do not
know, each drawn as their generic "Could not save the Responsable." with nothing lost:
`LYDIA_CASHIER_PHONE_IN_USE` (the number is already a cashier's - nothing claimed, nothing asked of
Lydia), and `LYDIA_CASHIER_REMOVAL_PRECONDITION` or `LYDIA_CASHIER_REVOKE_UNCONFIRMED` (the new number
is recorded; the old one is still listed in the cashiers, with its "Retirer cet autre numéro" button,
on any up-to-date client). `LYDIA_RESPONSABLE_NUMBER_CHANGE_FORBIDDEN` is a 403, which they word as
"not allowed to manage the payout account". Nothing to remove: these are wordings, and the floor
rule above (`minClientVersion` at or above lot 3) retires them.

**SWITCHED ON (2026-12-12, owner): `lydia_refund_issued`**, the notice telling a payer that an
association refunded one of their payments (Lydia enrolment lot 4). It shipped behind
`LYDIA_REFUND_NOTIFICATIONS_ENABLED = false` (`apps/social-service/src/associations/refunds/lydia-refund-notifier.service.ts`)
and is now `true`; the constant stays as the kill switch (while off nothing is written, Lydia's own
e-mail to the payer (`notify_payer`) tells them and the refund's row is the record). **Flip condition,
met and checked from facts on 2026-12-12:** lot 4 (PR #2797) first shipped in `1.5.3`; `minClientVersion`
read from `GET /api/version` was `1.9.2` on production and `1.8.6` on dev, both above `1.5.3`, so
a client older than lot 4 cannot connect (the floor is the stores' served set: a stable ships only once
both stores took it). A client older than that release would have drawn it as the neutral
unknown-type row. Done in the same pull request: the push key and
French legacy sentence, the `forms` push category, the native tables (Android, the iOS app and its
notification extension), the client row, `KNOWN_NOTIFICATION_TYPES`, and the destination (the payer's
`/account/purchases`, where the payment reads `Remboursé`). The type name is shared through the same
contract file (`refund.notificationTypes`).

### No date yet - Suivis (`feed=followed`) and the client-placed suggested posts, for installed clients older than 1.6.9 (2026-11-10)

**Site:** the `followed` arm of `PostsService.listPostRows` (`followedFeedSql` in
`apps/social-service/src/posts/republished-feed-sql.ts`), UNCHANGED. `GET /posts/me/suggested-posts`
was REMOVED 2026-12-23 (floor `1.12.0` is past `1.6.9`).
**What it humours.** Up to 1.6.8 the client draws a Suivis tab (`feed=followed`: followed associations
AND people, chronological, pins on top) and interleaves `me/suggested-posts` in its Mon espace
(`feed=all`) one in eight. The 1.6.9 client asks neither: Pour toi is `feed=foryou`, Campus is the
unchanged `all`, and a remembered `followed` or a `?feed=followed` link opens Pour toi
(`parsePostFeed`). Nothing in either answer changed (`for-you-feed.integration.spec.ts` pins both).
**Removal** (once `minClientVersion` is 1.6.9 or later on both estates): delete the `followed` value
of `LIST_POST_FEEDS`, its arm and `followedFeedSql`; the client's `RETIRED_FOLLOWED_FEED` mapping may go one floor later
(a preference stored before 1.6.9 then falls back to the default tab).
**Cost while it stands:** none - one arm nobody new asks, one route.

### No date yet - a form editor newer than its server (2026-11-08)

**Site (REMOVED 2026-12-22):** `serverFormDrafts()` (`appVersionCheck.svelte.ts`) is gone with its
readers in the form builder and editor; what stays is the server half, `formDrafts: true` in
core-service's `GET /api/version`, for older apps.
**Why.** A stable ships both stores before production deploys, so for days a phone build that
creates drafts talks to a social-service that does not know them: its validation strips `draft`,
creating a PUBLISHED form at once (an empty one, for a builder that creates its draft early), and it
answers the revision routes `404` - every editor would fail to open.
**What the client did (until 2026-12-22).** It built forms as drafts, reads and saves revisions, mints create keys and
resends device copies only on an estate whose `/api/version` says `formDrafts: true`; otherwise - an
older server, or no answer yet - it saves as it always did: one "Enregistrer" that creates the form
published, and an edit saved straight to the form (`PATCH /forms/:id`).
**Removal condition:** when no estate older than the release carrying `formDrafts` is served (both
estates deployed past it), the client branch for `false` may go; the field stays, always `true`.
**REMOVED (2026-12-22):** both estates say `true` and the floor is `1.12.0`. `serverFormDrafts()`, the
`formDrafts` field of `appVersion.ts`, the `formDrafts` dependency of the resend and every `false`
branch of the create and edit pages are gone, with their tests (the "estate older than drafts" and
"older than revisions" cases, the resend waiting case); the pages always build drafts. The server's
`/api/version` keeps `formDrafts: true` for older apps.

### No date yet - a form created by a build that does not know drafts (2026-11-08)

**Site:** `FormsService.create` (`apps/social-service/src/forms/forms.service.ts`): a create carrying
no `draft` is published at once, logged at INFO (`[FORMS] create without draft`); and
`forms."allowOnlinePayment"` defaults to true for a create or an edit that does not send it.
**What an older build does.** It creates a published form, as it always did, and a paid one is judged
at the create (`assertMayCollectNow`) as before - it never sees the draft state. It edits a draft
like any form (the edit route takes no `draft`, so it cannot publish one) and has no "Publier": a
draft it opens stays a draft until a current build publishes it. It sends no `allowOnlinePayment`, so
a form it edits keeps the stored value. It does not know `FORM_ONLINE_PAYMENT_NOT_OFFERED`: on a
cash-only form it still draws the online choice, and the server refuses that answer before anything
is written ([forms](frontend/modules/forms.md#a-form-is-a-draft-until-it-is-published-owner-2026-11-08)).
An older build also saves an edit straight to the form (`PATCH /forms/:id`), past an unpublished
revision a current build holds ([forms](frontend/modules/forms.md#edits-are-saved-as-they-are-typed-and-published-together-owner-2026-11-08)):
the revision's base fingerprint then no longer matches, and publishing it is refused
`409 FORM_CHANGED_SINCE_REVISION` until the manager confirms the overwrite ("Publier quand meme").
And it sees a DRAFT a current build is building as the empty shell the create page made (a title and
an association): the questions live in the revision, which an older build never reads.
**A rollback of production to an older release is the same hazard, server side, and wider.** An
older social-service does not know `forms.status` (migration 145 is additive and stays): it serves
EVERY draft on every respondent surface - the list, a post's card, the agenda, `/f/:id` - as an
open form, an empty shell for a draft the create page made, and it neither reads nor publishes the
revisions (`form_drafts` stays, unread). A rollback past this change therefore publishes the drafts
in all but name; before one, count them (`SELECT count(*) FROM forms WHERE status = 'draft'`) and
weigh closing them by hand against the rollback.
**Removal condition:** once the floor passes the first stable carrying this change, `draft` may become
the default of a create (a create without it a draft too). Measure before: the `[FORMS] create without draft` lines
in social-service count the older builds still creating forms.

### No date yet - a draft's association, between builds (2026-11-09)

**Site:** `FormsService.associationAfterEdit` (server), `createAssociationOf` (`frontend/src/lib/forms/draftResend.ts`).
**A current editor against an older social-service.** The editor now sends a draft's association in
every revision (`''` for none, never `null`, so an older server's `trim()` reads it). An older server
still refuses a DIFFERENT value at the publication, with an untyped `400`: the builder reads the
generic refusal and the draft stays as it was, revision included - nothing is lost, and the move
works once the server carries this change. The same value is no change on either side.
**An older build against the current server** never sends a draft's association on an edit (its
editor leaves the field out, its create page shut the picker): it moves nothing.
**A device copy kept before `createAssociationId` was recorded** (a create page of the 2026-11-08
build closed with its create unanswered) names its create's association from its document, which
WAS the create's then - that build shut the picker once a create was sent; read with a `Log.d` line.
**Removal condition:** device copies die at sign-out and land within a session, so the copy branch
may go one stable after this change; nothing to remove server side
([forms](frontend/modules/forms.md#a-drafts-association-may-change-a-published-forms-may-not-owner-2026-11-09)).

### REMOVED 2026-12-23 - an association mute set by a build older than the bell

The routes (`GET me/push-mutes`, `GET|PUT|DELETE :id/push-mute`) and the four legacy methods of
`follows/account-bells.service.ts` are gone: the floor is `1.12.0`, past the first stable carrying the
bell control, and the route-callers gate ([route-callers](route-callers.md)) showed no client calling them.
**Still owed, a HELD migration:** drop `association_push_mutes` together with
`canari_push_mute_to_bell()` (dropping the table removes the trigger, not its function); until then
`AccountBellsService.setLevel` keeps deleting a legacy row so the table stays a subset of the bells at
`none` ([backlog](backlog.d/held-migrations-and-dead-schema.md)).

### No date yet - a form reminder written by a server image older than the openings (2026-11-09)

**BUILT 2026-11-09 with WP-4 of [engagement](engagement.md) (L9).**
**Site:** migration 152 (`canari_form_reminder_to_opening()`, two triggers on `form_reminders`) and
the `FormReminder` entity still mapped in `forms/forms.module.ts`. WP-4 folded the "Me prévenir" asks
into `opening_reminders`; the three `/api/forms/:id/remind` routes keep their shape and write the new
table, so an OLD CLIENT needs nothing.
**What an older SERVER image does during the deploy.** It still writes and claims `form_reminders`.
Without a shim, an ask it took after the copy would be lost, and an opening due while both images run
could be pushed twice (each image claiming its own table).
**The shim.** 152's triggers turn an old image's insert or upsert into the same ask on
`opening_reminders`, its delete into the same delete, and make its CLAIM on the new row first: a
claim the new image already made cancels the old row's update (`RETURN NULL`), so one push. The new
code never writes the old table. `FormReminder` stays mapped only so a `synchronize`d local database
still has the table the trigger and the erasure name.
**Removal condition:** WP-4 has served one stable (no older image can be rolled out any more). Then a
HELD migration drops `form_reminders` AND `DROP FUNCTION canari_form_reminder_to_opening()`
(dropping the table removes the triggers, not their function), the entity is unmapped and the
erasure's `form_reminders` statement goes.

### No date yet - a send-ledger entry with no epoch, written by a client older than 2026-10-23

**Site:** `parseKey` and `sendRatchetDebt` in `frontend/src/lib/mls-client/sendRatchetLedger.ts`.
**Shim (2026-10-23):** the send ledger is keyed `<groupId>@<epoch>` since #2269
([mls-desync-prevention](protocols/mls-desync-prevention.md#8-client---no-state-replacement-may-rewind-this-devices-own-send-ratchet)).
A device updated with frames counted but not checkpointed still holds entries keyed by the group
alone, in `localStorage`. They are read as their writer counted them, against the epoch the state is
restored at, and forgotten once settled at a load (the burn's checkpoint commits them).
**Removal condition:** a CLIENT FLOOR - `minClientVersion` past the first stable carrying #2269. An
install below it keeps writing epoch-less entries; above it, each one is settled at its first load
and gone. Then `parseKey`'s `null` epoch and its arm in `sendRatchetDebt` go.

### No date yet - the further-device self-join held shut for member clients older than D2/D3

**Site:** `FURTHER_DEVICE_SELF_JOIN_OPEN` in `apps/chat-delivery-service/src/utils/device-seat.ts`,
read by `getGroupInfo` and `notifyWelcomeRequest` (`messaging.service.ts`).
**Shim (2026-11-01, review of #2832):** a member on any release up to `1.6.6` (the pull request was
re-merged onto `main` on 2026-11-07, after `1.6.6`) reads a further device that let itself in as an
accusation (`unvouched-device`) and withholds history from it. So the server does not
open D1's door: its `no_peer_online` answer says `selfJoin: false` (the client waits for a member's
Add), the conversation base is served without the asking device's seat (a join reads
`seat_unreadable`), and a `selfJoinIfNobody` ask is stored and woken as any other
([the gate](protocols/mls-availability-no-holder.md#the-gate-d1-waits-for-d2-and-d3-on-every-member-client)).
**Removal condition, two parts, in order:** (1) the self-join and a member's Add of the same device
made exclusive on the server - today a `pending` row withdrawn from Redis is still served by
`getPendingInvitations` ([backlog](backlog.d/mls-joins-welcomes-and-the-add-lock.md#p2---before-d1-opens-a-further-devices-self-join-and-a-members-add-of-it-are-not-exclusive-on-the-server));
(2) a CLIENT FLOOR - `minClientVersion` at least the first release carrying D2/D3 (`1.6.7` at the
earliest; read it from `gh release list` and the merge commit). Then the constant flips to `true` in its own one-line pull request, and once a later floor is
reached the constant and its two reads go.

### No date yet - a bare `userId` MLS credential, written by builds before 2026-07-24

**Site:** `canonical_user_of` / `is_legacy_bare_identity` in `frontend/mls-core/src/device_trust.rs`,
and its twin `canonicalUserOf` in `frontend/src/lib/mls-client/leafIdentity.ts`.
**Shim (2026-10-22):** builds before device identities (61ac71d7c9, 2026-07-24) minted a credential
naming the user alone, with no `:` and no device, and a tree a device still holds may carry such a leaf.
The one canonical reader treats it as naming its user (ASCII-lowercased) and NO device. So
`remove_members_for_users` removes it with its user, and the native push sender check accepts it as
that user. `canonical_identity` still refuses it, so it is never pinned and never matches
`user:device`. Tests: `tests/legacy_bare_leaf.rs`, `a_push_from_a_bare_legacy_leaf_is_its_users`
(`background.rs`) and the bare cases of `leafIdentity.test.ts`.
**Removal condition:** no held tree carries a bare leaf. This is measured on the device: every load's
state-composition line ends `N legacy bare leaves` (`MlsManager::legacy_bare_leaves`). Remove the shim
when that reads 0 on the bench phones and on the rig's clients, and no build older than 61ac71d7c9 can
still commit into a group. Then the bare arm goes from both readers, and a bare identity names nobody.

### No date yet - an owed Welcome stored as ONE bare entry per group (2026-10-25)

**Site (client, native and WASM alike):** `decode_entries` in `frontend/mls-core/src/owed_welcome.rs`.
**Shim:** since DUP-7 (2026-10-25) a group's owed-Welcome record is a CBOR LIST, one entry per Add,
because every accepted Add now owes its Welcome and a second Add must not erase the first. A build
before it wrote one bare entry; the reader takes that shape as a list of one. Every write is the list.
An older build reading a list fails to decode it, says so at error level and drops it at its next
save - its invitee then joins by its own repair, as before this change.
**Removal condition:** `minClientVersion` is at or above the first stable carrying DUP-7 on both
stores, and 30 days have passed: a bare entry exists only in a state an older build left with a
Welcome unsent, and the first connection after the upgrade sends it and rewrites the record. After
removal such a record fails to decode and is dropped, costing at most one invitee's self-repair.

### No date yet - the add-lock released by OWNER alone, with no token (2026-10-25)

**Site (server):** `releaseAddLock` in `apps/chat-delivery-service/src/utils/add-lock.ts`
(`RELEASE_IF_OWNER_LEGACY`), reached by both doors (`DELETE mls/add-lock`, `DELETE
mls/push/release-add-lock`) when the body carries no `token`.
**Site (client):** `MlsDeliveryApi.acquireAddLock` / `releaseAddLock` in
`frontend/src/lib/mls-client/mlsDeliveryApi.ts`: an acquire answered without a `token` (a server
older than this change) is released with none.
**Shim:** since #2426 every acquisition writes `owner#token` and answers the token, and a release
naming it deletes that acquisition or nothing. A release with no token still deletes ANY acquisition
of the same device (the bare `owner` an older server wrote, or a `owner#token` value). It is kept
ONLY for builds older than #2426: web and app clients, and above all the Android background service
of those builds (`CanariFirebaseMessagingService.kt`). Since #2426 that service also reads the token
from the acquire answer and sends it on its release. The legacy path is exactly as blind as before: a
late release can still free a live lock of the same device.
**Removal condition:** `minClientVersion` is at or above the first stable carrying #2426 on both
stores (the Android service of every allowed build then sends its token). After that a token-less
release is refused, not legacy. On the client side, the token-less release (the web client's and the
Android service's) goes once every estate's chat-delivery-service answers the token.

### No date yet - the profile batch answered without `deleted`, by a server older than 2026-10-18

**Site:** `flushProfileBatch` in `frontend/src/lib/stores/user.ts` (`legacyAnswer`).
**Shim (2026-10-18):** `GET /api/users/batch` answers `{ users, deleted }` since #2022, and a client
reading that shape meets an OLDER server whenever the two are not in step - a rolling deploy, a
rollback, a store build live before production deploys. That server sends no `deleted` and answers
an unknown id by its absence, so an answer with the field MISSING is read the old way: absence is
`UserProfileFetchError(404)`, cached, rendered as the unknown-user label, one `console.debug` per
chunk. Without it every absent id counted as a contract breach (`console.error`, 502, never cached)
and `displayName.ts` warned, backed off 120 s and asked again.
**Since 2026-11-14 the answer is `{ users, deleted, malformed }`** (a string that is not an account id
is named in `malformed`, never `deleted`); a missing `malformed` is read as empty and needs no shim of
its own, because only an older server omits it and such a server never classified an id.
**Removal condition:** every estate's core-service sends `deleted` (dev and production both deployed
past #2022, and no rollback below it planned); then the `legacyAnswer` branch goes and a missing
field becomes the breach. A server version, not a client floor.

### No date yet - the presence ids in a URL

**Two halves, two conditions** ([chat-gateway](services/chat-gateway-presence.md#the-ids-travel-in-a-body-never-in-the-url)).
Since 2026-10-28 the presence read is `POST /api/presence` with the ids in the body; until then it was
`GET /api/presence?users=<id>,...`, which wrote every watched id into every proxy's access log.

**Server half - site:** `get_presence` and `LegacyGetTally` in `apps/chat-gateway/src/presence.rs`,
the `get(...)` on the `/api/presence` route in `main.rs`, and the `/api/presence?query-redacted` rule
of the access-log map (`Dockerfile.frontend`, `access-log-redaction.test.mjs`). **What it humours:**
every install built before the POST client, which keeps calling the GET until it updates - a store
build is not reached by a deploy. **Removal condition:** a CLIENT FLOOR AND A MEASUREMENT -
`minClientVersion` at or above the first stable carrying the POST client, on both estates with both
stores serving it, AND the gateway's `[presence] legacy GET /api/presence served ...` line absent from
production for a week (the tally writes nothing for a window nobody called in, so silence is the
zero). Then delete `get_presence`, `PresenceQuery`, the tally and its `AppState` field, the map rule
and its test cases; a GET is then answered 405 by axum.

**Client half - site:** `fetchPresence`'s `legacyGet` arm and `legacyRouteAnnounced` in
`frontend/src/lib/stores/presenceStore.ts`, `serverPresencePost()` in `appVersionCheck.svelte.ts`,
the `presencePost` field in `appVersion.ts` and in core-service's `version.service.ts`. **What it
humours:** an estate whose gateway predates the POST - production for the days between a stable's
store release and its deploy, and any estate rolled back below it. The client reads the capability
before asking, so it never learns the route by a 405. **Removal condition:** a SERVER VERSION, not a
client floor - every estate's gateway serves the POST (dev and production both deployed past this
change, no rollback below it planned). Then the client always POSTs and the capability field goes from
both sides; a client that no longer reads it is unaffected by a server that still sends it.

### No date yet - `registerMember` after an accepted Add, for a server older than 2026-10-25

**Sites:** every Add path that calls `registerMember` for the people it added once the commit
returned - `processBulkAddition` and `performDirectAdd` in `frontend/src/lib/utils/chat/groupCreation.ts`,
the pending-invitation and `welcome_request` Adds in `frontend/src/lib/utils/chat/actions.ts`.
**Shim (2026-10-25):** the commit gate enrols the people an Add admits IN THE TRANSACTION THAT
ACCEPTS IT (`enrolAdmittedPeople`, [mls-protocol](protocols/mls-protocol.md#an-add-enrols-its-people-with-the-accepted-commit-2026-10-25)),
so against a current server the call after the accept ENROLS NOBODY (ADM-3, 2026-10-25): it writes
the device rows of a person the commit admitted, and answers `409 MEMBER_NOT_ADMITTED` for anyone
else (absent, or a seat still awaiting a member) - typed client-side as `MemberNotAdmittedError`,
on which the caller withholds the Welcome. And the gate refuses WHOLE a commit that would admit a
person it may not (`{accepted: false, reason: 'admit_refused'}`), so no such commit gives anyone a leaf. So a departure or a
member's Decline holds against an Add decided before it on EVERY path, the direct accept included
([mls-protocol](protocols/mls-protocol.md#the-commit-is-the-one-writer-of-a-new-person-adm-3-2026-10-25)).
It stays for a store build live before production deploys, whose server does not enrol with the
commit: dropping it there would lose the enrolment of every Add.
**The one re-invite this used to rescue:** a re-invite right after a Decline, at an unchanged epoch,
by a client that sends no `invitationSeatGeneration` (older than ADM-3), is ordered by the base
epoch and refused; the member re-invites after the next commit. A current client sends the
generation it read and is a fresh invite.
**Why the refusal is an answer in the body, not a status:** a client older than ADM-3 (read in the
`v1.4.0` tag) clears its staged commit on a `200 {accepted: false}` and reports the Add failed, never
retrying it in a loop; a thrown 4xx from `POST /api/mls/commit` would leave that stage in place. So
`admit_refused` takes the shape `WelcomeSeatGone` already answers, and an older client loses nothing
but that one Add.
**Transitional loss, accepted:** an Add the PRE-DEPLOY server accepted with its answer lost, and
settled after the deploy as a `duplicate`, is never enrolled - the duplicate is answered before any
transaction, and the enrolment ran with an advance that predates it. Its Welcome is refused
`WELCOME_TARGET_NOT_MEMBER`, cleared as terminal by a current client (an older client keeps
re-sending it, as before), and the stray sweep REMOVES the leaf - it repairs nothing; the person
needs a new Add.
**Removal condition:** every estate's chat-delivery-service enrols with the commit (dev and
production both deployed past the 2026-10-25 change, no rollback below it planned); then the
post-accept `registerMember` calls go. A server version, not a client floor. The CREATOR's own
`registerMember` before `createGroup` is not this shim - it puts the creator on the roster before the
group exists, and stays.

### No date yet - an OIDC callback with no PKCE verifier

**Site:** `oidcCallback` in `apps/core-service/src/auth/auth.controller.ts`, the branch that logs
`OIDC callback without a PKCE verifier` and redeems the code anyway.
**Shim (2026-10-23):** core-service forwards a `code_verifier` to MiConnect when the client sends one,
and says so in `GET /api/version` (`oidcPkce: true`, kept for old apps only). Every client from
`1.4.1-alpha.2` (first stable `1.5.0`) sends a `code_challenge` and the verifier
([auth](frontend/modules/auth.md#login-flow)), so a callback with no verifier is one of: a build
older than `1.5.0`, or a foreign authorize request that carried no challenge (a caller that is not
the app).
**The order the two halves ship in, and the constraint it adds:** core-service first, the client
later. A core-service older than the capability DROPS the verifier, and MiConnect refuses a
challenged code redeemed without one, so a client that challenged it could not sign in. The
capability makes a new client facing an old server send no challenge at all. That is a CAPABILITY,
not a fallback: it states what the server CAN do, read before the request, and there is no failed
path behind it. **core-service is never rolled back below the first release whose `/api/version`
publishes `oidcPkce: true`**: a client that read the capability before the rollback still
challenges, and its sign-in fails against the older server until it reads `/api/version` again.
**Client half REMOVED (2026-12-22):** `startOidcLogin` always sends the S256 challenge; `oidcPkce` is no
longer read by the client (field, parser and tests gone). The server keeps publishing `oidcPkce: true`
for apps older than `1.12.2`, and the callback branch below still stands.
**Removal condition:** `minClientVersion` at or above `1.5.0` (the first stable carrying the client
half; both estates are at `1.12.0`, so this half is MET), on both stores, AND the warning silent on production for a week. Then the
branch becomes a 400, which is what makes PKCE REQUIRED rather than offered. It also needs the
redirect hardening in [backlog](backlog.d/auth-refresh-sign-out-and-sessions.md#p2---the-mobile-sign-in-returns-through-a-custom-scheme-pkce-binds-the-code-not-the-app-2026-10-23)
to close what PKCE alone does not.

### No date yet - the exclusions route answered without `withheld`, by a server older than 2026-10-22

**Site:** `dropOwnExcludedMessages` (the receiver), in
`frontend/src/lib/utils/chat/historyEntitlement.ts`, on `WithheldUnsupportedError` (thrown by
`MlsDeliveryApi.getGroupWithheld`) and on nothing else. The push's site (`entitledHistorySelection`,
with its once-per-session accusation) was DELETED on 2026-11-17: the push carries no message since,
so it reads no withheld set
([history-answer-addressing](protocols/history-answer-addressing.md#what-is-not-sealed-the-inviters-join-push---so-it-carries-no-message-2026-11-17)).
**Shim (2026-10-22):** a server that predates the field answers the exclusions route without
`withheld`, which is an ordinary state while a store build runs ahead of production. The receiver
then filters on its own gaps, as it did before the field existed.
**What it costs:** nothing on the sending side any more. The receiver's line is per bundle. Every
other failure of the read still ingests nothing.
**Removal condition:** every estate's chat-delivery answers `withheld`; then the branch goes and the
error is an ordinary refusal. A server version, not a client floor.

### No date yet - the exclusions route answered without `addressedAnswers`, by a server older than step A

**Site:** `readerHistorySelection` in `frontend/src/lib/utils/chat/historyEntitlement.ts`, on
`addressedAnswers !== true` and on nothing else
([history-answer-addressing](protocols/history-answer-addressing.md), rule 2).
**Shim (2026-10-22):** a server that predates step A refuses an addressed conversation frame, so
every history answer - the push, the diff, the scrollback - is sent as the broadcast it was before,
filtered on the union of gaps (the push carries no message since 2026-11-17).
**What it costs:** against such a server the answer is a broadcast, filtered on the union of gaps
and, on the receiving side, on that receiver's own windows. It is a FALLBACK and accuses: one
`console.error` per session.
**Removal condition:** every estate's chat-delivery answers `addressedAnswers: true`; then the branch
and `entitledHistorySelection` go. A server version, not a client floor.

### No date yet - a plaintext native cache, written by a build older than the at-rest seal

**Sites:** `open_file` and `open_line` in `frontend/src-tauri/src/native_cache.rs` (the `Plaintext`
arm), `migrate_legacy_files` and `seal_legacy_seed_mirror` there, and `remove_legacy_channel_keys`.
**Shim (2026-10-22):** the seed mirror (`graine_seeds.json`) and the push cache
(`fcm_message_cache*.ndjson`) are sealed at rest since the release carrying this change
([mobile](frontend/mobile.md#the-native-caches-are-sealed-at-rest-and-kept-out-of-backups-2026-10-22)).
A file or line with no seal marker is what an older build wrote, and is read as such. The mirror is
sealed on its first pass, and the legacy `channel_keys.json` is deleted. A plaintext cache line is
taken once and never written back. **What keeps writing plaintext is an OLDER BUILD still
installed:** its push service, or on iOS its notification extension writing into the App Group
until the app updates.
**Removal condition:** `minClientVersion` at or above the release carrying this change, on both
estates, with both stores serving it. No floor client writes plaintext then, and every install
that ran the new build once has had its files sealed. After that the `Plaintext` arms become a
refusal (`SealError`), and the three migration functions go. A client floor, not a server version.

### 2026-12-22 - a push registration saying `wake: true` instead of `wakeVersion`, and the `wakeCapable` read (WP-W3c step 1)

**Site:** `parseWakeVersion` and `isEnvelopeCapable` in `apps/chat-delivery-service/src/utils/push-mode.ts`, and the `wakeCapable` write beside `wakeVersion` in `PushController.registerPushToken`.
**Removed 2026-12-22 (floor `1.12.0` on both estates, read 2026-12-21; the first stable sending `wakeVersion` is `1.11.2`: `1.11.1` sends only the boolean):** the `wake: true` read (a body with no `wakeVersion` is version 0 and the device gets the full push, which every build understands) and `effectiveWakeVersion` (every sender now reads `wakeVersion` alone). The known gap that justified it (a pre-046 server re-registering a downgraded binary) needs a rollback below `1.12.1`, which the rollback floor excludes.
**Still there, on purpose:** `wakeCapable` is WRITTEN (`wakeVersion >= 1`) for one release, so a rollback to `1.12.1`, which reads it, sends what it always did. **Removal condition of the rest:** the release carrying this change is shipped; then ONE held migration drops `push_token."wakeCapable"` (and the write goes in the same pull request, the migration last), through the held-migration lane ([cicd](cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)), after the lead's approval line. **Reading, 2026-12-22 ~17:45 Paris (lead, read-only, production, counts only):** `push_token` by platform, `wakeVersion`, `wakeCapable`: android 0/false 4 rows (last seen 2026-12-21), android 1/true 86 (last 2026-12-22), android 2/true 77, ios 0/false 165, ios 2/true 65. No row has `wakeVersion >= 1` with `wakeCapable` false, so no device moves from a wake to a content push. The 86 android version-1 rows are installs below the floor (`1.11.0`/`1.11.1`, `wake: true` only) still registering: they are the W7 population, and from this change they are stored at 0. **The table can no longer separate them from a genuine iOS version-0 row: the count is read from the accusing line `[PUSH_REGISTER] [LEGACY] ... sent only wake=true`, one per registration, with its platform.**
The client still sends `wake: true` beside `wakeVersion` (`frontend/src/lib/features.ts`); the server ignores it, and the field goes with the next client change to that call.

### No date yet - a device-notice marker named by the key in hex, written by a build before 1.6.1

**Site:** `announced_by_an_older_build` and `legacy_marker_name` in
`frontend/src-tauri/src/mobile/device_notice.rs`, and the legacy half of `remove_device_notices_of`
(with `device_notice_legacy_name`) in `frontend/src-tauri/src/commands/push.rs`.
**Shim (2026-11-01):** the device-notice ledger names a marker by the SHA-256 of its key since 1.6.1;
before, by the whole key in hex, which the filesystem refused for any key over 127 bytes
([mls-protocol](protocols/mls-protocol.md#new-device-notices-decided-by-the-user-2026-10-22-refined-the-same-day)).
So an old marker exists only for a SHORT key: **the shim applies only to accounts with a short user
id** (a key of at most 127 bytes, so a user id of roughly 40 characters or fewer); every other
account never had a marker written. The claim reads such a marker as "already announced", so the
upgrade posts nothing twice, and on that hit MIGRATES it: the digest marker is created
(`create_new`) in the account's directory. It is never written under the old name; an account's
deletion removes its own legacy markers from the ledger's root.
**Removal condition:** `minClientVersion` at or above 1.6.1, on both estates, with both stores
serving it, AND every installed build has run since and migrated its legacy markers. The
registration pre-claim does NOT settle it: it skips devices idle for 30 days (absent from the device
list) and keys still "new" by `isNewToItsOwner`, so a legacy marker can outlive it; only the
migration on a hit retires one. Data at rest, so the floor alone does not retire this.

### No date yet - a stored `paymentMethod` of `stripe`, written before the Stripe removal

**Site:** `PurchasePaymentMethod` in `apps/social-service/src/users/entities/purchase-record.entity.ts`,
`Submission.paymentMethod` in `apps/social-service/src/forms/entities/submission.entity.ts`, and the
`'stripe'` arms of the client's `paymentMethod` types and labels (`EditAchatsTab`,
`EditDelegationTab`, `account/purchases`).
**Shim:** purchase rows AND form submissions written before 2026-10-08 hold `stripe`, read as
`online`. Nothing writes `stripe` any more, and since floor 1.2.7 nothing may SEND it either: the
form input and the `fr.emse.canari://stripe` return host are gone ([stripe-archive](stripe-archive.md)).
**One known cost of the host's removal:** a checkout STARTED on a build from 1.2.0 to 1.2.3 (Lydia
already, `stripe` host still) and finished after the phone updated returns to a host the new build
no longer registers - the payment itself is recorded server-side, only the in-app landing is lost.
The server's refusal of a `stripe` callback URL is logged (`[CHECKOUT] callback URL REFUSED`).
**Removal condition: none - kept as historic data (review of #3852, 2026-11-19).** A rewrite was
written and withdrawn: the refund target answers `not-online` for a `stripe` purchase, the Lydia
contract flux (`lydia-contract-flux.ts`) counts only `online` and would log a rewritten row as an
untraceable Lydia payment, the responses table shows a paid NULL submission without a method, and a
form-source Stripe purchase has no `stripePaymentIntentId`, so `stripe` is its ONLY processor marker -
a rewrite could not be rolled back. The type arm stays, and the client labels map every non-cash
value to the online label, so no stored value ever renders raw.

### No date yet - MiConnect's `formation` and `promo` claims, derived from the profile

**Site:** the scope mappings `miconnect-claim-formation` and `miconnect-claim-promo` in
`infrastructure/authentik/blueprints/10-mappings.yaml`; and the old attribute keys `formation`,
`promo` and `school_status`, still written by enrolment and left in place by the migration.
**Shim:** since WP1 (profile reform) the profile holds a LIST of cursus and posts
([profiles-and-access](profiles-and-access.md)). Every application still reads one `formation` and
one `promo`, so both claims are the FIRST cursus - a person with two cursus shows only the first.
**Removal condition:** WP9 - every application reads `cursus` / `posts` / `campus` and no longer
requests the `formation` or `promo` scope. Measured then on authentik's access log: no
`/authorize` naming either scope for a week.

### No date yet - the Graine v1 reader: a salon row with no signature, under a session with no endorsement

**Site:** `openChannelMessage` in `frontend/src/lib/utils/graine/channelSeal.ts`, the `openWithGraine`
branch taken when the session carries no `v2` block; its native twin is `open_graine_message` in
`src-tauri/src/mobile/graine.rs`. `storeIncomingSeed` REFUSES a new v1 seed since 2026-10-11
(step one below, [channel-encryption 21.7](protocols/channel-encryption.md#217-an-arriving-v1-seed-is-refused-wp-g2-5b---the-floor-reached-the-writer-2026-10-11)); a held one still opens.
**Shim:** Graine v2 (channel-encryption section 21) binds a row to its salon, author and index and
signs it. A v1 row proves none of that, and a v1 seed names no minter. v1 is kept because every row
written before the v2 writer is v1, and they stay readable for as long as they are kept.
The v1 WRITER is already gone (G2-5): `sealWithGraine` lives only in the test fixture
`crypto/graine.testSeal.ts`, so this entry is a reader alone.
**Removal condition, in two steps (user, 2026-09-28):**

- DONE (floor `1.0.3`, 2026-10-11): a v1 seed that ARRIVES is refused, since a modified client
  could otherwise keep minting v1 sessions to forge an author. An unsigned row under a session not
  held is `GraineV1SessionNotHeldError` and asks nobody. **Since 2026-11-25 nothing relays one
  either:** `seedsTheAskerMayRead` (`utils/graine/frameHandler.ts`), the chokepoint of both answer
  paths, drops every held session with no `v2` block before the roster, the cap and the floors, so
  a history answer carries v2 seeds only and a store of v1 rows only still answers "I hold nothing";
  and a history page's v1 rows not held are said ONCE PER SALON at info (`UnreadableRowTally`),
  a decided state, not a warn on every load. A live unsigned row still accuses at ERROR;
- the v1 READER goes when no v1 row is left:
  `SELECT count(*) FROM channel_messages WHERE "signature" IS NULL AND "senderSessionId" IS NOT NULL`
  on production answers 0. Rows age out of the 365-day window, so that is at most a year after the
  writer ships. A count, not a date: a salon nobody prunes keeps its rows. **Since the server refuses
  an unsigned row (2026-10-13, see the section below) that count can only fall**, so a 0 stays 0.
  **Measured 2026-10-14 on production: 373 rows in 15 salons, none pinned**, oldest 2026-09-02,
  newest 2026-10-09. A pinned row escapes the retention purge, so pinning one of them would hold the
  count above 0 after the date: then name the salon, as the section below says.
  On the same day, `channel_messages."signature"` becomes `NOT NULL` (a migration), and the DTO's
  `signature?` and the `?? null` in `ChannelService.sendMessage` go with it.

### No date yet - a restored private message with no author signature, from a client before signed authorship

**Site:** `vetRestoredMessage` in `frontend/src/lib/utils/chat/restoredAuthorship.ts`, the
`unverified` verdict, and the `restoredUnverified` marker it writes (`MessageMetadata.svelte`).
**Shim:** a `history_bundle` message with no author proof is KEPT and drawn normally, under a small
"non verifie" marker that explains itself on tap ([history-reconciliation](protocols/history-reconciliation.md#restored-history-carries-its-authors-signature-2026-10-22)).
It exists because every message a client sent before signed authorship carries no proof, and
hiding them would empty restored history.
**What is NOT shimmed (lead decision, 2026-10-22):** an edit, deletion or reaction in a bundle
still needs its author's signature, and an unsigned one is dropped. The cost is accepted: a
mutation made by an author on an older client is missing from restored history until that author
updates (their later, signed mutations travel normally).
**Removal condition:** `minClientVersion` is a signing build on BOTH stores, AND the oldest unsigned
message has left every retention window that can still restore it. Then an unsigned message is
refused like any other proof-less entry, and the marker, its strings and the `restoredUnverified`
field go with it.

### No date yet - the salon push HELD for its seed, for a sender that attaches no seed frame

**Site:** `CanariFirebaseMessagingService.handleChannelMessage`, the branch after `openSeedFrame`
answers null: `PENDING_CHANNEL_FRAMES`, `PENDING_CHANNEL_LOCK`, the `genericStamp == 0` claim in
`drainPendingChannelFrames` and `arrivedMeanwhile`. On the server, `assertSeedFrame` accepting a
message with neither field.
**Shim:** since [channel-encryption §19](protocols/channel-encryption.md) every message carries the
MLS frame that distributed its session's seed, and the phone opens it when the mirror misses. A
sender older than that attaches nothing, so its first message still races its seed push, and the
generic banner held and redrawn (§14) is what covers it. Since §19 both pushes run on the one MLS
lane, so the lock and the in-flight claim guard a window that can no longer open.
**Removal condition:** `minClientVersion` at or above the first release that sends `seedFrame`. Then
`seedFrame` / `seedGroupId` become REQUIRED on a non-silent message (a typed refusal, like
`CHANNEL_SESSION_REQUIRED`), and the hold, the registry, its lock and the drain go with it - a
mirror miss with no frame becomes a line that accuses, not a path.
**Cost of keeping it:** eight map entries at most and a redraw nobody on a current build reaches.
The hazard is the redraw itself: it is the defect §19 removes, alive for exactly this population.

### No date yet - the `read_receipt` system event, accepted from clients that predate the watermark

**Site:** `systemMessageHandler.ts`, the `event === 'read_watermark' || event === 'read_receipt'`
branch - the second name, and the `watermarkAfterReading` conversion behind it.
**Shim:** before `0db47a87` (2026-08-12) read state travelled as a LIST OF MESSAGE IDS. The app has
sent an instant ever since, and as of 2026-08-31 so does the native notification shade, which was
the last emitter of the old shape anywhere in this repo. Incoming `read_receipt` frames are still
translated: the ids we hold give the instant directly, and ids we do not hold say nothing we could
have acted on anyway.
**Why it is not just "old clients":** a `read_receipt` is a MESSAGE, so it can arrive from any peer
running any build, and history replay can hand one back long after every device has updated. The
population is not "installs older than X", it is "frames older than X", which no version gate
retires.
**Removal condition:** `minClientVersion` at or above the first release carrying the native
watermark AND no `read_receipt` observed in a history bundle for a full retention window (90 days),
because a stored frame outlives the client that wrote it. Until someone measures the second half
this entry has no date - a date here would be a guess about what is sitting in the frame table.
**Cost of keeping it:** one string comparison and one `watermarkAfterReading` call on a branch that
already runs. It is cheap; what it must not become is the reason nobody notices that the two names
mean subtly different things - ids are a SET and an instant is an ORDER, and the translation is
lossy in exactly one direction.

### No date yet - read marks on the `sentAt` clock: the stamped map, and the `at` of a `read_watermark` frame (2026-10-31)

**Site:** `readState.ts` (`readWatermarks` beside `serverReadWatermarks`, `isCoveredBy`,
`readWatermarkFrameMark`), `systemMessageHandler.ts` and `historySystemEvents.ts` (a frame with no
`serverAt`), `readWatermarkCache.ts` (the native shade), `readWatermarkFrameData` (the `at` this build
still sends).
**Shim:** since 2026-10-31 a DM or group is ordered and read on the SERVER's clock
([chat](frontend/modules/chat-conversation-list.md)).
Every mark written before, every frame from an older client, and the native shade's "mark as read"
are on the author's `sentAt` clock, and a bare number cannot say which. So they are KEPT in the
stamped map and compared against the row's `timestamp`, and a row is read when either map covers it.
In the other direction this build sends `{ at, serverAt }` with the same value: an older client reads
`at` and compares a server instant against `sentAt` - off by the delivery latency, which it already
was against its own peers' clocks.
**What it costs:** a late message whose `sentAt` is older than a STAMPED mark still reads as read, the
pre-2026-10-31 behaviour, wherever that stamped mark is the newer of a reader's two. An upgraded
reader's stamped mark stops moving (its own reads write the server map), so the residue shrinks to the
iOS shade, an Android notification posted by an older build, and older peers.
**Removal condition:** the native shade sends `serverAt` on BOTH platforms (Android does since
2026-10-31, `EXTRA_SERVER_AT`; iOS must hand the push's `createdAt` down to
`canari_native_build_read_watermark_proto` and `CanariAppendReadWatermark` - owed), the floor passes
the first release where both do, AND no frame with a bare `at` is observed in a history bundle for a full
retention window (90 days) - a frame outlives the client that wrote it, as for `read_receipt` above.
Then the stamped map is read for salons only (whose two clocks are one) and the `at` alias goes.

### No date yet - a downgrade below the server-time order: SQLite v16, IndexedDB v12, `outbox_sent` lines (2026-11-01)

**Site:** `sqlite.ts` (the v16 step and the open-time `MESSAGE_PROVISIONAL_ORDER_FILL`),
`sqliteMigrations.ts` (`MESSAGE_ORDER_MISSING_INDEX_STATEMENT`), `indexeddb.ts` (the v12 upgrade),
`outboxMirror.ts` (`id<TAB>receivedAt` lines), the native drains (`CanariFirebaseMessagingService.kt`,
`canari_push.mm`).
**What a build older than the server-time order (`1.5.4` and before) does with what this one leaves:**

- **SQLite, a v16 file opened by an older native build** (a store rollback, or a sideloaded older
  APK). It runs no migration above its own version (15), so it opens the file as it is: it recreates
  its `idx_messages_conv_time` (unconditional), reads pages on `timestamp` and ignores `order_at`,
  `order_pending` and `server_read_watermarks`. Every row it WRITES names no `order_at`, so it lands
  with none - and a row it rewrites (`INSERT OR REPLACE`) loses its key. **Back on this build** the v16
  step does not run again (`user_version` is still 16); the open-time fill re-keys those rows
  provisionally through the partial index `idx_messages_order_missing`, and the page reads derive them
  (`messagesPage.test.ts`, "a row written by an older build that opened the v16 file"); the
  `idx_messages_conv_time` it recreated is dropped again on the same open.
  **The `server_read_watermarks` residue:** the older build writes a conversation row with
  `INSERT OR REPLACE` naming no `server_read_watermarks`, so every conversation it saves comes back
  with that column NULL - the server marks of EVERY reader of it, this device's and its peers', are
  gone. Its own reads in the meantime land in the stamped map, covered by the rule above, so nothing
  it read turns unread; what is lost is the server-clock part: a peer's "seen" head falls back to
  their stamped mark (or disappears) until their next `read_watermark` frame or a history bundle
  carries the server map again, and a late message this device had read only by its server mark
  reads as unread until it reads the conversation again. Nothing repairs it on open: the values are
  not anywhere on the device to restore from.
- **IndexedDB, a v12 database opened by an older web build** (a web rollback). `indexedDB.open` with
  the older version number fails with `VersionError` - IndexedDB never opens a database below its
  version - so the older build cannot open the store at all, as with every earlier version bump. **A web
  rollback past this change is therefore not a path**: the answer is a fix forward, or the older build
  rebuilt with this upgrade's version number and its own schema. The desktop and mobile apps are not
  affected (SQLite, above).
- **`outbox_sent.ndjson` lines of the form `id<TAB>receivedAt`**, written by this build's native drain
  and read after a downgrade by an older TypeScript, which takes the whole line as the id. It matches
  no outbox entry, so the entry stays and the next foreground flush sends it again - a duplicate the
  receivers drop on `messageId` (the same cost as a missed reconciliation, `outboxMirror.ts`), and
  the sender's own row stays undated until that send answers.

**What it costs:** nothing on the way up. On a downgrade: pages on `sentAt` again (the older build's
order), one duplicate POST per background send whose line it reads, and no web rollback.
**Removal condition:** none to remove - the provisional fill on open is the steady-state answer to a
file an older build touched, and it costs one probe of an empty partial index. Revisit when the floor
passes the first build that writes `order_at` (then no supported build writes a row without it, and
the open-time fill and its index can go with a migration that drops the index).

### No date yet - the refresh COOKIE accepted from a `tauri://localhost` client

**Site:** `presentedRefreshToken()` in `apps/core-service/src/auth/auth.controller.ts` - the last
`return cookie` after the header has been found absent.
**Shim:** a client on the custom-scheme origin is expected to carry its refresh credential in
`X-Canari-Refresh` (`refresh-transport.ts`), because WKWebView drops the third-party cookie -
measured on prod 2026-08-27, `cookies=[]` on 120 consecutive refreshes from one iPhone. When that
header is absent the cookie is still read.
**Why it is not just "old iOS clients":** `tauri://localhost` is ALSO the macOS and Linux desktop
origin, and nothing has ever measured whether their engines keep the cookie. (No Linux desktop
artifact SHIPS since 2026-09-03, but the origin is a property of the engine and returns with anyone
who builds that target locally, so the shim's population is unchanged in kind.) If they do, refusing it
here would log every desktop install out on the deploy that introduced the header - so the shim is
covering an unknown population, not only an old one.
**Removal condition, and it has two halves:** (1) `minClientVersion` is at or above the first release
carrying `nativeRefreshToken.ts`, so no client on that origin predates the header; AND (2) desktop
persistence has been MEASURED on macOS and Linux - if the cookie works there, that platform keeps it
and the removal is instead a narrowing of `BODY_TRANSPORT_ORIGINS`, not a deletion. Until (2) exists
this entry deliberately has no date: a date would be a guess about a platform nobody has run.
**Cost of keeping it:** one header read and one cookie read per refresh. The hazard is not cost, it
is that a client sending neither looks identical to one sending a stale cookie, which is why the
refusal already logs the cookie names it received.

### No date yet - the two paid-form tier codes of #2667, on an embedded build that predates them

**Site:** `providerRefusalMessage` in `frontend/src/lib/associations/paymentRefusal.ts`, read by the
paid form page (`frontend/src/routes/forms/[id]/+page.svelte`); the codes come from `formTierRefusal`
(`apps/social-service/src/associations/tier-pricing.ts`).
**What an older build shows:** the APK and the IPA EMBED the frontend, so a build older than the
release carrying #2667 does not know `FORM_TIER_NOT_SOLD` (a form granting a tier whose product was
deleted) or `FORM_TIER_ALREADY_HELD` (a submitter already holding the form's tier): `providerRefusalMessage`
answers null and the form page shows the server's English `message` instead of the fr/en sentence.
The refusal itself holds on every build - no money is taken; only the wording differs. Before #2667
those builds got the shop's codes (`TIER_NOT_RANKABLE`, `PRODUCT_ALREADY_PURCHASED`) and their sentences.
**Removal condition:** none, nothing on the server humours old builds; the line is right everywhere
once `minClientVersion` covers the release carrying #2667 (both stores serving it). Do not map the
codes back to the old ones to cover the gap: those sentences were the wrong ones.

### Removed 2026-10-22 - the pre-MLS send path; the `content` column and its read arm wait for a migration

**Removed per measurement, 2026-10-22**, ahead of the 2026-11-19 date, which was conditional on
silence: `POST /mls/send` refuses a send with no `proto` (`proto_required`, 400), and the `else` arm of
`MessagingService.sendMessage` refuses too instead of fanning out over `dm_group_members`.
**The measurement that replaced the date:** `queued_message` held 0 rows with `proto` NULL and 0 with
`content` set out of 278 717, from 2026-08-21 to 2026-10-21; the live chat-delivery log held 0
`LEGACY_CONTENT_PATH` lines against 596 sends. The queue records only what was undelivered, so this
is strong rather than a census. An optional confirmation, not a blocker, is the user's one-off count
over the 30-day deploy-log archive ([backlog](backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).
**Still owed, in their own migration:** the `QueuedMessage.content` column
([`queued-message.entity.ts`](../../apps/chat-delivery-service/src/entities/queued-message.entity.ts))
and the read side, `queued.proto ?? queued.content ?? ''` in `push.controller.ts`, which logs
`LEGACY_CONTENT_ROW` at warn if a row ever carries it. Then this entry goes.

### No date yet - `kind=reel` on `feed=all` read as the CanaReels viewer list (2026-11-03)

**Site:** `resolveListFeed` in
[`apps/social-service/src/posts/list-feed.ts`](../../apps/social-service/src/posts/list-feed.ts),
called first in `PostsController.listPosts`.
**What it humours:** every installed client up to `1.6.x` asks the CanaReels viewer's list as
`GET /api/posts?kind=reel&singlePhotos=true` with NO `feed` (`buildListPostsSearchParams` drops
`feed=all`), which ran the "Mon espace" arm - filtered by spaces, so a reel the reader may see only
as an accepted follower, or through a member repost, never reached the viewer
([reels](frontend/modules/reels.md#the-canareels-entry---an-icon-beside-the-tabs-that-opens-the-viewer-user-2026-10-16),
point 3). The server reads that shape as `feed=reels`, so installed apps get the fix with the server
deploy. **Why the mapping is safe:** since `1.2.9` no tab sends `kind` - the filtered-feed mode was
deleted (reels.md point 5; `routes/posts/+page.ts` and `buildListOptions` never set it), and the
only `listPosts({ kind })` caller in the client is `reels/allReels.ts`. Production's floor is past
`1.2.9`, and dev's `1.2.7`-`1.2.8` builds predate the filter, so their only `kind=reel` was the
viewer too. A `1.2.9-alpha.2`/`.3` device still filtering its "Tout" tab would get the viewer's set
there: reels it may see, nothing more. Since 2026-11-11 the server reads `multiMedia` alone; a
pre-floor client asking `singlePhotos` alone now gets the reels only, and none unlocks under the
`1.6.6` floor.
**Why the client still sends the old shape:** a stable ships both stores BEFORE production deploys,
and `feed=reels` is refused `400` by an older server's `@IsIn` - a native build sending it would
lose the viewer for those days. So the client switches (`listAllReels`: `feed: 'reels'`, and
`ListPostsOptions.feed` learns the value) in a PR merged once BOTH estates serve `feed=reels`.
**That condition is MET** (#2990 is first in `v1.6.3`; production and dev both serve past it,
2026-11-08) and the switch is NOT made: `listAllReels` still sends `feed: 'all'`, so floor `1.6.6`
retires nothing here - the floor that matters is the first stable carrying the switch.
Measured by its line at `log` level, one per legacy request: `[LEGACY] list: kind=reel on feed=all
read as feed=reels (an installed client)`.
**Cost while it stands:** none - one comparison per list request.
**Removal** (once `minClientVersion` is the first stable sending `feed=reels` on both estates, and the
`[LEGACY]` line is silent on both): delete the `all` + `reel` branch of `resolveListFeed`, its log and
its spec cases; `kind=reel` on `all` is then "Mon espace" narrowed to reels, which no client asks.

### 2027-04-25 - a salon access rewrite with no `baseAccessRevision`

**Site:** `ChannelService.updateChannelAccess` (`ignoredDrops`) in
[`apps/social-service/src/channels/channel.service.ts`](../../apps/social-service/src/channels/channel.service.ts),
and the optional `baseAccessRevision` of `UpdateChannelAccessDto`.
**Shim:** since 2026-10-25 the settings panel sends the access revision it edited, and a stale one is
refused `409 CHANNEL_ACCESS_CHANGED` ([social-service](services/social-service.md#an-access-rewrite-names-the-revision-it-edited-2026-10-25)).
An older client sends none, and its list is the one it read when the tab opened, so it proves
nothing but the name it appended. `baselessAllowList` reads the request as the one gesture of the
`v0.18.29` panel (every client the `1.0.3` floor admits) it can be: on a salon that stays private,
Add grants its LAST element only and a write-policy save grants nothing, and nobody is ever dropped
(that panel removes through the per-member `DELETE`, unchanged); a request that flips the visibility
WITH a write policy, or goes private WITH a list, read the other visibility and is refused `409`.
**What it does not cover:** a stale TOGGLE - a panel that read private, while another admin made the
salon public and private again, can still flip it; the toggle carries nothing that tells.
**Why a date and not the floor alone:** the panel ships inside the phone apps, which update when their
store decides; six months, as for the push wording above.
**On removal** (the date, or earlier once `minClientVersion` is a build carrying the base): make
`baseAccessRevision` required (a `400` without it) and delete `baselessAllowList`. Its warn line,
`baseless rewrite (client older than the access revision)`, measures the traffic first.
**Cost of keeping it:** an old client cannot remove anyone through a PATCH - which it never did.

### 2027-02-19 - a server-composed `title` / `body` on social and form pushes

**Site:** `PushContent.legacyTitle` / `legacyBody` in
[`apps/social-service/src/push/push-content.ts`](../../apps/social-service/src/push/push-content.ts),
passed through by `PushService.notifyContent`.
**Shim:** since 2026-08-19 those pushes carry `contentKey` + `actorName` + `contentArg`, and the
device writes the sentence from its own two-language table. Clients built before that read `title`
and `body` and know nothing of the key, so both are still sent, in the wording they had - French for
the post notifications, English for the form reminders.
**Why a shim rather than a clean break:** dropping the two fields does not degrade an old client, it
BLANKS it - `data["body"] ?: ""` on Android, `content.body` left as the empty alert on iOS. Every
phone installed today would show a notification with no text, and nothing would say why.
**Why the date is six months out, not three:** an Android or iOS user updates when their store
decides to. The other entries here are protocol shims between a client and a server that deploy
together; this one waits on app installs.
**On removal:** delete the two fields from `PushContent` and its six builders, have `notifyContent`
call `notify` with empty title and body exactly as the MESSAGE push path already does, and delete
the `?: data["title"]` arms in `CanariFirebaseMessagingService.composeServerNotification`'s caller,
`NotificationService.applyServerContent` and `CanariComposeServerNotification`. All three already
log when they take that arm, so the traffic is measurable before the date rather than guessed at.
**Cost of keeping it:** two short strings per push, and a real hazard the log answers - while both
halves are sent, a key missing from a native table is invisible, because the phone silently shows
the server's wording and it looks deliberate. `nativeStrings.test.ts` is what closes that.

### 2026-11-13 - history rows with no `sender_device_id`

**Site:** `historyTypes.ts` (`HistoryStreamRow.sender_device_id?`) and the `kind === 'own-message'`
arm of the replay's catch in `frontend/src/lib/utils/chat/history.ts`.
**Shim:** the replay skips a row whose `sender_device_id` is this device before offering it to MLS. A
row written before 2026-08-15 has no such field, so it still reaches MLS and is still recognised by
its refusal - `CannotDecryptOwnMessage`, classified at the throw in `mls-core`. That arm is the shim;
the skip is the mechanism.
**Why the field and not `sender_id`:** the archive is ONE stream per group and must hold this
device's own frames, because every other member reads it. The user cannot discriminate - the same
account's other device wrote frames that are both decryptable and wanted. Only the device can.
**On removal:** delete the `ownFramesSkipped++` line in the catch, keep the classification itself,
and make `sender_device_id` non-optional in `HistoryStreamRow`.
**Cost of keeping it:** none in traffic. The old rows are still handed to MLS to be refused, which is
what happened before the field existed; the fix only stopped that from being the design.

### 2026-11-15 - `remove_reaction` as a system event

**Site:** `systemMessageHandler.ts` (live) and `historySystemEvents.ts` (replay), the
`remove_reaction` branches.
**Shim:** both branches translate the old frame into `applyReaction(..., removed = true)`, dated with
the entry's own delivery time because that frame shape carries no timestamp of its own.
**Replacement:** taking a reaction back is the SAME `ReactionMsg` that placed it, with `removed` set -
so both legs of one operation have one shape and both carry the `at` the merge orders on.
**On removal:** delete both branches, and drop `remove_reaction` from the silent-event list in
`proto_fields.rs`.
**Cost of keeping it:** a removal replayed from an old stream entry is ordered by its delivery time
rather than by the sender's clock. Only distinguishable if a placement and its removal were sent
within the same delivery, which cannot happen - the outbox serialises them.

### 2026-11-15 - `pin`/`unpin` with no `at`, and a pinned set stored as a bare array

**Site:** `systemMessageHandler.ts` (live) and `historySystemEvents.ts` (replay), the `pin`/`unpin`
branches; `mergePinEntries` and `parseStored` in `pinStore.svelte.ts`.
**Shim:** three readings of the same missing clock. An undated frame arriving LIVE is dated on
receipt - later than anything held, the right answer for a frame arriving now and the only one
available. An undated frame REPLAYED is dated by its position in the shared log
(`parseServerTimestampMs`), the best clock a replay has. A `pins` array of bare id strings - the shape
shipped for one commit on 2026-08-16, and the shape of every `canari_pins_*` entry written before it -
is read at `at: 0`, so any dated statement about the same message beats it.
**Replacement:** the frame carries `at` on both legs, exactly as a reaction's two legs do, and the
register is a last-write-wins entry per message with dated tombstones for the unpins.
**On removal:** delete the three `Number(data.at) ||` fallbacks, the `typeof raw === 'string'` arm of
`mergePinEntries`, and the `Array.isArray(parsed)` arm of `parseStored`.
**This one has a SECOND store behind it, and the date does not cover it.** The stored register
(`canari_pins_*`, per account since 2026-11-12 as `canari_pins:v1:<account>:<conversation>` - see
[the entry below](#2027-02-12---the-pin-register-stored-under-the-conversation-alone-canari_pins_conversation),
which moves the old copies without rewriting their shape) is `localStorage` on each device, which nothing on the server can reach and no retention window bounds.
The `Array.isArray` arm may only go once every device has rewritten its own entry - which happens on
the first pin change in each conversation - so on the date, delete the two frame-shape fallbacks and
re-read that arm as its own question.
**Cost of keeping it:** an undated pin loses every tie against a dated one, so a device that pinned on
an old client and a device that unpinned on a new one converge on unpinned even if the pin came
second. The user can always pin again; the reverse - a resurrected pin nobody can explain - is the
outcome the dating exists to prevent.

### 2027-02-12 - the pin register stored under the conversation alone (`canari_pins_<conversation>`)

**Site:** `takeLegacyRegister` and `legacyKey` in `pinStore.svelte.ts`.
**Shim:** builds before 2026-11-12 stored the register under the conversation id alone, so every
account of an install shared it and neither a sign-out nor the account deletion's sweep removed it.
When the signed-in account reads a conversation it holds no register for, the legacy copy is moved to
it (`ACCOUNT_KEY.conversationPins`) and the legacy key removed, with one `[PINS] legacy register ...
moved` line; a write that fails keeps the legacy key, read again and moved on the next try.
**On a shared install the FIRST account to open the conversation takes the old register**, the
other accounts there start from none: the old copy cannot say whose pins it held, since it was all
of theirs. Nothing is lost for them - every history bundle restates a conversation's pins, so the
others converge on the next bundle they receive.
**Replacement:** the per-account key, forgotten at sign-out (`forgetConversationPins`, as the nickname
registers are) and swept by the deletion with every other per-account key.
**On removal:** replace the move by a one-shot removal of every `canari_pins_*` key left (a
conversation nobody opened in three months), then delete both functions. Three months from the
change, so that a device opened even rarely has moved what it holds.
**Cost of keeping it:** one `getItem` on the first read of a conversation that has no register yet.

### 2026-11-15 - `read_receipt` naming message ids

**Site:** `systemMessageHandler.ts` (live) and `historySystemEvents.ts` (replay), the `read_receipt`
branches; and the per-message `readBy` / `readAt` still sitting inside encrypted rows written before
the change.
**Shim:** a receipt is translated into a watermark - the latest instant among the named messages THIS
DEVICE HOLDS. An id it does not hold contributes nothing, which is the only honest reading: the frame
names messages, and without one there is no instant to compare against.
**Replacement:** `read_watermark`, one monotone instant per participant merged as `max`. See
[history-reconciliation](protocols/history-reconciliation.md#read-state-becomes-a-watermark).
**On removal:** delete both branches and the `event === 'read_receipt'` half of their conditions.
Nothing else has to move - the stored `readBy`/`readAt` are already ignored on read, and the watermark
column is additive (SQLite v6).
**Cost of keeping it:** a receipt for messages this device never had reads as no read state at all,
where the sender did read something. It corrects itself on the next watermark that peer sends.

---

Removed 2026-12-21: the id-less visible notice. A notice with no `message_id` is refused rather than
given a random id (`writeNotice`, `applyReplaySystemEvent`); the one sender that never carried an id, a
silent `groupNamed` statement that changes the name shown, derives it (`groupNameNoticeId`: group,
sender, name, instant - held identically by every device and the replay).

---

## Nothing to remove - a calendar subscription saved before D40 now gets a 400 (2026-10-05)

**This is a BREAK, not a shim, and there is no code to retire later.** `GET
/api/associations/calendar/feed.ics` and the anonymous `calendar/feed` now REFUSE a read that names no
campus, formation, `associationId` or `eventId`: a 400 with code `AGENDA_SELECTION_REQUIRED`
(`assertAgendaSelected`, `associations/directory-query.ts`). The user chose this on 2026-10-05,
knowing it (user decision, D40: no per-user URL, no fallback to "everything").

- **Who is affected:** anyone who subscribed to the WHOLE agenda before this release - a calendar
  app polling the bare `feed.ics?from=..&to=..` URL, or one pasted into Google Calendar. Their
  calendar stops updating (the app shows an error or an empty calendar) until they subscribe again
  from `/calendar`, whose modal now asks for a campus and/or formation. A subscription to ONE
  association (`?associationId=`) and the one-event link (`?eventId=`) are NOT affected. Nothing is
  lost server-side. An app installed before this release embeds the old frontend, so its subscribe
  modal and PDF export keep building the bare URL until it updates (the signed-in JSON feed keeps
  answering: it is narrowed to the reader's spaces).
- **Why nothing is removed later:** the refusal IS the rule. The day nobody has a bare URL saved it
  merely stops being hit; no branch waits to be deleted.

## Nothing to remove - an UNSIGNED calendar subscription now gets a 403 (2026-10-06)

**A second BREAK in two days, and again no shim.** `feed.ics` and the anonymous `calendar/feed` now
REFUSE a `campus` / `formation` / `associationId` selection that carries no valid `sig`: a 403 with code
`AGENDA_SIGNATURE_REQUIRED` (absent) or `AGENDA_SIGNATURE_INVALID` (wrong), `associations/agenda-signature.ts`.
The user decided it on 2026-10-06 ([D40 amended](profiles-and-access.md#d40-amended---the-selection-is-signed-and-only-the-readers-own-spaces-are-signed-2026-10-06)):
a subscription is restricted to the reader's own spaces by a signed URL, and the old ones are NOT honoured.

- **Who is affected:** every calendar subscription saved from `/calendar` between the D40 release
  (selection URLs `?campus=..&formation=..`) and this one, and any association subscription saved
  before (`?associationId=..`). The calendar app shows an error or an empty calendar until the reader
  subscribes again from `/calendar` or the association's page; the modal said so until 2026-11-14
  (`calendar_subscribe_old_links_notice`, removed when the link became its holder's).
  The single-event link (`?eventId=`) is NOT affected. An installed app embeds the old frontend, so its
  modal builds unsigned links until it updates: they are refused.
- **Why nothing is removed later:** the signature IS the rule. Rotating `AGENDA_SIGNING_KEY` repeats this
  break on purpose and needs no code. Since 2026-11-14 a holder also revokes their own links alone, and
  the `sig` link itself is a dated shim (the diary entry above).

## Nothing to remove - an UNSIGNED single-event calendar link now gets a 403 (2026-11-02)

**A BREAK, not a shim.** `feed.ics?eventId=..` now needs that event's signature (`sig`, served with the
event as `icsSig`); without it, or with another one, the answer is a bodyless 403 logged
`[AGENDA_ICS_REFUSED]`. The owner decided it on 2026-11-02, with no time-based grace period
([D40 closed](profiles-and-access.md#d40-closed---no-event-is-published-to-an-anonymous-reader-2026-11-02)).

- **Who is affected:** a one-event link opened from an app build that predates the signature (it builds
  the unsigned form), or one saved before this release. The reader opens the event again in an
  updated app, which builds the signed link.
- **What to measure:** the `[AGENDA_ICS_REFUSED]` count in the social-service logs after the release;
  the day it is zero, nobody holds an old link. There is no branch to delete: the refusal is the rule.

## Nothing to remove, revisit 2027-10-13 - an UNSIGNED salon row now gets a 400 (2026-10-13)

**A BREAK, not a shim.** `POST /api/channels/:channelId/messages` refuses a row with no Graine v2
`signature`: a 400 with code `CHANNEL_SIGNATURE_REQUIRED`, logged `[CHANNEL_SIGNATURE] REFUSED` at
ERROR (`ChannelService.assertSigned`,
[channel-encryption 21.8](protocols/channel-encryption.md#218-the-server-refuses-an-unsigned-salon-row-2026-10-13)).
It became possible when `minClientVersion` reached `1.0.3` (2026-10-11), the first release that
signs every row.

- **Who is affected:** no admitted client. A build below `1.0.3` cannot unlock MLS, so it cannot
  seal a salon row at all. The only sender left is a process unlocked BEFORE the floor rose and still
  running older code: its salon send shows the generic refusal and is not retried. And a modified
  client minting v1, which is the point.
- **The constraint it adds:** the floor must never go back below `1.0.3`. §21.7 already required it.
- **Why nothing is removed later:** the refusal IS the rule. **Revisit on 2027-10-13** (365 days after
  this refusal, the retention window): every unsigned row predates it, so the count in the v1-reader
  entry above should then read 0. That is when the v1 reader, the nullable column and the optional
  DTO field go together - and if it does not read 0, the salons keeping the old rows are named, not
  the date.

## Nothing to remove - a call media frame is v2 only (2026-10-21)

**A wire BREAK, and no shim, because no production client ever placed a call.** Call media is now
sealed under one key PER DIRECTION, `exportSecret(groupId, 'mls-webrtc-media-v2', '<callId>|<sender
role>', 32)` (`frontend/src/lib/utils/callKeys.ts`), and every frame's AES-GCM additional data starts
with `canari-call-v2|<audio|video>` (`frontend/src/lib/utils/callFrameAad.ts`). Before it, both
directions shared one `mls-webrtc-media` key and audio carried no additional data
([calls](frontend/modules/calls.md#lot-1-2026-10-17---11-audio-peer-to-peer-dev-builds-only)).

- **Who is affected:** a call between a build carrying this change and one older than it - only dev
  builds and tester pre-releases, since `CALLS_COMPILED` is still `false` on production. Neither end
  decrypts the other: after 100 failed frames the newer end logs `ERROR E2E key mismatch` and shows
  the `call_e2e_key_mismatch` notice; the older end hears silence. Both phones updated cures it.
- **Why nothing is removed later:** no reader of the old frame was kept, so there is nothing to
  retire. **The constraint it adds:** the day `CALLS_COMPILED` flips, the `minClientVersion` raise the
  owner decided (both stores serving the release) is what keeps a pre-v2 tester build out of a
  production call.

## No date - `GET /api/mls/history/:groupId` answering with a bare array

**The gate does not reach this one, and the page used to claim it did.** Retiring it is not a matter
of which clients are alive: **the replacement has never shipped**. Every deployed client, 0.14
included, reads the head out of `X-History-Head`, so changing the body today breaks the current fleet
rather than an old one.

**Site:** `MessagingController.getHistory` (the body stays `Record<string, unknown>[]`, the stream
head goes in the `X-History-Head` response header) and `MlsDeliveryApi.fetchHistory` (a page whose
`head` is `undefined` walks unbounded, exactly as before).
**Replacement:** the page IS `{ rows, head }`, one shape for both routes, and the head is not
optional - a walk always knows its upper bound. The batch route already has it: its response was
always an object, so `heads` was simply an added field.
**Condition, in order and it is a chain:** ship `{ rows, head }` and a client that reads it in some
release **R**; raise `minClientVersion` past **R**; then delete.
**On removal:** return `{ rows, head }` from the GET, delete the `res.setHeader` and the
`@Res({ passthrough: true })` it needs, drop `X-History-Head` from `exposedHeaders` in `main.ts`, and
make `HistoryPage.head` required.
**Why the header needs the CORS entry, for whoever ships R:** the app runs cross-origin under Tauri
(`http://tauri.localhost`), and a response header absent from `Access-Control-Expose-Headers` is
invisible to the client reading it. Without that line the bound would have been silently missing on
mobile only - green build, green deploy, wrong behaviour.
**Cost of keeping it:** two shapes for one concept, and a head typed optional at every use site
though the server always sends one. No correctness cost: a missing head means an unbounded walk,
which is what every client did before the bound existed.

---

Retired shims are not listed here. Each one's story is in `CHANGELOG.md` at the release that removed
it - `history_bundle` with no `to` and `history_request` with no `withDigest` on 2026-08-12,
`history_bundle` with no `since` on 2026-08-17.

## Rolling production back below the bio-erasure notice (1.9.0)

A production rollback below the release that carries `reasonShown` (core migration `042`), while `1.9.x` native builds are in the stores, makes a bio erasure answer `400 BIO_ERASURE_TAKES_NO_TEXT`: the older core refuses the unknown `reasonShown` field. It fails closed - nothing is erased and no reason is shown - until production rolls forward ([the notice](moderation-and-blocking.md#the-person-is-told-of-an-erased-bio-decision-16-built-2026-12-06)).

## `GET /api/users/admin/list` removed with no shim (1.9.1, admin people S5)

The unpaged admin list was replaced by the keyset page `GET /api/users/admin/people` ([core-service](services/core-service.md)). An installed build up to `1.9.0` still calls `admin/list`, so its `/admin/people` screen answers 404 and shows its error state. Decision: **no shim** - the screen is for global administrators only (a handful of accounts that update with the app), the old route returned every account in one body, which is what the paging exists to stop, and nothing else calls it. Nothing to retire later: the entry only records why an old admin build shows an error until it is updated.

## Poster layout and carte sent as text when over the leaf budget (removal condition)

`updatePosterProject` and `publishPosterProject` (`associations/api.ts`) send the plain `layout` / `carte` object when the body fits the edge WAF's leaf budget, and `layoutText` / a carte string only above it ([json-body-leaf-budget](frontend/json-body-leaf-budget.md)). The object-first order exists because a stable reaches the stores before production deploys: an older social service ignores `layoutText` (the save is lost silently) and answers 400 to a carte text. **Removal:** when the social service that reads `layoutText` and the carte text has been in production for a full stable cycle and the store floor is at or above the first build carrying the client change ([the floor rule](#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)), the object-first branch and `fitsLeafBudget` may go and the client may always send text. Until then both shapes stay.

## Packed request bodies when over the leaf budget (removal condition)

`packWhenOverBudget` (`frontend/src/lib/utils/jsonLeafBudget.ts`) sends a JSON body as the one-leaf envelope `{ "packedJson": "<body text>" }` only when the body exceeds the edge WAF's leaf budget; `unpackJsonBody` in social-service and chat-delivery unwraps it ([json-body-leaf-budget](frontend/json-body-leaf-budget.md#the-packed-envelope)). The plain body is kept whenever it fits, because a stable reaches the stores before production deploys and a server without the middleware answers 400 to the envelope (such a body was refused by the edge with a 403 before, so no body that worked stops working). - **What.** The dual shape of `packWhenOverBudget`: a build before the one carrying it sends an over-budget body plain, which the edge refuses with a 403 as before; a build carrying it packs above the budget. The envelope itself, its allowlist (`packed-routes.ts`) and its caps stay: they are the mechanism, not a shim.

- **Removal condition.** `minClientVersion` on both estates passes the stable carrying `packWhenOverBudget`, and no sooner than 2027-02-01. Then delete the "a server without the middleware answers 400" caveat from this section and the wiki page, and fold the four `over` reasons of the `request-body-leaves.baseline.json` files that name the envelope into plain "carried by the envelope" wording.
- **Measured by.** The `[PACKED] ... refused` warn lines (a refusal means a client packed a body the server does not accept) stay at zero in the social-service and chat-delivery logs for 30 days.

### A community read by its slug, for builds before 2026-12-23 (floor past the stable carrying #5222)

**Site:** `GET /api/channels/workspaces/by-slug/:slug` (`channels.controller.ts`). Sealed names E2d
(#5222) made the client read a community by its id; builds before it still ask by slug.
**Removal condition:** `minClientVersion` at or above the first stable carrying #5222, raised once BOTH
stores serve it; then delete the route and its method, with its specs, and this entry.
