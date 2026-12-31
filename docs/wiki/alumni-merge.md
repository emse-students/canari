# The Alumni duplicate merge (D48, D51-D59)

**Purpose.** An Alumni-created account (`alumni-<af_id>`) that duplicates a real CAS account is merged
into it: Canari MARKS, MiConnect MERGES at the duplicate's next Alumni sign-in, then every site that
holds an account under the duplicate's subject transfers or erases it. Not covered: the link itself
([alumni link](miconnect-alumni-link.md)).

## Where it lives

| Piece | Where |
| --- | --- |
| Admin page, service | `/admin/alumni-duplicates`; core-service `AlumniMergeService` (`listDuplicates`, `merge`, `complete`, `flagNewAccount`, `eligibleTargets`, `provenMerged`), `alumni-merge-hook.controller.ts` |
| MiConnect policy, push | `30-sources.yaml` `miconnect-alumni-merge-or-refuse`; `85-alumni-merge-push.yaml`; `miconnect-alumni-account-created-emit` |
| Trace | migrations core `028`, `029`, `030`; entity `AlumniMerge`; tables `alumni_merges`, `alumni_merge_site_jobs` |
| Sites | `POST <site>/api/internal/alumni-merge`; verifier `libs/handoff/alumni-merge-verify.ts`, vendored per site (`ALUMNI_MERGE_VENDORED`, compared by `shape.mjs`) |
| Shared contract | `libs/contracts/alumni-merge-reason.json` |

## How it works today

1. **The list.** `GET /users/admin/alumni-duplicates` lists every Alumni-created account that has a
   candidate and is not in an open merge, name-and-promo matches first with their targets (accents, case,
   hyphens, spaces folded: the CAS and Alumnforce spell a person differently; an account matching nobody
   is no duplicate and is not listed). Shown beside each: e-mail, `af_id`, asserted name, last sign-in,
   whether it ever signed in to Canari. Production only, like every editor call.
2. **"Rattacher" MARKS** (`POST /users/admin/alumni-duplicates/:uuid/merge {targetUuid, reason?}`, global
   admin). It re-reads both accounts (`userByUuid` refuses an answer that is not zero or ONE account with
   that uuid), refuses outside the ALLOWLIST, writes the trace row REQUESTED (`INSERT ... ON CONFLICT DO
   NOTHING RETURNING id`; no row inserted means a lost race, `ALUMNI_MERGE_IN_PROGRESS`), writes the mark
   at MiConnect through its write flow (merged by MiConnect under the account's row lock), then turns the
   row MARKED. A call on an open row into the same target resumes (the mark is idempotent, the row keeps
   its mode and reason; an `auto` row whose target is no longer the unique match is refused). A resume by
   another admin writes that admin onto the row.
3. **MiConnect MERGES** at the duplicate's next Alumni sign-in: `miconnect-alumni-merge-or-refuse` (order 1
   of `miconnect-alumni-authentication`) re-checks the mark under a row lock, moves the Alumni connection
   onto the target and deletes the duplicate in ONE transaction, switching the plan's pending user so the
   person lands signed in as the TARGET. Only authentik can move the link (its API serves a connection's
   `user` read-only, and while the duplicate holds the identity a link attempt from the real account signs
   the person INTO the duplicate). A mark that does not hold changes nothing, keeps the mark, logs at error
   `[ALUMNI_MERGE]` and shows a deny page; an ORPHAN mark (target deleted) is cleared under the lock, logged
   at warning, and the sign-in is an ordinary one.
4. **The push completes it (D54).** A Notification Rule passes the `custom_alumni_merge` Event and nothing else
   (`send_once`) to `POST /api/hooks/miconnect/alumni-merge` with `{duplicateUuid, targetUuid, mergeId}` and
   a shared secret (`MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET`, compared in constant time, read from the
   WORKER's `os.environ` and raising when unset). Canari re-reads MiConnect and runs the SAME idempotent
   `complete` only if the duplicate is GONE and the target holds the Alumni link whose identifier is the
   duplicate's `af_id` (`provenMerged`, the ONE "merged" predicate; never `markedAt`). Anything else is a
   `409 ALUMNI_MERGE_NOT_MERGED`, nothing written, logged at error; an unknown or closed row is
   `200 {already: true}`. The edge routes it as its own `location =`, 4k body, `limit_req` zone
   `miconnect_hook`, trust headers stripped, no `auth_request`; the secret is checked before the body is
   read and an unset secret refuses everything.
5. **The reconciler (D54).** `GET /users/admin/alumni-merges` (the open merges) still calls `complete`; a row it
   completes logs `[ALUMNI_MERGE] completed by the reconciler, not the push`, so a dead push is seen the
   first time an admin opens the page. It is a GET that may request an erasure, kept because every write is
   idempotent and gated on MiConnect's state. The target's Canari sign-in does NOT run it (it would race
   the push).
6. **The sites (D54).** `complete` writes, in the transaction that closes the row, one job per site
   (`sky`, `migallery`, `le-cercle`, derived from `ECOSYSTEM_SITES`) in `alumni_merge_site_jobs`. The
   worker is the account-erasure queue's runner, `src/common/durable-queue.ts` (`FOR UPDATE SKIP LOCKED`,
   backoff, daily report). Each call is a 60-second ES256 token Canari signs with its handoff key
   (`typ: canari-merge+jwt`, audience the site, claims `mode` REQUIRED `transfer` or `erase`, `dup`,
   `target` (transfer only), each subject at most 128 characters `ALUMNI_MERGE_SUBJECT_MAX_LENGTH`, `jti` =
   job id). Answers, classified on status and a typed field, never prose: `2xx` with an outcome its KIND may
   answer (`OUTCOMES_OF`: erase `absent|erased`; transfer `absent|transferred|merged`; else
   `SITE_ANSWER_MALFORMED` at ERROR, retried); `409` typed means `blocked` (no retry, ERROR); `401
   {outcome}` is a refused token, ERROR on every attempt, asked hourly so a rotation heals it; `404
   route_missing` or `503 not_configured` means the site is not ready, so the job waits UNREADY, asked daily,
   one daily warning per site and answer, never accused as overdue; anything else retries with backoff.
   The daily report names every job pending over 24 h and every blocked one; a closed merge with NO job is
   an anomaly (`NO JOBS merge=<id>`, ERROR, `jobless=N`). The admin page shows each closed merge's three
   site states.
7. **What a site does (D53).** The allowlist is these tables and nothing else; a test per site enumerates
   the schema and fails on a table that names a user and is in neither list.
   - **Sky**: no record -> `absent`; target has none -> the duplicate's record takes the target's sub
     (`auth_sub := target`), its sessions deleted: `transferred`; target has one -> `mergePeople` (relations
     AND `associations` moved), `merge_log` with the reserved actor `alumni-merge`: `merged`. `pending_links`
     and `handoff_redemptions` naming the duplicate's sub are deleted in the same transaction.
   - **MiGallery**: no row -> `absent`; else the target row is created if missing (name and promo copied),
     then favourites (`INSERT OR IGNORE`), photo-access grants on both sides (a grant to oneself dropped),
     per-user album grants, `locale` when the target has none, and the face link with ALL its face rows when
     the target has none (the enrolment and its consent move TOGETHER, the consent keeping its date, terms
     version and `source`); when both have a face link the target's stays and the duplicate's is erased. Then
     `deleteUserAccount(duplicate)`: `transferred`.
   - **Le Cercle**: no row -> `absent`; the target has no row -> the duplicate's row is RENAMED to the
     target's subject (`ON UPDATE CASCADE`; `till_requests` by hand, no foreign key): `transferred`; the
     target has a row -> the balance and membership move through a PAIR of `transfer` ledger lines, each
     naming the other, then the duplicate is closed by `deleteOwnAccount`: `merged`; a target who closed
     their account -> `409 ALUMNI_MERGE_TARGET_CLOSED`, the job BLOCKED and said at ERROR until a human settles it.
   - **Portail-etu**: no package, it keeps no account.
   - **What never moves: a privilege.** A role (`admin`, `mitviste`, `cercleux`) belongs to the account it
     was granted to; it is dropped (and logged) when the target already has an account.
8. **Canari's own duplicate account is ERASED, not transferred** (D52), through
   `AccountErasureService.requestErasure`, the ONE erasure path ([account-erasure](account-erasure.md)), when
   the open-merges list sees the duplicate gone from MiConnect (`complete`: the erasure requested, then the
   row closed, so a crash between requests it again). **One thing of Canari's follows the target: a Le Cercle
   top-up still owed** (`pending`, `parked`, `failed`) is re-pointed from the duplicate's Canari id to the
   TARGET'S SUBJECT inside social-service's erasure transaction, just before `webhook_deliveries.userId` is
   anonymised; `complete` names the target as the erasure's `successorId` (migration 034). The subject is the
   row's captured one, else the push's, else read from MiConnect; one unknown throws and leaves the row open.
   Social echoes the successor it applied and core fails the job at error when none is read back. Only the
   recipient changes; a `delivered` row is anonymised as before.
9. **The subjects (D54)** are captured at the mark (the duplicate's `uid` is gone once its pk is deleted):
   `merge` reads both `uid` while they exist and stores `duplicateSubject`, `targetSubject`; `listOpenMerges`
   backfills an open row with none; the push names both and the row's own wins (a differing push is said at
   error); with neither, an invariant broke: ERROR, no job written. The subject is the same on every site
   (`sub_mode: hashed_user_id`, `50-providers.yaml`), so the sites find the duplicate by it alone.
10. **A new Alumni account is pushed (D59).** `miconnect-alumni-account-created-emit` (bound to the login stage
    of the enrolment flow, which only a person with no account runs) records an Event
    `custom_alumni_account_created` with the new uuid only; a rule sends it once through a webhook to
    `POST /api/hooks/miconnect/alumni-account-created`. Canari re-reads MiConnect and runs
    `flagNewAccount(uuid, 'push')`: the SAME eligibility as at its own sign-in (Alumni-created, links exactly
    [alumni], a candidate) and the SAME once-per-duplicate `announcedAt`, so a replay tells nobody twice. The
    page reading is the WITNESS of a lost push and NEVER announces (a page read sends no push): a duplicate
    only it flags is flagged without a notice and logged at warning. Production's MiConnect pushes to
    production Canari only; the dev estate flags nothing.

## Rules in force

- **D48** The merge moves the link and DELETES the duplicate, whatever it holds: the owner chose deletion
  over deactivation knowingly, against principle 2 ([principes](../principes.md)), so the confirmation names
  what the duplicate holds first (`GET .../:uuid/holdings`: personal posts, memberships, communities, form
  submissions in social-service, conversations in chat-delivery via `GET internal/users/:id/holdings`;
  counts only; messages are end-to-end encrypted and not counted; a service that does not answer refuses the
  reading, `ALUMNI_MERGE_HOLDINGS_UNAVAILABLE`, no confirmation on a partial count). Nothing is erased at the
  mark; the duplicate's Canari account is erased after the merge, never before.
- **D51 The merge is never automatic and the admin verifies.** MiConnect moves nothing unless the target
  ALSO holds a CAS link (`cas-emse`) and its name equals the name Alumnforce asserts AT THIS SIGN-IN (never
  the name stored on the duplicate), folded by ONE rule (`normalizeName` in core, `folded` in the policy:
  ligatures spelled out, accents, case, typographic apostrophe, hyphens/dots/apostrophes/spaces to one
  space). The School login is NOT always `prenom.nom`, so it is no anchor. The duplicate must still carry the
  mark the sign-in began with. Every merge is journalled as the Event `custom_alumni_merge`; every refusal as
  `custom_alumni_merge_refused` with reasons (`name_mismatch`, `mark_changed`, ...).
- **Allowlist (checked by Canari AND again by the policy).** The duplicate's username starts with `alumni-`
  and its links are exactly `['alumni']` (`ALUMNI_MERGE_NOT_DUPLICATE`; no link does not qualify); the target
  is active, a person, not a superuser, not `alumni-`, holds a CAS link and NO Alumni link, is not the
  duplicate, and is the ONLY name-and-promo match for an `auto` merge (`ALUMNI_MERGE_NO_MATCH`); no other
  open merge names that target (`ALUMNI_MERGE_TARGET_BUSY`, enforced by a transaction-scoped advisory lock
  on the target's uuid plus a check of the open rows, not a unique index, which would fail a migration on
  data that already broke the rule). `eligibleTargets` refuses a uuid that is not such a duplicate, since it
  discloses e-mails and last sign-ins (register M1).
- **D55 The manual merge: the admin decides identity, with a written reason.** "Rattacher a un autre compte"
  (`AlumniManualMerge.svelte`) searches MiConnect accounts and lists only ELIGIBLE targets; the admin writes a
  reason (required, 20 to 1000 code points after trimming on both sides, `libs/contracts/alumni-merge-reason.json`;
  `ALUMNI_MERGE_REASON_REQUIRED`). `mode` is `auto` when the target is the unique name-and-promo match,
  `manual` otherwise. The reason lives on the row (`reason`, `mode`), is shown on open and closed merges,
  erased with the row (M1) and NEVER goes to MiConnect. The mark grows to seven keys
  (`alumni_merge_into`, `_marked_by`, `_marked_at`, `_mode`, `_id`, and for manual `_seen_alumni_name`,
  `_seen_target_name`; the names are `MERGE_MARK`, a contract with the policy; a mark with no mode is `auto`).
  For `manual` the name rule is two comparisons through the same `miconnect-alumni-names-agree` policy:
  asserted name equals the Alumni name the admin saw (`alumni_name_changed`) and the target's name today
  equals the name the admin saw (`target_changed`); a manual mark missing a name or its id is
  `manual_mark_incomplete`, an unknown mode `mark_mode_unknown`. What the admin verified is exactly what is
  merged, or nothing is.
- **D56 The wait has no limit, and it hides the duplicate.** A marked merge waits for the next Alumni sign-in
  as long as it takes, listed open with "Annuler" (`POST .../:uuid/cancel`: mark removed at MiConnect, row
  CANCELLED, nothing lost; refused `ALUMNI_MERGE_ALREADY_MERGED` once merged). From REQUESTED until closed the
  duplicate's Canari account is in NO person picker or user search: `UsersService.search` and `directory`
  add `applyMergingDuplicateVisibility` (`NOT EXISTS` an open `alumni_merges` row whose `duplicateUuid` is the
  user's `miconnectUuid`); a cancel brings it back. `GET /users/batch` is not a picker and keeps resolving the
  id (it names an open merge's duplicate, `UsersService.mergingDuplicateIds`). The roster-fed mention list
  keeps each member's earliest cursus entry and a `merging` flag (`utils/users/rosterIdentity.ts`) and leaves
  a merging duplicate out. **Homonyms are told apart**: search answers carry the earliest promo and
  formation (`UserSearchRow`, `earliestCursus`), and ONE function `distinguishHomonyms`
  (`frontend/src/lib/utils/users/`, rendered by `UserAutocomplete.svelte` and `MentionDropdown.svelte`) adds
  the promo, or the formation when promos are equal, to every row whose folded name another shown row
  shares; two rows still identical are logged at warning (`[PICKER] homonyms with nothing to tell apart`,
  a count, never a name), once per set of twins. Charter principle 7.
- **D57 The merge's Event survives the duplicate.** The Event is built WITHOUT `Event.from_http` (which sets
  its user to the plan's pending user, the duplicate, whose deletion fires `event_user_pre_delete_cleanup`
  and, `gdpr_compliance` being on, deletes every Event of that user): its user is the TARGET, the client
  address comes from `ClientIPMiddleware.get_client_ip`, the context adds `duplicate_uuid`, `target_uuid`,
  `mode`, `merge_id`, and it is saved ONCE, run by `transaction.on_commit`, because saving the Event is what
  dispatches the push, which must never announce a merge that rolls back. `gdpr_compliance` stays on. A
  refusal's Event keeps `from_http` (nothing is deleted).
- **The hook is edge-constrained** (`Dockerfile.frontend`): `POST /api/hooks/miconnect/alumni-merge` and `/alumni-account-created` are each their own `location =` with `client_max_body_size 4k`, `limit_req` zone `miconnect_hook` (1 r/s, burst 20 per client address), every trust header stripped and no `auth_request`, because the caller is MiConnect with a shared secret, never a session.
- **D58 What would make it wrong is reported**, each naming the merge id and the site, never a name: a push
  Canari refuses (error), a completion by the reconciler (warning), a job pending over 24 h or blocked (daily
  report, error), a homonym pair with nothing to tell apart (warning).
- **The trace (D54)** (migrations 028, 029): a row is OPEN while `completedAt` is null (028's partial unique
  index); a cancel sets `cancelledAt` AND `completedAt`, so the four states (REQUESTED, MARKED, COMPLETED,
  CANCELLED) live under one predicate and 029 only ADDS columns (`markedAt`, `cancelledAt`, `cancelledBy`)
  and an index on `targetUuid`, so old code and new schema coexist during a rolling deploy. A person's
  erasure deletes the CLOSED merges made INTO their account (found by Canari id or MiConnect uuid) and keeps
  an OPEN one with the target blanked (`[deleted]`); the acting admin's erasure blanks `actorId`
  (`CORE_ERASURE_STATEMENTS`, [register](compliance/register-of-processing.md) M1).
- **The target erased before its sites answered (D54)**: NOTHING CASCADES to a job. Each job carries the subjects
  it needs and never reads its merge row; the target's erasure deletes the jobs a site already settled and
  turns every job still owed into an `erase` of the duplicate's account (target subject blanked) before it
  deletes the merge row (foreign key `ON DELETE SET NULL`). The erasure first LOCKS the target's merge rows
  and the close reads the target from its own `UPDATE ... RETURNING`, so neither order leaves a transfer onto
  an erased person. Canari's erasure does not reach the target's OWN accounts on the sibling sites: each
  site erases those under its own rules. A done `erase` whose merge row is gone deletes its own row. The race
  "the target's erasure turned the transfer into an erase under the call" is said at info and records nothing
  (plus ONE WARN naming the site and job when the transfer had landed); every write that settles an attempt
  names the job's kind as claimed and checks it wrote one row; a job gone or completed under its lease is a
  broken invariant at ERROR.
- A row still REQUESTED an hour after it was written is logged at error (`[ALUMNI_MERGE] interrupted`); a
  marked row waiting is not an error.
- The editor role has no `delete_user`: the merge is authentik's own at sign-in.

## Open

A send attempt that read a Le Cercle top-up row BEFORE the move sends the duplicate's id once; whether the
credit then reaches the target depends on Le Cercle's transfer and its order against that credit. Not proven
safe; tracked in
[the open races entry](backlog.d/backups-retention-and-gdpr.md#p2---erasure-of-owed-le-cercle-top-ups-one-window-still-open)
(the erasure call in flight when the target's own erasure commits is closed, [account-erasure](account-erasure.md)). The Sky,
MiGallery and Le Cercle halves are entries of
[the alumni merge backlog](backlog.d/alumni-merge-sso-window-and-notices.md).

## How to verify

Core-service `alumni-merge*.spec.ts` (including `picker-merging-duplicate.integration.spec.ts` on
PostgreSQL), `libs/handoff` tests (the verifier signs with core-service's own sender),
`test-enrollment-flow.py` step M (the merge and its Event, a hyphenated name, eleven refusals each
journalled, a mark changed during the sign-in, the orphan, a fault inside the policy's atomic block leaving
the duplicate standing with no Event and no push, the push DELIVERED synchronously to a loopback stub) and
`test-profile-editor.py`. An unreadable merge is found by the daily report.

## See also

[Alumni link](miconnect-alumni-link.md), [account-erasure](account-erasure.md),
[authentik-alumni-and-gates](infrastructure/authentik-alumni-and-gates.md#the-alumni-sso-as-built).
