## P2 - Alumni: merge across the sites, SSO window, duplicate notices and directory

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The Alumni duplicate admin notice, owed on both phones (a reading for 1.8.3; owner, 2026-11-26)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built: the Alumni duplicates are the fourth admin queue
([admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)): a push
("Doublon Alumni à rattacher", no name) and a bell row to every global admin ONCE when an account an
Alumni sign-in created has an existing account an admin can attach it to (a search by its name finds an eligible one, homonyms included: the lead's reading of D55, [decisions](../decisions/owner-decisions-of-2026-11-27.md)), a live count on the Administration entry and on the
`/admin/alumni-duplicates` row, the item staying counted (as an open merge) until the merge closes, however long the duplicate takes to sign in again ([decision](../decisions/2026-12-09/alumni-admin-page-shows-only-duplicates.md)).
The native side (`social_admin_alumni_duplicate` on Android and iOS, the `admin-alumni-duplicates`
deep-link host) is NOT compiled by the gates that ran here: a `1.8.3` pre-release is what compiles it.

The reading that closes it is a LEAD reading, on dev, on a pre-release that carries the native side, the Mi 9T and the iPhone 12 each signed in as a test admin account: seed ONE `alumni_duplicate_flags` row on dev (a reversible dev write), then:

1. Each admin phone rings ONE push reading "Doublon Alumni à rattacher", no name, on the `social_admin_alumni_duplicate` channel; its tap opens `/admin/alumni-duplicates` (the `admin-alumni-duplicates` deep link); the bell shows the row; the dashboard tab, the Administration row and the queue row show the count.
2. One admin marks it for a merge: the other phone's count does not move (the open merge counts), the bell row is gone at its next load, and the page lists it under the open merges. Cancelling the mark drops it back to a waiting duplicate (same count) and rings NO new push.
3. Opening the page again never rings a second push for the same duplicate.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken.** The signed-in account is not an admin (`mayOpenAdmin:false`), so it cannot receive the duplicate admin notice; it needs a test admin account on the phone and one seeded flag row on dev.

### P2 - Read the Alumni account-created push once its blueprint is applied


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

The new-account push of [D59](../profiles-and-access.md) changes a MiConnect blueprint
(`85-alumni-merge-push.yaml`, the enrolment login stage), which only a deploy of the MiConnect stack
applies, and its policy and webhook have never run against a real authentik. Unit tests prove Canari's
half; this reading proves MiConnect's.

**What the lead must observe, after the pre-release that carries it has deployed the blueprint to the
test stack and `infrastructure/authentik/test-enrollment-flow.py` is green (it now asserts the rule,
the transport and the shared headers mapping):**

1. Create a NEW Alumni enrolment on the test stack (an Alumni sign-in with an identity no account
   holds, whose name matches a CAS-side account). authentik records one Event
   `custom_alumni_account_created` and the transport POSTs `accountUuid` to Canari's hook.
2. Canari's core-service log shows `account-created push received` then the queue's `duplicate ...
   flagged` and `telling the admins of 1 new duplicate(s)`, and a global admin's phone receives the
   "Doublon Alumni a rattacher" push WITHOUT opening `/admin/alumni-duplicates`.
3. Replay the same webhook (or sign in again): no second push, outcome `known`.
4. An Alumni account with no matching CAS account: outcome `skipped`, no push.
5. Open the admin page afterwards: NO `found by the page reading, not flagged at creation` warning,
   and opening it sends NO push in any case (a page read never announces).
6. Make Canari's hook answer 503 once (core-service down for the first delivery): authentik
   re-delivers (read its worker log and the transport's retry count; the retry on a non-2xx is
   remembered, not verified) and the second delivery flags and announces ONCE. If authentik does NOT
   retry, say so here: the owed notice then waits for the next event, and the durable alternative
   is a bounded Canari-side outbox, not a poll.

Delete this entry once read.

### P2 - The Alumni merge, Canari and MiConnect sides: deployed, the pre-1.8.3 merge repaired, and read


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built in `1.8.3` (D54, D55, D57): specs and as-built in
[profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183).

What is still owed, and by whom:

- **The secret, by the lead**: `MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET`, ONE value, set as the GitHub
  production secret (core-service) and in the MiConnect stack's `.env` (the worker reads it), then the
  worker recreated ([MIGRATION](../../../infrastructure/MIGRATION.md)). Until both hold it, every push
  is refused (401, at error) and the page's reconciler completes the merges, at warning.
- **The one-off repair, by the lead**: the TWO merges completed before `1.8.3` (both 2026-11-26; the
  second was missed by the first reading, found 2026-12-03 from the admin page's warning) have no
  subject left in MiConnect; their three site jobs each are written once, by hand, from the subjects
  the private operations notes recovered (both now proven there), under
  [the four conditions](../decisions/owner-decisions-of-2026-11-18.md). Until then the daily report
  says `jobless=2` at error ([profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183)).
- **The backfill, by the lead, right after the deploy**: open `/admin/alumni-duplicates` once. The
  merge still waiting from 2026-11-26 has no subject on its row, and its reading stores both while
  the duplicate exists; if the person signs in first, the push carries both subjects and the row
  takes them from it.
- **The reading, in production, by the lead** (dev and production share ONE MiConnect and dev holds
  no editor token, so no merge can be read on dev): at the next Alumni sign-in of a marked duplicate -
  the merge still waiting from 2026-11-26 is one, its pre-1.8.3 mark read as `auto` - ONE
  `custom_alumni_merge` Event whose user is the target, and the row closed `completedBy = push` with
  no reconciler warning in core-service's log. A manual merge is read on the admin page (the search,
  the reason counter, the mode and reason on the open merge). The site jobs stay UNREADY (404) until
  the [Sky](alumni-merge-sso-window-and-notices.md#p2---sky-an-alumni-duplicates-account-is-transferred-to-the-real-account-then-erased),
  [MiGallery](alumni-merge-sso-window-and-notices.md#p2---migallery-an-alumni-duplicates-account-is-transferred-to-the-real-account-then-erased) and
  [Le Cercle](alumni-merge-sso-window-and-notices.md#p2---le-cercle-an-alumni-duplicates-account-is-transferred-to-the-real-account-then-erased) endpoints ship, asked
  again daily; the daily report says ONE warning per such site with its count, never an overdue error.
  The three sibling endpoints are merged (Sky #195 and MiGallery #487 on 2026-11-29, Le Cercle !45 on its main) and Sky and MiGallery are deployed; the site jobs turn from UNREADY to done at the next daily `[ALUMNI_MERGE_SITE]` call (see the three site entries).

### P2 - Le Cercle: an Alumni duplicate's account is transferred to the real account, then erased


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._
_2026-11-29: moved to 1.8.5 - built on a merge request the owner merges, not yet merged._

Merged on Le Cercle's `main` (!45). Owed: confirm the deploy (a backup first as for any migration, migration 10 `ledger_transfer`), then the reading, by the lead: the site's next `[ALUMNI_MERGE_SITE]` call turns its job from UNREADY to done. Two P3 follow-ups of the 2026-11-29 review remain: (1) the early `202` for a parked top-up delays one whose apply failed at the sign-in to the NEXT sign-in; (2) in `erase` mode with an old parked row, the early `202` should be skipped when the row is still filed under the re-sent subject and that account is closed. Then `bun run db:check` agrees the balances with the ledger. Canari's side of the same money path is [its own entry, closed by a production reading](../device-readings-1-10-1-prod.md).

Code in the Le Cercle repository; the entry lives here by the ecosystem convention. The design is
D52-D54 in [profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183).
Measured 2026-11-26: neither duplicate of the day signed in; both persons exist only as unclaimed
legacy accounts with a balance, which the FIRST account of that name and promo to sign in claims -
so a duplicate that signs in first takes it, and this transfer is what gives it back.

What it builds: `POST /api/internal/alumni-merge`, the `canari-merge+jwt` verified by the vendored
verifier (audience `le-cercle`, the `ECOSYSTEM_SITES` id), then ONE transaction: no row -> `absent`; the target has no row -> the
duplicate's row renamed to the target's subject (as `migrateFromLegacyUser` does; `till_requests`
updated by hand), sessions deleted -> `transferred`. **Both rows exist -> a pair of `transfer` ledger
lines** (the owner's decision of 2026-11-26, [item 7](../decisions/owner-decisions-of-2026-11-26-alumni.md)):
one out of the duplicate and one into the target, each naming the other, carrying the balance; the
membership moves with them; then `deleteOwnAccount` closes the duplicate, whose balance is already
zero, so no `cashout` is written -> `merged`. `transfer` is a new ledger type, so a schema migration
here (the `ledger.type` CHECK rebuilt, a column naming the paired line), which ships WITH the
endpoint, so the both-rows case has no interim refusal. A target who closed their own account here
answers `409 { code: 'ALUMNI_MERGE_TARGET_CLOSED' }` and changes nothing: Canari blocks the job,
logs it at ERROR and names it with its code in every daily report.

The tests that prove it: the rename carries the ledger, sessions and bartender rows and
`till_requests`; the both-rows case writes exactly two `transfer` lines naming each other, the two
balance columns and the ledger agree afterwards, the membership is on the target, the duplicate is
closed with no `cashout`; the migration upgrades a database holding every existing line type
unchanged; a closed target answers 409 `ALUMNI_MERGE_TARGET_CLOSED` and writes nothing; a replay is
`absent`; the token's refusals.

**The `erase` mode and the shared verifier** (the review of 2026-11-27, [the target erased before its sites answered](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183)):
the token is verified by Canari's `libs/handoff/alumni-merge-verify.ts`, copied byte-identically
beside the site's `handoff-verify.ts` (a site-local verifier is replaced by it). Its `mode` claim is
`transfer` (`target` REQUIRED; `mode` itself is REQUIRED, a token without it is refused `invalid`) or `erase` - the merge's target was erased in
Canari before this site answered, so `target` is ABSENT and a token carrying one is refused. On an
`erase` the site erases the duplicate's account under `dup` as any account deletion does, in one
transaction, and answers `{ outcome: 'erased' }`, or `absent` when it holds none; it never transfers.
The answers Canari classifies, on the status and a typed body field: a refused token
`401 { outcome: <class> }`; untrusted configuration `503 { outcome: 'not_configured' }` (asked again
daily); Canari's keys unreachable `503 { outcome: 'keys_unavailable' }`; never a `404` once the path is
served. The tests: an `erase` erases and answers `erased`, a replay `absent`; an erase naming a target
and a transfer without one refused.

### P2 - MiGallery: an Alumni duplicate's account is transferred to the real account, then erased


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._
_2026-11-29: moved to 1.8.5 - built in a draft pull request, not yet reviewed or merged._

Merged 2026-11-29 (Sky #195 / MiGallery #487) and deployed (Sky v1.5.0, 2026-12-03; MiGallery v2.34.0, 2026-12-06). Owed, by the lead: the site's next `[ALUMNI_MERGE_SITE]` call from core-service turns its job from UNREADY to done (`outcome` on the admin page's site state) and the site's own log carries `[ALUMNI_MERGE]` with the job id and subject prefixes only. Until then Canari's jobs for it stay UNREADY (404), asked again daily, and nothing is lost.

**After the adversarial review of 2026-11-29**, the duplicate's enrolment is erased, not moved
(`target_kept`, still answered `transferred`), in two cases:

- **The most recent expressed will wins** (the lead's decision of 2026-11-29; charter
  [principle 1](../../principes.md): each datum kept can be erased at the
  person's word). When the target holds a face consent WITHDRAWN at or after the duplicate's latest
  `selfie` consent, the person said no on their real account after enrolling on the duplicate;
  moving the enrolment would re-enrol them against it. Both edges fall on the privacy-safe side: a
  tie goes to the withdrawal, and only a consent the person gave themselves (`selfie`) can outrank
  their own withdrawal - an `admin` consent (an administrator linked the face) or a `legacy` one
  (its date is the backfill's) never does. A withdrawal strictly OLDER than the duplicate's latest
  selfie consent is overridden by it, and the enrolment moves.
- **The target holds ANY face row**, the leftovers of a selection pass included
  (`face_reference_selection`, `face_match_ledger`, `face_avatar_ledger`, `face_rematch_pending`),
  which would otherwise collide with the moved rows and answer 500 on every retry.

The grants the duplicate GAVE (on its own face photos) move only with its face, and are erased with
it otherwise. Every erasure of face data, account deletion included, owes its crop directory in its
transaction (`face_crop_erasures`), so a crash after the commit is finished by the next erasure
pass. The tests: both consent orders, the tie, an `admin` and a `legacy` consent against a withdrawal, each leftover table, the grants, the crash path, an erase
against an admin duplicate, and the route file itself.
The 2026-11-26 duplicate holding a face enrolment is the first real transfer to read: afterwards the
real account holds the enrolment and its consent, and the duplicate's row is gone.

Code in the MiGallery repository; the entry lives here by the ecosystem convention. The design is
D52-D54 in [profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183).
**Measured 2026-11-26: both duplicates of the day signed in to MiGallery** - one left an empty account,
orphaned since its merge; the other holds a face enrolment while the real account has no MiGallery
account (counts only; the rest is in the private operations notes).

What it builds: `POST /api/internal/alumni-merge`, the `canari-merge+jwt` verified by the vendored
verifier (audience `migallery`), then ONE `inTransaction`: no row -> `absent`; else the target's row
created if missing, favourites, photo-access grants (both sides, no self-grant), per-user album
grants, `locale`, and the face link with every face table when the target has none (the consent row
kept as it is); then `deleteUserAccount(dup)`; `finishLocalErasure` after the commit as for any
deletion. `role` never carried (logged). Answers `{ outcome }`.

The tests that prove it: the face enrolment and its consent move TOGETHER (the owner's decision of
2026-11-26, [item 9](../decisions/owner-decisions-of-2026-11-26-alumni.md)) - after the transfer the
target holds the face link, every face row AND the consent row with its original date, terms version
and `source`, the duplicate holds none of them, and no face row exists without its consent; nothing
is journalled to Immich for the moved link;
both with a face link -> the target's kept, the duplicate's erased and journalled; grants re-pointed
on both sides; a replay is `absent`; the last-admin guard cannot be reached (a duplicate is never an
admin target, asserted); the schema walk over every table naming `id_user`/`user_id`; the token's
refusals.

**The admin list tells homonyms apart too** (D56, one rule across the ecosystem). MiGallery's
"Utilisateurs & rôles" showed the real account and the orphan as two identical rows: same name,
promo and formation, and `users` has no creation or last-login column. The list applies the same
rule as Canari's pickers: a row whose folded name another shown row shares carries a distinguishing
detail - the promo, then the formation, then the first 8 characters of `id_user` (an admin page may
show an opaque id; a picker may not). Test: two rows identical in name, promo and formation render
with different details.

**The `erase` mode and the shared verifier** (the review of 2026-11-27, [the target erased before its sites answered](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183)):
the token is verified by Canari's `libs/handoff/alumni-merge-verify.ts`, copied byte-identically
beside the site's `handoff-verify.ts` (a site-local verifier is replaced by it). Its `mode` claim is
`transfer` (`target` REQUIRED; `mode` itself is REQUIRED, a token without it is refused `invalid`) or `erase` - the merge's target was erased in
Canari before this site answered, so `target` is ABSENT and a token carrying one is refused. On an
`erase` the site erases the duplicate's account under `dup` as any account deletion does, in one
transaction, and answers `{ outcome: 'erased' }`, or `absent` when it holds none; it never transfers.
The answers Canari classifies, on the status and a typed body field: a refused token
`401 { outcome: <class> }`; untrusted configuration `503 { outcome: 'not_configured' }` (asked again
daily); Canari's keys unreachable `503 { outcome: 'keys_unavailable' }`; never a `404` once the path is
served. The tests: an `erase` erases and answers `erased`, a replay `absent`; an erase naming a target
and a transfer without one refused.

### P2 - Sky: an Alumni duplicate's account is transferred to the real account, then erased


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._
_2026-11-29: moved to 1.8.5 - built in a draft pull request, not yet reviewed or merged._

Merged 2026-11-29 (Sky #195 / MiGallery #487) and deployed (Sky v1.5.0, 2026-12-03; MiGallery v2.34.0, 2026-12-06). Owed, by the lead: the site's next `[ALUMNI_MERGE_SITE]` call from core-service turns its job from UNREADY to done (`outcome` on the admin page's site state) and the site's own log carries `[ALUMNI_MERGE]` with the job id and subject prefixes only. Until then Canari's jobs for it stay UNREADY (404), asked again daily, and nothing is lost.

Code in the Sky repository; the entry lives here by the ecosystem convention. The design is D52-D54
in [profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183).
Measured 2026-11-26: neither duplicate of the day signed in to Sky.

What it builds: `POST /api/internal/alumni-merge`, the `canari-merge+jwt` verified by the vendored
verifier (audience `sky`), then ONE `database.transaction`: no record under `dup` -> `absent`; the
target has no record -> `auth_sub := target`, the duplicate's sessions deleted -> `transferred`; the
target has one -> `mergePeople(dup, target, undefined, 'alumni-merge')` -> `merged`. `mergePeople`
is fixed to MOVE the source's `associations` rows (today they cascade away). `pending_links` and
`handoff_redemptions` naming `dup` are deleted. A dropped `admin` role is logged. Answers
`{ outcome }`; a bad token 401, an unknown audience 401, never a 5xx for a state.

The tests that prove it (`tests/`): the three outcomes; a replay answers `absent` and changes nothing;
`mergePeople` keeps the associations; the role is never carried; every table naming a person is in
the transfer list or the untouched list (a schema walk fails on a new one); the token refused when
expired, of another audience or another `typ`.

**The `erase` mode and the shared verifier** (the review of 2026-11-27, [the target erased before its sites answered](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183)):
the token is verified by Canari's `libs/handoff/alumni-merge-verify.ts`, copied byte-identically
beside the site's `handoff-verify.ts` (a site-local verifier is replaced by it). Its `mode` claim is
`transfer` (`target` REQUIRED; `mode` itself is REQUIRED, a token without it is refused `invalid`) or `erase` - the merge's target was erased in
Canari before this site answered, so `target` is ABSENT and a token carrying one is refused. On an
`erase` the site erases the duplicate's account under `dup` as any account deletion does, in one
transaction, and answers `{ outcome: 'erased' }`, or `absent` when it holds none; it never transfers.
The answers Canari classifies, on the status and a typed body field: a refused token
`401 { outcome: <class> }`; untrusted configuration `503 { outcome: 'not_configured' }` (asked again
daily); Canari's keys unreachable `503 { outcome: 'keys_unavailable' }`; never a `404` once the path is
served. The tests: an `erase` erases and answers `erased`, a replay `absent`; an erase naming a target
and a transfer without one refused.

### P2 - the Alumni SSO: the free window, the link due mid second year, the cotisant gate, the merge


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-25: moved to 1.8.1 when 1.8.0 shipped._

**Owner, 2026-11-23**, planned in `1.8.0` by the owner's choice over the reliability-first order of
2026-11-19. The decisions are D42-D48 on
[profiles-and-access](../profiles-and-access.md) (WP8 re-decided), the only copy. The source itself has
been live, unpromoted, since 2026-11-23
([authentik](../infrastructure/authentik.md#the-alumni-saml-source-enabled-not-promoted-measured-2026-11-23)).

**MiConnect (blueprints): built, in review** - D45, D46, D43's read, D47, D44, D42-D43's gate, the
claim `alumni_linked`, and D49's page (live: the source is `POST_AUTO`, read on production 2026-11-23). Both limits are settled
by the lead (2026-11-23): no Enterprise licence (accepted, reversible; since 2026-11-25 the link
resumes the authorization through authentik's core token, [sign-in paths](../infrastructure/miconnect-sign-in-paths.md)), and the sign-in handoff answers the gate and the step itself (`alumni_cotisant_required`,
`alumni_link_required`, lead 2026-11-23), from the case table both sides run
(`libs/contracts/alumni-access.json`). Readings owed on production, and the
dev smoke account to clear before the pre-release:
[as built](../infrastructure/authentik.md#the-alumni-sso-as-built-for-180-d42-d49-owner-2026-11-23).

**Canari: BUILT 2026-11-23** (the banner D44, the duplicates list D47, "Rattacher" D48, the editor
account proven) - [as built](../profiles-and-access.md#the-work-packages-in-order). authentik's API
serves a connection's `user` read-only, so "Rattacher" MARKS the duplicate and MiConnect moves the
link and deletes the duplicate at its next Alumni sign-in (`miconnect-alumni-merge-or-refuse`).
Owed: a reading once MiConnect emits `alumni_linked`, and the first real merge.

**GDPR: done with the blueprints** - the register (M1), Canari's privacy policy (`alumni_linked`) and
the MiConnect terms (page and notice, version `2026-11-24`, so everyone accepts again).

**Measured in the source (2026.8.6):** a link made from the settings page or the link step writes no
property, so `cotisant` is first read at the next Alumni sign-in; the routing page's link writes it
(2026-11-25). Every path and what it asks: [sign-in paths](../infrastructure/miconnect-sign-in-paths.md).

**Readings owed for `1.8.0`, on production** (the lead's, with a real Alumni account; the steps are on
[authentik](../infrastructure/authentik.md#the-alumni-sso-as-built-for-180-d42-d49-owner-2026-11-23)):

1. an account CREATED through the Alumni button (the routing page, "I have none"): `alumni-<af_id>`,
   the Alumni e-mail, a membership read dated today;
2. a LINK through the CAS (the routing page, "I have a School account"): linked with no second
   Alumnforce sign-in, `alumni_linked` true in Canari;
3. the `cotisant` READ at a later Alumni sign-in: `attributes.alumni.read_on` today, username and name
   unchanged;
4. the LINK STEP (D44): the reminder (a feed card dismissed once per account, and a settings row that stays), the block after its date;
5. D49 SIGNED IN: the confirmation page names the account, the tick goes on to Alumnforce, the link
   completes.
6. a REAL MERGE: the first flagged duplicate verified by an admin (Alumni e-mail, `af_id`, asserted
   name against the target's name, promo, last sign-in), marked, then signed in through Alumni -> the
   person lands in the target, the duplicate is gone, an Event `custom_alumni_merge` with its IP, and
   at the next reading of the admin page the duplicate's Canari account is erased.

#### Set by hand before the 1.8.0 stable (2026-11-24)

Before the stable was cut, these accounts got NO cursus and the post `EMSE` in MiConnect, so that the
free window, the link step and the cotisant gate never lock them out (no cursus means no link step
ever; the post opens MiGallery and Le Cercle whatever the date, by OIDC and by the sign-in handoff):

- the dev smoke account (`DEV_SMOKE_USERNAME`, `development` environment);
- the review cohort on production (named in the private operations notes).

A data change on MiConnect, the lead's; named here by variable and role only.

**DONE on 2026-11-24.** The review cohort and the dev smoke account were set to no cursus and the post
`EMSE`; rollback is in the private operations notes.

### P3 - the first connection of an alumnus: what the 2026-12-11 pass left


What the first-connection pass ([texts](../infrastructure/miconnect-sign-in-paths.md#the-texts-of-the-first-connection-2026-12-11)) did not do:

- Pre-tick "Je suis ou j'ai été élève" on the enrolment page for an Alumni arrival (needs the enrolment
  test to drive it; today the person ticks it).
- Hide Canari's profile-photo invite when MiGallery refuses the person (to verify first).
- The "vous" register of the rest of Canari's error and guide catalogue (`auth_*` errors, `guide_*`
  bodies): only the entry path was converted to "tu".
- The same texts in MiGallery, Sky and Le Cercle (their own repositories), and Alumnforce's SAML
  promo attribute.
- A push (not only the bell row) for `alumni_merge_done`: needs its native content key.

### P3 - the Alumni e-mail in the Canari directory


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Owner, 2026-11-24** (on the review of #4001): show a person's Alumni e-mail in the Canari
directory, as the CAS school address is shown today - the school address stops working at
graduation, the Alumni one stays. Not built: it needs the e-mail carried to Canari (no claim sends
it yet, D46), declared in the register (M1) and the privacy policy first.
