## P2 - Reading owed - `GET /api/posts/notifications` answers in tens of milliseconds now that JIT is off (1.6.8 logs, 2026-11-09; cause fixed in 1.6.10)

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: dev heavy-bell test account, read-only dev DB/log
reading-procedure: Time GET /api/posts/notifications ten polls in a row; PASS = median under about 150 ms and no poll above 500 ms. Run EXPLAIN (ANALYZE) of bellPageQuery once, read-only.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built: the 1.1-3.6 s (and 12.8-13.8 s on one account) was PostgreSQL JIT-compiling the bell's ~47 KB
statement on a plan whose ESTIMATED cost crossed `jit_above_cost`, not the per-row visibility walk and
not a missing index. Every social-service connection has started with `jit=off` since #3229
(`PG_SESSION_OPTIONS`), asserted by `bell-page.integration.spec.ts` (`SHOW jit`, no `JIT` section with the
threshold forced to 0, and a `jit=on` control that does carry one). The walk itself was ruled out on
production-sized synthetic data: the worst reader the 90-day retention allows (all 149 rows hidden)
executes in 36-45 ms without JIT, and the index walk with no sort stays asserted by the same spec. The
measurements and the plan are in
[posts](../frontend/modules/posts.md#the-bell-re-checks-the-post-review-of-2965-2026-11-03).
This entry used to describe the walk as the suspect; that reading was refuted and is not reopened.

**Still owed (the reading):** the endpoint timed on a real build, which no local run can give (no
PostgreSQL here, and the figure that matters is the estate's). On dev, with the heaviest bell reader's
test account, read the bell request's duration in the browser network panel or the service log, ten polls
in a row, and `EXPLAIN (ANALYZE)` of `bellPageQuery` once (read-only). **Passes when** the median is under
about 150 ms (planning 53-65 ms plus execution under 20 ms measured on dev) and no poll is above 500 ms.
If it fails, the next lever is measured, not built, on the posts page ("What is left"): plan once per
connection (a named prepared statement; about 3 ms per call on the throwaway database), then an unread
count pushed on an existing channel instead of the bell's 60 s clock. Neither is started without a
reading that shows planning, not execution, is the cost.
