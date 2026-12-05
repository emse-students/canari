## P2 - MiGallery: an Alumni duplicate's account is transferred to the real account, then erased

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._
_2026-11-29: moved to 1.8.5 - built in a draft pull request, not yet reviewed or merged._

**BUILT, in draft** (2026-11-29): MiGallery [#487](https://github.com/emse-students/MiGallery/pull/487),
branch `feat/alumni-merge-endpoint`, CI green, brought up to date with MiGallery's `main`.
`src/lib/server/alumni-merge/merge.ts` (one transaction, the allowlist the schema walk checks),
`endpoint.ts` (the answers), the homonym hint on "Utilisateurs & rôles" (`src/lib/admin-homonyms.ts`),
the verifier vendored byte-identically; `tests/alumni-merge.test.ts` and `tests/admin-homonyms.test.ts`
prove every case listed below (the face enrolment and its consent move together, nothing journalled
for a moved link). A missing face key answers `503 { code: 'FACE_STORE_KEY_UNAVAILABLE' }`, retried.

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
Owed: the review and the merge (the lead), the deploy, then the reading owed, by the lead, once it is deployed: the site's next `[ALUMNI_MERGE_SITE]` call from
core-service turns its job from UNREADY to done (`outcome` on the admin page's site state), and the
site's own log carries `[ALUMNI_MERGE]` with the job id and subject prefixes only. Until then Canari's
jobs for it stay UNREADY (404), asked again daily, and nothing is lost.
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
