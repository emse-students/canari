# CanaQuiz load run

Slice 5 of the CanaQuiz entry: "the measured steps of the player ceiling, naming the first limit
hit" (owner, 2026-11-19: no visible ceiling on the number of players; the capacity is raised in
measured steps). This tool WRITES the measurement; a person runs it against dev.

## What it does

For each step (default 50, 100, 250, 500 players), against a fresh game of an existing quiz:

1. the host (a member, bearer token from the environment) opens a game that allows guests;
2. N guests join through the public routes (`/api/public/canaquiz/games/join`), paced
   (`--join-per-minute`, default 100) so the server's abuse bounds are not the first thing hit;
3. every guest opens its gateway socket (`/api/ws`, the same URL a browser guest builds);
4. the host starts; once the 3-2-1 count is over every guest reads its state at once, as a phone
   does when a question opens (`connect`: this pays the new connections, reported apart and never
   judged), then every guest answers the first question AT ONCE: the **answer latency** (p50, p95,
   max) is the HTTP round trip of `POST .../answer` on a connection already open;
5. the host sends `next`; the **fan-out lag** is the time from that request to the first
   `canaquiz.game` frame each guest's socket receives (p50, p95, max), and a guest that hears nothing
   is counted; on that frame each guest reads its own state, all at once as the app does: the
   **state read** latency (p50, p95, max) is what a room waits to see the reveal;
6. the game is ended, the sockets closed.

It stops at the first step that hit a limit and prints `FIRST LIMIT at N players: <reasons>`
(`stats.mjs`): a join refused (with the server's typed code), failed answers above 1 %, an answer or
fan-out p95 over `--p95-ms` (default 2000), a guest that heard no frame. One JSON line per step goes
to stdout, progress to stderr.

## Running it

```sh
CANAQUIZ_LOAD_TOKEN=<access token of a member who can run the quiz> \
  bun tools/canaquiz-load/load.mjs --base https://<dev origin> --quiz <quizId>
```

The quiz must start with a multiple choice, poll or true/false question of 20 seconds or more. The
token is read from the environment only. Use it on dev, never on production, and not in a loop (a
burst from one address is what the edge bans).

## What a first limit can be, in the order it tends to appear

- **The server's own abuse bounds on guest joins** (`canaquiz-game.constants.ts`): 120 a minute and
  300 per game per source address, 1,000 per game. From ONE address a step of 500 stops at 300 with
  `CANAQUIZ_GUEST_JOIN_LIMITED`: that is the bound talking, not the capacity. To measure past it the
  lead runs the tool from several addresses (several runs of at most 300 against the same code is not
  supported: one game per step) or lifts the per-address bound on dev for the run, then restores it.
- The gateway's guest socket pool (2,000, `MAX_GUEST_CONNECTIONS`).
- The social-service's state read (every frame makes each client refetch its own scoped state).

**One machine is one network path.** Every time printed includes the way from this machine to the
server. Before a slow number is blamed on the server, read `rt` and `urt` of the route in the dev
frontend's access log.

The first result (2026-12-31) is on [canaquiz-load-run](../../docs/wiki/frontend/modules/canaquiz-load-run.md),
and what its answer times really held on [reading 2](../../docs/wiki/frontend/modules/canaquiz-load-reading-2.md).

## Tests

`bun test tools/canaquiz-load` runs `stats.test.mjs`: the arithmetic that names a limit (percentiles,
the verdict of a step, the first limit); and `load.test.mjs`, one step against a fake server on this
machine, which holds that every guest connects before it answers and that sockets open a few at a time.

## A case to time on purpose

Closing a brainstorm's collect step groups the ideas inside the host's write lock, and the grouping
(`autoGroup`) compares distinct ideas pairwise, so it is quadratic in the number of DISTINCT ideas.
A room of 500 players each sending 5 different ideas (2,500) is the case to time: run a brainstorm
as the first question of a quiz at the 500 step and read how long the host's `next` takes. It is
kept as it is until a measurement says otherwise.
