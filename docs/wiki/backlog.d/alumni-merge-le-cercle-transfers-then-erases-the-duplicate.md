## P2 - Le Cercle: an Alumni duplicate's account is transferred to the real account, then erased

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._
_2026-11-29: moved to 1.8.5 - built on a merge request the owner merges, not yet merged._

**BUILT, on a merge request** (2026-11-29): Le Cercle !45 (gitlab.emse.fr `rootz/le-cercle`, branch
`feat/alumni-merge`), brought up to date with Le Cercle's `main` - whose `09-menu_items_draft.sql`
took version 9, so the transfer migration is `db/sql/migrate/10-ledger_transfer.sql` and
`EXPECTED_SCHEMA_VERSION` is 10. `src/lib/server/canari/alumni-merge.ts` (the route's answers),
`src/lib/server/db/users/alumni-merge.ts` (one transaction), the verifier vendored byte-identically
with `vendored.test.ts`; `alumni-merge.test.ts` and `db/scripts/migrate.test.ts` prove every case
listed below (352 tests pass). An `erase` closes the duplicate as a deletion does: its balance leaves
through a `cashout`. After the review of 2026-11-29: a top-up already parked, under whatever
subject the merge re-filed it, is answered `202` duplicate before the account is read, so Canari's
re-send under the duplicate's id never meets a `410`; the erase mode accuses parked top-ups even with
no row; the handoff redemptions stay to their expiry; a merged account's totals count the transfer.
Canari's side of the same money path is [its own entry](alumni-merge-cercle-webhook-deliveries-follow-the-target.md). Owed: the owner's merge (GitLab; reviewed GO at `cd86a45e` on 2026-11-29, merged AFTER !43 and !46), the deploy - which runs migration 10 on the
production database, so a backup first as for any migration - then the reading owed, by the lead, once it is deployed: the site's next `[ALUMNI_MERGE_SITE]` call from
core-service turns its job from UNREADY to done (`outcome` on the admin page's site state), and the
site's own log carries `[ALUMNI_MERGE]` with the job id and subject prefixes only. Until then Canari's
jobs for it stay UNREADY (404), asked again daily, and nothing is lost.
Then `bun run db:check` agrees the balances with the ledger.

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

**Two P3 follow-ups of the 2026-11-29 review (not blocking the merge):** (1) the early `202` for a
parked top-up delays one whose apply failed at the sign-in to the NEXT sign-in; (2) in the `erase` mode
with an old parked row, the early `202` should be skipped when the row is still filed under the re-sent
subject and that account is closed, so Canari's re-send ladder and Le Cercle agree on the outcome.
