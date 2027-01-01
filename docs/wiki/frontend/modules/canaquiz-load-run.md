# CanaQuiz - the player-ceiling load run on dev (2026-12-31)

Slice 5 of the [CanaQuiz entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md): the measured
steps of the player ceiling, run with [`tools/canaquiz-load`](../../../../tools/canaquiz-load/README.md)
against dev (fictional seed data), from ONE address, one run per step, a host that is a test member
and a quiz of one 30 s multiple choice question plus a slide. Every guest answers at the same instant.

## The numbers

| Players | Joined | Answer p50 | Answer p95 | Answer failures | Fan-out p95 (host `next` to first frame) | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| 50 | 50 | 2.8 s | 3.8 s | 0 | 139 ms | answer p95 over 2 s |
| 100 | 100 | 7.0 s | 16.7 s | 0 | 189 ms | answer p95 over 2 s |
| 250 | 250 | 4.7 s (130 answered) | 16.7 s | 120 of 250 (48 %, transport) | 198 ms, 1 guest heard no frame | answers over 5 % failed |
| 500 | not run | | | | | see below |

Joins were never the limit: 250 guests joined at the paced 100 a minute with a join p95 of 247 ms.
Sockets opened for every guest and the fan-out stayed under 200 ms at every step.

## The first limit: the answer path, from 50 players

**Answers are processed one after the other, and each one costs more as the room grows.** The dev
social-service log of each game shows the answers being handled at a steady 6 to 10 a second, not in
parallel: 50 answers over 5.0 s, 100 over 16.8 s, 130 over 16.6 s. No WARN or ERROR line was written by
social-service or the gateway during any step, so this is queueing, not a fault.

The cause found by reading the code (`CanaquizGameService.settle`): every answer and every state
read first called `settle`, which opened a transaction and took `SELECT ... FOR UPDATE` on the
game row to check a timer that, nearly always, has not run out. A write lock on one row serialises the
whole room. The same call sits in front of every state refetch, so the fan-out step (each client
refetches its own state after a frame) queues on it too.

**The fix is in this PR and is NOT yet measured**: `settle` now reads the game without a lock and only
opens the locked transaction when the question is over (the locked read re-checks, so two settlers
still close it once). `canaquiz-game.settle.spec.ts` pins it (it fails without the change). The
re-run on dev needs a pre-release carrying it: re-run the 50 and 100 steps then and replace the table.

**Next suspects if the re-run is still slow at 250 players**, in this order:
1. Postgres MultiXact / SLRU contention: every answer takes `FOR SHARE` (`pessimistic_read`) on the ONE game row, and many concurrent share-lockers make Postgres build a MultiXact for that row; its SLRU buffers can become the bottleneck. Read `pg_stat_slru` and the `MultiXact*` wait events during the run. The remedy would be to stop share-locking the game row on the answer path (read it plain and rely on the unique answer insert).
2. The expiry burst: when the question's timer runs out, every answerer and state reader queues ONCE on the write lock of `settle`. It is a single burst per question, but with 250 players it is 250 transactions on one row. `SELECT ... FOR UPDATE SKIP LOCKED` is the option: the settler that does not get the lock knows another is closing the question and returns.

## The second limit, not yet explained: refused connections from 250 players

In the 250 step, 120 of the 250 answers never got an HTTP answer ("unable to connect" from the tool's
`fetch`), and the dev log counts 130 answers handled, so the 120 did not reach social-service. Whether
the edge, the reverse proxy, or this machine's own connection limit refused them is NOT established;
the run left no WARN or ERROR on the services. To separate them, re-run the 250 step from a second
machine or with the answers paced in groups of 50 and read the proxy's own log.

## The 500 step was not run, on purpose

The 250 step already failed over 5 %, and a step of 500 from ONE address cannot measure capacity: the
abuse bound allows 300 guest joins per game per address (`CANAQUIZ_GUEST_JOIN_LIMITED`), so it would stop at 300
whatever the server could do. To measure 500, lift the per-address bound on dev for the run or run
from several addresses, after the answer fix is on dev.

## Tool fix of the same run

`load.mjs` let a dropped request throw and lose the whole step (the first 250 run produced no number).
A transport failure is now a counted failed call (`failedCall`, status 0, logged).
