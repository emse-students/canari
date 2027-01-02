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

**First fix, measured 2027-01-01 (dev 1.12.6-alpha.2, #5586).** `settle` reads the game without a lock and
only takes the locked transaction when the question is over. Re-run of 50 and 100: 50 players p50 2533 ms,
p95 4025 ms (was 3.8 s); 100 players p50 4445 ms, p95 15659 ms (was 16.7 s); 0 failures; fan-out p95 about
100 ms. So the fix did not touch the answer path, which stayed serial: the answer itself still took
`FOR SHARE` on the game row.

## Second fix: no lock on the game row in the answer path (2027-01-01, NOT yet measured)

Why a share lock was there: `closeQuestion` adds each answer's points to its player and reveals the
results, and must count the answers there will ever be; the share lock made a closer (which takes `FOR
UPDATE`) wait for answers in flight and made a later answer see the closed state. Two things kept the game
row hot for a whole room: that `FOR SHARE` (a MultiXact per concurrent holder, queued on its SLRU) and the
**foreign key** `quiz_answers."gameId"`, because every insert takes `FOR KEY SHARE` on the referenced row.
Dropping only the first would have left the second.

**The design**, in `canaquiz-game.service.ts` (`lockAnswersShared`, `lockAnswersExclusive`):
- An answer opens its transaction by taking a SHARED advisory lock keyed on the game
  (`pg_advisory_xact_lock_shared`), then reads the game PLAIN, then checks the player, the window and the
  insert (already idempotent on the unique `(gameId, questionIndex, playerId)` key). Shared holders never
  queue on each other and build no MultiXact.
- Every closer (`settle`, and every host action through `transition`) takes the EXCLUSIVE advisory lock
  first, then the row lock it always took. Lock order is always fence, game row, player rows: no deadlock.
- **Why no answer is lost or late, with no timer and no healing:** an advisory lock taken in a transaction is
  released only at its commit. Either the answer got the fence first, so it commits before the closer gets it
  and the closer counts it; or the closer got it first, so the answer waits for the closer's commit and its
  plain read (a new READ COMMITTED statement) sees the closed question and is refused. There is no third case.
- Migration 274 (HELD, a constraint drop) removes `quiz_answers_gameId_fkey`. Deleting a game still
  removes its answers through `quiz_players` (cascade). The service is correct with or without it; the
  measured gain is owed to both. Brainstorm ideas and votes keep their foreign keys (one send per player per
  step, far fewer rows); if the brainstorm steps show the same queue, the same drop applies (follow-up: `quiz_ideas` and `quiz_idea_votes`). `retireStaleGames` also takes the exclusive fence per game, in id order.
- Tests: `canaquiz-game.answer-fence.spec.ts` (no lock clause on the game read, 100 concurrent answers, order
  of the closer's locks; it fails with `pessimistic_read` restored) and three cases of
  `canaquiz-game.integration.spec.ts` against Postgres (40 simultaneous answers all stored and scored, an
  answer parked behind a closer is refused after its commit, a closer waits for a holder). I could not read
  `pg_stat_slru` or the wait events on dev from here, so the MultiXact explanation stays a hypothesis until
  the re-run.

**Owed on the next alpha carrying 274 and the fence (no entry asks a human):** `bun tools/canaquiz-load/load.mjs
--steps 50,100` and replace the table. If the answer p95 is still over 2 s, read `pg_stat_slru` and the
`MultiXact*` and `LWLock` wait events during the run, and the pool: the social-service pool is the
node-postgres default of 10 connections, each answer holds one for eight round trips (the third fix, below, makes it one).

## Third fix: an answer is ONE statement (2027-01-01, NOT yet measured on dev)

**The re-run after the fence and migration 274 (dev 1.12.6-alpha.3)** still read 50 players p50 2.52 s /
p95 7.00 s and 100 players p50 4.61 s / p95 9.99 s with 2 transport failures, fan-out p95 137 to 167 ms.
So the lock was not the whole cause, or not the cause.

**What was measured locally (PostgreSQL 18 in a container, pool of 10 like the service, 100 guests
answering at once, `Promise.all`):** the old path runs **8 statements per answer** (the unlocked settle
peek, BEGIN, the fence, the game read, the player read, the duplicate check, the insert, COMMIT) and
waits on no lock at all: with no network latency 100 answers take about 2 ms each. So on this path nothing
is serialised in the database; what is left is **connection hold time**. The pool is a queue with 10
servers, so a room that answers in the same second is served at `10 / (8 x round trip)` answers a second:
every millisecond of latency between social-service and PostgreSQL, or of stall in either process, is
paid 8 times per answer and divided by 10. With a delay proxy adding 10 ms of round trip (crude: no
`TCP_NODELAY`, so absolute values overstate) the same 100 answers took 20 s on the old path and 1.0 to 3.9 s
on the new one (8 statements against 1). The dev figures (7 to 10 answers a second whatever the room
size) are that regime: a slow hop per statement, multiplied by the trip count. I could not read dev's
statement latency from here, so the PER-HOP cost on dev stays unmeasured; the trip count is what the code
controls.

**The design** (`CanaquizGameService.answerInOneCall`, `canaquiz-answer-window.ts`, migration 275):
- `canaquiz_record_answer(...)` is a PL/pgSQL function that takes the SHARED fence, checks the live player,
  checks that the question is the open one inside its window and inserts, in one call. A call is its own
  transaction, the fence is released at its end, and each command of a volatile function takes a NEW
  snapshot, so the window check after the fence sees a closer's commit: the same proof as above, in one
  round trip. It returns `stored`, `duplicate` or `refused`.
- The answer is JUDGED in memory. `AnswerWindowCache` keeps, per live game, its frozen `questions` and the
  open question's `questionOpenedAt`, read ONCE per question of a room (concurrent first answers share one
  read). It is an input cache, not an authority: the function re-checks status, index, opened-at and the
  closing time, so a stale entry costs a refused call, never a wrong answer. `questions` changes only when an
  uploader is erased (image urls are stripped), which judging never reads.
- A `refused` (no such player, question closed, other question) and every shape the hot path does not carry
  (a slide, a brainstorm, an answer that does not fit, a non-integer index) go to the FULL path unchanged:
  `settle`, the fence, the plain reads, the typed refusal. That path is the classifier of refusals, not a
  fallback for a failure; a database error is never caught on the hot path.
- **Cost per answer after the fix:** one statement, one pooled connection held for one round trip; the
  room's first answer of a question adds one game read. At 100 players the pool serves 10 / (1 x round trip)
  answers a second: 8 times the old ceiling at any latency.
- Tests: `canaquiz-game.answer-fence.spec.ts` (one statement per answer, 100 concurrent answers are 100
  statements and ONE game read, no transaction; refusals take the full path) and the integration spec (an
  answer frozen in flight, fence held and row uncommitted, makes another player's answer complete: it hangs
  when the function takes the fence EXCLUSIVE; a remembered window is refused for an old question and re-read
  for the next: it fails with the index and opened-at checks removed; the existing closer cases now run
  through the function).

The re-run this fix asked for is [reading 2](#reading-2-2027-01-02-dev-1126-alpha6).

## State reads: one load for the whole room (2027-01-02)

The load runs above time answers and frames, never what a screen does NEXT: on every frame each client
reads its own state, so a transition is 100 reads at the same instant. Each read loaded the whole room
(the game, all 100 players, all 100 answers, the characters: 6 statements, 10 when it also closed an
expired question), on the pool of 10 the answers use.

**Measured locally** (PostgreSQL 18 in a container, pool of 10, 100 guests, the real service; "proxy"
adds a few ms of delay each way):

| 100 reads at once | Before: statements, direct / proxy | After: statements, direct / proxy |
| --- | --- | --- |
| a question opens | 600, 309 ms / 879 ms | 8, 13 ms / 103 ms |
| the reveal | 600, 436 ms / 876 ms | 8, 18 ms / 108 ms |
| the ranking | 600, 438 ms / 883 ms | 8, 19 ms / 108 ms |
| the time runs out (101 readers) | 1015, 715 ms / 3414 ms | 18, 36 ms / 230 ms |

Before, about 450 ms of each was CPU on the one Node thread (20,000 rows hydrated per transition),
which also delayed every answer and every other route of social-service. The host screen's own work is
not the limit: drawing 100 characters takes 6 ms of script (bun, not a projector reading).

**The design** (`canaquiz-state-batch.ts`, `loadSnapshot` and `renderState` in the service): readers
that arrive while a game is being loaded share ONE following load, then each screen is derived from it
in memory. A reader never gets a load that started before its request, so it reads its own answer and
the commit whose frame woke it; nothing is kept between batches, so nothing is invalidated, and no timer
is involved. An expired question is closed by the load, once, instead of one locked transaction per
screen. Per process: a second instance batches its own readers. Before it joins a load a caller is
checked to be the host or a player (one row the first time that screen asks, then remembered), so a
stranger cannot make the server read a room; the table above is a room already seen, which the lobby
makes it. A statement that never answers would block later readers of that game on that replica until
a restart (class doc).

**Gate:** `canaquiz-state-load.integration.spec.ts` counts statements for 100 screens (at most two loads,
8) and fails at 400 and 905 with the batching removed; `canaquiz-state-batch.spec.ts` holds the freshness
rule. `load.mjs` now makes the state read each guest's screen makes and reports `state` p50 and p95.

## The guests that heard no frame (5 of 100, 2027-01-01)

The tool counted `joined - heard`, so three different facts were one number: a socket that never opened
(its 15 s open timeout, or an error), a socket that closed before the host's `next`, and an open socket that
really missed the frame. `load.mjs` now logs every socket error and close code, takes a census before
`next` and `stats.mjs` names the three separately (`socketsOpened`, `socketsLive`). The server side can
lose a frame only by backpressure: `distribute_channel_event` uses `try_send` on a guest queue of 64 and
logs `Backpressure: dropping channel event` with `guests_missed` on the end frame. **Hypothesis to confirm
or refute with the next run:** the 5 are sockets that never opened (25 opens at once from one address against
100 guests), not lost frames. Evidence that settles it: the new census line and `stats` reasons, and whether
the gateway log holds a Backpressure line during the window. Nothing else in the fan-out is suspected: the
fan-out p95 is about 100 ms.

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

## Reading 2: 2027-01-02, dev 1.12.6-alpha.6

The first run carrying all four fixes: same quiz as reading 1 (one 30 s multiple choice question plus a
slide), one address, `load.mjs --steps 50` then, 70 s later, `--steps 100` (one run per step: the tool
stops at the first step over a limit). Times in ms, p50 / p95 / max; reading 1 in brackets.

| | 50 players | 100 players |
| --- | --- | --- |
| Joined | 50 (50) | 100 (100) |
| Answer | 2622 / 3700 / 3710 (p50 2.8 s, p95 3.8 s) | 4376 / 8801 / 15558 (p50 7.0 s, p95 16.7 s) |
| Answer failures | 0 (0) | 0 (0) |
| Fan-out | 74 / 82 / 82 (p95 139) | 977 / 979 / 980 (p95 189) |
| State read | 156 / 179 / 181 (not measured) | 346 / 875 / 879 (not measured) |
| State read failures | 0 | 0 |
| Guest sockets opened | 50 | 91: **9 never opened** |

- 50: `FIRST LIMIT at 50 players: answer p95 3699.9750999999997 ms over 2000 ms`
- 100: `FIRST LIMIT at 100 players: answer p95 8801.214099999997 ms over 2000 ms; 9 of 100 guest sockets never opened`

**The first limit is still the answer path, from 50 players.** At 100 it is about half of reading 1. At 50
it has barely moved since reading 1, although it is better than the run after the fence (p95 7.00 s; at
100, 9.99 s). So one statement per answer did not bring it under the bar, and the trip count was not the
whole cause. One thing this run does not separate: the answers are the first 50 or 100 parallel requests
of the tool, so they may pay new connections that the state reads then reuse. Still to read, on the dev
host: how long one `SELECT canaquiz_record_answer` takes (`pg_stat_statements`), and the social-service
event loop during the run. No `limit_req` applies to `/api/public/` in the nginx source.

**The fan-out at 100 rose** from about 100 to 190 ms in every earlier run to 979 ms, every guest within
3 ms of the others, so the time is spent before the frames leave: the clock starts at the host's `next`
request, which includes closing the question. One sample, under the bar, cause not established.

**The silent guests are sockets that never opened**, not lost frames: the 9 (guests 4 to 18, all in the
first 25 opened at once) closed with code 1006 before `next`, and all 91 that opened heard the frame.
Why those opens fail is not established.
