## P2 - Sky: an Alumni duplicate's account is transferred to the real account, then erased

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._
_2026-11-29: moved to 1.8.5 - built in a draft pull request, not yet reviewed or merged._

**BUILT, in draft** (2026-11-29): Sky [#195](https://github.com/emse-students/Sky/pull/195), branch
`feat/alumni-merge`, CI green, brought up to date with Sky's `main`. `src/lib/server/alumni-merge/handle.ts`
(the route), `applyAlumniMerge` in `src/lib/server/database.ts` (one transaction, the three outcomes and
`erased`; `ALUMNI_MERGE_TABLES` is the allowlist the schema walk checks), `mergePeople` moving the
`associations` rows, the verifier vendored byte-identically; `tests/alumni-merge.bun.ts` (in `test:db`)
proves every case listed below. An `erase` closes the duplicate's record: deleted when it is in nobody's
graph, else turned back into a placeholder (subject, role, formation and last sign-in cleared), since its
godparent links are other people's too. After the review of 2026-11-29: a fiche keyed by the
duplicate's subject is re-keyed (the target's subject on a transfer, a `prenom.nom` slug when an
erase keeps a named placeholder), so only `merge_log` keeps it, as the record of a merge;
`mergePeople` keeps one row per club, drops a colliding link only on a UNIQUE violation, logs no
fiche id and counts the graph rules the survivor breaks in one line. Owed: the review and the merge (the lead), the deploy, then
the reading owed, by the lead, once it is deployed: the site's next `[ALUMNI_MERGE_SITE]` call from
core-service turns its job from UNREADY to done (`outcome` on the admin page's site state), and the
site's own log carries `[ALUMNI_MERGE]` with the job id and subject prefixes only. Until then Canari's
jobs for it stay UNREADY (404), asked again daily, and nothing is lost.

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
