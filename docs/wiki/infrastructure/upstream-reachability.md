# Upstream reachability - the report for a public name that stops answering

**Purpose**: tell people when a public name has no live connector (Cloudflare answers `530` with error `1033`) or otherwise stops answering. The edge itself is in [cloudflare-edge](cloudflare-edge.md).

## The mechanism

Two scripts and one job, `upstream` of `scheduled.yml` (no extra workflow; by hand, dispatch job `upstream`).

1. **The measurement**, `.github/scripts/upstream-reachability-report.sh`. Probes production (`/api/version`) and Le Cercle ([below](#le-cercle-is-watched-too)) from a GitHub-hosted runner (the question is what a phone asks), in parallel, with a recognisable User-Agent. A target is down only when three attempts, ten seconds apart, all fail. Each reading is classed, because the cause names who acts:

   | class | reading |
   | --- | --- |
   | `up` | 2xx |
   | `tunnel-down` | 530 whose body names Cloudflare's 1033 |
   | `unclassified-530` | 530 without a 1033: read the body |
   | `origin-failing` | other 52x, 502, 503, 504 |
   | `edge-refused` | a 4xx the edge wrote (`cf-mitigated`, a challenge page): the monitor is refused, not the name |
   | `unexpected` | any other status |
   | `unreachable` | no HTTP answer: a transport failure, never read as health |
   | `unhealthy`, `slow` | checked targets only ([below](#le-cercle-is-watched-too)) |

   Every reading carries its evidence (`server` and `cf-mitigated` headers, the first words of the body). It exits 0 whatever it finds (a finding is data) and 2 only when it cannot run.
2. **The decision**, `.github/scripts/upstream-issues.sh`. The report is an issue, not a red run (a red scheduled run reaches only whoever last edited the cron line; an issue reaches everyone watching, once). State is durable on GitHub, no clock involved:
   - the first failure of a target is a **suspect**, recorded in the body of ONE standing issue ("Upstream monitor state"; editing a body notifies nobody), so a rolling deploy never alarms;
   - the second consecutive failure opens **"Upstream NAME is down"**, naming the class, status and first failed reading;
   - while it is open the run stays green (one outage, one issue);
   - the first success comments the downtime and closes it; a success between two failures clears the suspect;
   - the run goes red only when the reporter cannot report: a refused `gh` call or a missing reading.
3. GitHub delays and drops cron slots (measured: 13 runs of about 240 `*/15` slots), so the slot is a request, not a promise: a late report, never a wrong one. The cron is `4,19,34,49` (off the hour, when slots are dropped), and the witness below covers a thin delivery. The job has its own concurrency group so a slow run never stacks.

Tests: `upstream-reachability-report.test.sh` (classes, edge evidence, parallelism, User-Agent), `upstream-issues.test.sh` (first failure opens nothing, second opens one, third changes nothing, success closes with the downtime, non-consecutive failures never alarm, a refused reading is blindness, a refusal is red, a dry run writes nothing), `upstream-monitor-freshness.test.sh`.

**A drill** without a real outage: dispatch job `upstream` with `upstream_targets` set to a `name|url` line that fails (twice, to pass the suspect step), then a healthy one. With `dry_run` ticked the decisions are printed and nothing is written.

## Le Cercle is watched too

No new job: two more targets of the same job, reported through the same issues. A target may carry a check, `name|url|check|budget_ms` (in `DEFAULT_TARGETS`):

| target | check | a good reading |
|---|---|---|
| `cercle` = `/api/health` | `health` | 2xx, body `{"status":"ok"}` with a numeric `schema`, within 3 s |
| `cercle-menu` = `/menu` | `page` | 2xx within 5 s |

- `unhealthy` is a 2xx whose body is not `status: ok` with a schema number (checked with `jq`); `slow` is a right answer over the budget (a target without a budget skips it). Le Cercle's health already answers 503 for a wrong schema, a read-only database or an unreadable file (`origin-failing`); `unhealthy` covers a 2xx that lies. A run reports the class, status and time of its last attempt; the evidence lists every attempt (`attempts=`) and `time=Nms budget=Nms`.
- `/menu` is the one unauthenticated page that reads the database and renders on the server, so the heaviest thing asked without credentials. Nothing authenticated is probed: **a credential in a scheduled job is a leak waiting to happen.**
- A slow or unhealthy answer needs all three attempts of a run to be bad. The issue is worded "is slow" or "is unhealthy" for those classes (still one issue per target).
- **Not seen**: a signed-in feature broken while health and menu answer; an outage shorter than two slots, or a slot GitHub drops.

## When the monitor is refused

From a GitHub-hosted runner the zones' bot challenge (`server: cloudflare`, `cf-mitigated: challenge`) refuses the runner's network for the gallery, dev and the legacy name, while each answers `200` to a phone. Such a reading is `edge-refused`, and `upstream-issues.sh` reports it as what it is: the monitor is blind to that name.

- two consecutive refused readings open **"Upstream monitor cannot read NAME"** with the evidence, never "is down" and never silence (while it is open, an outage of that name is reported by nobody, and the issue says so);
- a refused reading neither closes nor confirms an open "is down" issue: it saw nothing;
- any answer the name itself wrote (any class but `edge-refused` and `unreachable`) closes the "cannot read" issue with how long the monitor was blind.

**The project does not depend on a third party's setting.** The three names behind that challenge are declared in ONE list, `UNPROBED_FROM_RUNNERS` in the report script, each with its reason, printed on every default run as `not-probed` and never asked; every other name is probed (today production). To watch a name again, move it to `DEFAULT_TARGETS`. The `edge-refused` class stays for a name challenged later. **Working around the challenge from the probe (a browser User-Agent, a solver) is not an option**: it would be a monitor that lies about how it reads.

**What nothing watches from outside**: the gallery, dev and the legacy name. Only what runs in the estate covers them (the gallery's avatar path logs `is DOWN` / `is back`, a log line alerting nobody; dev's deploy checks its containers when it deploys). The owner accepted this gap (decided 2026-11-19, [decisions](../decisions/owner-decisions-of-2026-11-19.md)): nothing is built for it until he reopens it.

## Who watches the monitor

A monitor cannot report its own absence, nor can anything on the same scheduler. The witness is `.github/scripts/upstream-monitor-freshness.sh`, run by the `upstream-monitor-freshness` job of `ci.yml` on every push to `main` (a merge owes nothing to the scheduler). It reads the monitor's liveness clock, the completion time of the last successful `Public names answer` job:

- none within **12 hours** opens ONE "Upstream monitor has stopped reading" issue naming the last reading; the first push inside the window closes it; a refused `gh` call is red, never "fresh";
- 12 h is a report threshold, above the worst measured gap (7.2 h), so ordinary drops never alarm and half a day gone always does at the next merge;
- the run walk stops at the first run older than the window; the test holds the job name it reads equal to the `upstream` job's.

## The app does not keep asking a gallery known to be down

The report tells people; this half stops the amplification (an outage once produced thousands of `502`s and warnings an hour). `apps/core-service/src/users/upstream-health.ts` is the state, `avatar.service.ts` its user:

- **One classifier decides what proves an outage** (`classifyUpstreamFailure`): no HTTP response at all (timeout, transport error) or a gateway/edge status (502, 503, 504, Cloudflare 520-530). Any other status (400, 404, 410, 429, a 500 for one record, a redirect) is the gallery answering about that id and proves it is up; a local exception after an answer flips nothing. One bad face never blanks a salon.
- The state is cleared by the first answer of any status, including a late one from a request asked before the flip.
- While down, requests are answered `unavailable` (a `502` `no-store`; clients draw initials) without leaving the process, and **probes are spaced by a COUNT of skipped requests** (the n-th probe after 1, 2, 4 ... skips, capped at 64, reset on recovery). "One probe in flight" alone would not do: Cloudflare's 530 answers in milliseconds and requests rarely overlap. Traffic is the clock. A stale cached photo is not served during the outage (it would hide it).
- The transport timeout bounds a probe, and every path out of `admit()` reaches `recordSuccess`, `recordFailure` or `release`, each taking the admission it was given: only the probe frees the probe slot, so a late failure cannot admit a second probe.
- `avatar-presence` uses the same state and answers `null` while down (clients then ask each avatar, which short-circuits).
- **Reading an outage**: grep core-service's log for `gallery .* (is DOWN|is back)` (`Avatar gallery <url> is DOWN (<cause>)`, `... is back after Ns - M request(s) were answered without asking it`). Every avatar request still writes its one `[AVATAR]` line, a skipped one as `outcome=known-down status=502`.
- The state lives in the process (per replica, re-learned by one failed request after a restart): the right lifetime for "is this peer reachable from here now".

Tests: `upstream-health.spec.ts` (the state machine), `avatar-outage.spec.ts`. Le Cercle's `[MIGALLERY]` fetch needs the same treatment in its own repository, and its `upstream-health.ts` must stay in step with this one.

## What it does not do

It reads the public names from outside; it does not read any connector's own journal. On the tunnel's own drops (including the refused hypothesis that QUIC was the cause, and why no transport change is taken, owner decision), see [cloudflare-edge](cloudflare-edge.md#the-tunnel-drops-in-the-22h-band): the watch is this job's `tunnel-down` issue.
