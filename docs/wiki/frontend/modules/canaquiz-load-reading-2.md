# CanaQuiz load, reading 2: the slow answers were the load tool's connections (2027-01-02)

Dev 1.12.6-alpha.6, the first run carrying all four server fixes of the
[first load run](canaquiz-load-run.md): same quiz (one 30 s multiple choice question plus a slide), one
address, `load.mjs --steps 50` then, 70 s later, `--steps 100`. Times in ms, p50 / p95 / max; reading 1
in brackets.

## What the tool printed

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

- 50: `FIRST LIMIT at 50 players: answer p95 3699.9750999999997 ms over 2000 ms`
- 100: `FIRST LIMIT at 100 players: answer p95 8801.214099999997 ms over 2000 ms; 9 of 100 guest sockets never opened`

## What dev served, for the same requests

Read from the dev frontend's access log (`rt`, the whole request as nginx saw it):

| Route | 50 players, p50 / p95 | 100 players, p50 / p95 |
| --- | --- | --- |
| `POST .../answer` | **8 / 24** | **8 / 25** |
| `GET .../state` | 58 / 80 | 35 / 70 |
| `POST .../next` | 33 | 58 |

The 50 answers reached nginx over 4 s, the 100 over 15 s. **The server was not slow: the requests were
late to arrive.**

## Cause 1: every timed answer opened a new connection

The guests joined ten at a time, so the tool held about ten connections when 50 or 100 answers left at
once. A burst of 50 reads from the same machine, cold then again on the connections it left open:

| 50 requests at once | cold p50 / p95 | reused p50 / p95 |
| --- | --- | --- |
| dev `/api/version` | 2448 / 6550 | 90 / 122 |
| an unrelated public host (a CDN trace page) | 2353 / 6536 | 17 / 17 |

The same shape against a host that is not Canari: it is this machine or its network opening many
connections at once. Which of the two is not established. **Fixed in the tool:** each guest reads its
state before answering, as a phone does when a question opens (`connect`, reported apart).

**What this says about the earlier figures.** Reading 1 and the re-runs used the same tool on the same
machine, so their answer times carry the same cost. Whether the server was also slow then cannot be
recovered. The four server fixes stay; those figures did not establish how much each was needed.

## The server's answer path, checked in code and on a local copy

One statement per answer ([third fix](canaquiz-load-run.md#third-fix-an-answer-is-one-statement-2027-01-01-not-yet-measured-on-dev)):
no lock on the game row, no ranking recomputed, the fan-out not awaited. The real social-service
against PostgreSQL 18 on the same machine (2 CPUs for the database): 50 answers at once p50 65, p95 73;
100: p50 53, p95 66; `next` about 20. No server change came out of this reading.

## The 9 sockets that closed with 1006

They never reached dev: its log has 92 socket upgrades for the window (91 of the load's, and at most one
more) and no error line. Same direction as cause 1: a burst of new connections from this machine (25
opens at once; all 9 were among them). **The tool now opens 5 at a time.** Why an open is dropped, not
only delayed, is not established. The 120 unanswered requests of the 250-player step may be the same
thing; that is not proven.

## The fan-out of 979 ms at 100 players

Not the close: the host's `next` does close the question before it emits, and dev served the whole
request in 58 ms. The other 0.9 s was outside it; every guest heard the frame within 3 ms of the others.
The tool now prints `nextMs`, the host's own round trip, so the next run separates it.

## The fixed tool on dev (09:41 to 09:44 UTC)

Same quiz and host account, dev 1.12.6-alpha.6, `--steps 50` then, 70 s later, `--steps 100`, one run
each. Times in ms, p50 / p95 / max.

| Tool | 50 players | 100 players |
| --- | --- | --- |
| `connect` (not judged) | 2425 / 6291 / 6344 | 4567 / 15554 / 15554 |
| Answer | 313 / 338 / 339 | 286 / 3403 / 3445 |
| `nextMs` | 119 | 118 |
| Fan-out | 109 / 111 / 111 | 98 / 102 / 104 |
| State read | 95 / 109 / 136 | 239 / 3568 / 3619 |
| Failed answers, failed state reads | 0, 0 | 0, 0 |
| Sockets opened and heard | 50 of 50 | 100 of 100 |

- 50: `no limit hit up to 50 players`
- 100: `FIRST LIMIT at 100 players: answer p95 3402.7739999999976 ms over 2000 ms; state p95 3567.6082999999926 ms over 2000 ms`

Dev's access log for the same window (`rt`, ms, p50 / p95 / max; no error line):

| Route | 50 players | 100 players |
| --- | --- | --- |
| `POST .../answer` | 26 / 78 / 95 | 13 / 50 / 197 |
| `GET .../state` (connect and reveal) | 16 / 32 / 59 | 14 / 36 / 49 |
| `POST .../next` | 74 | 58 |

**No server limit at 50 or 100 players.** The tool's limit at 100 is still the way to the server: 66 of the
100 answers reached nginx in the first second and 34 two or three seconds later, each served in under
200 ms. Why those 34 were late is not established: a connection not reused is the likely kind, and the
access log does not see what is in front of it (the edge and the host's proxy). The 250 step was not run,
since 100 hit a limit.

## Owed

A load run from more than one machine or network, so the way in is not the thing measured: 100, then 250
and 500 (the last needs the per-address join bound lifted). Until then, judge a slow step by the access
log's `rt`.
