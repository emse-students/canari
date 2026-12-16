# Production evidence for the 1.10.1 readings of features already shipped (owner rule (c), 2026-12-12)

Owner rule (c) of [the decision](decisions/2026-12-12/readings-the-owner-counts-as-done.md): a reading for a
feature already shipped in an earlier stable is closed when read-only production logs or counts show the path
really used N times with zero error lines and no report. Everything here is `docker logs` counts and `SELECT`
under `default_transaction_read_only=on` on the production estate: no write, no restart, no setting. Aggregates
only; no user, device, session id or address is recorded. Taken 2026-12-12 by the lead's reading worker.

**The window is short, and it differs per source.** A container's log goes with its restart. media-service,
social-service and core-service hold 2026-12-10 03:27 UTC to 2026-12-12 15:29 UTC (about 60 h, the `1.10.0`
deploy); chat-delivery holds 2026-12-11 12:48 UTC onward (about 27 h); production MiConnect (authentik) was
restarted onto `2026.11.0` at 2026-12-11 01:01 UTC (about 38 h on 2026.11, the earlier lines on 2026.8.6 serve
as the baseline). SQL counts reach back as far as the rows do. Where the window shows no use the entry stays.

Each feature's PR was confirmed in a stable at or below `1.10.0` with `git tag --contains` before its line was read.

| Entry | First stable | Evidence | Verdict |
| --- | --- | --- | --- |
| Institution rights count | `1.8.6` | 6 institutions, 21 member rows: 7 hold `MANAGE_MEMBERS` (6 on 2026-12-02, one row created since 2026-12-03), 20 hold `POST_AS_ASSO`, **0 hold `MODERATE` and 0 hold any BDE-only flag** (`VALIDATE_EVENTS`, `MANAGE_ASSO`, `MODERATE`). | **PASS, closed**: no institution row holds `MODERATE`, so none can be one the platform admin did not seat; the one new manager row is the right being used. The week-after count was dropped by rule (a). Entry deleted. |
| Question put to a form left open: the day-one claim count | `1.8.0` | First sweep on 2026-11-25 claimed **7 forms** (13 people, 22 bell rows), the 7 forecast on 2026-11-21; one more form claimed on 2026-12-09 (4 rows). **0 duplicate rows** for one form, one question and one person; 8 forms carry a `staleAskedAt` in all. `[STALE-OPEN]` ERROR or `failed=` lines in the retained window: **0**. | **PASS, closed** (the only item left was the production count). The log of the 2026-11-25 sweep itself is gone; its outcome is read from the rows. Entry deleted. |
| Forms cash hold announced (cash half) | `1.8.0` | `form_cash_expiring` bell rows: **3**, on 3 distinct forms for 3 distinct people (2026-12-05, 12-06, 12-08), **0 duplicates** (one notice per form and person), all 3 read. The sweep ran **60** times in the retained window, `cash reminders due: 0` each time, **0 error lines**. | **PASS, closed**: the path was used three times on production, once each, and the idempotence holds. Entry deleted (the Lydia halves were closed as passed on 2026-12-11). |
| Authentik 2026.11 sign-ins (first stable `1.9.0`) | `1.9.0` | On 2026.11 since 2026-12-11 01:01 UTC: **250** `authorize` answers 302, **75** CAS source callbacks, **123** token answers 200 (1 answered 400), **13** completed sign-out flows (`end-session` then the invalidation flow), **13** enrolment flows. Worker: **0** `Failed to decode task`; one `critical` consumer line at 01:00:03, under a minute before the restart, when the database connection dropped (the upgrade itself). Server: **7** `Authentication Failure` warnings at the CAS callback, every one a stale or missing OAuth `state` (a reloaded or bookmarked callback), against **28** on the 2026.8.6 lines (the same 13 % and 9 % of callbacks): no regression, no 5xx on a sign-in route. | **PASS for items 1 and 4 (production half), narrowed**: the CAS sign-in, the sign-out and the worker's queue are used by real people on 2026.11 without a failure that the old version did not also show. What stays: item 2, the passing sign-in ended from Canari on dev (the log does not tell a passing visitor from another). |
| Community notice goes when read elsewhere | `1.9.0` | chat-delivery (27 h): **65** `type=channel_read` pushes, **65 sent, 0 failed**, 0 error lines; Android and iOS both addressed. | **STAYS OPEN.** The server half is exercised, but what the reading proves (a banner leaves the shade, a middle message keeps it, the iPhone's late-landing banner) happens on the phone and no server line shows it. |
| Universal search | `1.10.0` | social-service: **81** `[COMMENT_SEARCH]` answers over the window, **0 error lines**. | **STAYS OPEN.** The items left are device-side (accented word, jump to a far message, a comment a second account cannot see, recents, the local-index line); a server count proves none of them. |
| Campus trend for a displayed post shows nothing; trends and the daily cap | `1.8.0` / `1.8.3` | `campus_trend` bell rows: 8516 in all, **1010 since 2026-12-01**, none in the retained window; no trend push in chat-delivery. Caps hold in the data: over 151 user-days of `engagement_push_days` since 2026-12-01 the largest daily count is **3** (0 above), and in `campus_trend_weeks` the largest weekly count is **2** (0 above, 1054 user-weeks). | **STAYS OPEN.** No trend push in the window, and the withholding (`[SEEN_TREND]`) is a client decision with no server line; the cap evidence is recorded but the push-once and liked-by lines are not. |
| New-device alert posted once | `1.6.1` | `new-device key(s) held` lines in any service: **0**. | **STAYS OPEN**: no use in the period. |
| PIN reset attempt fence | `1.8.6` | `[PIN_RESET]` lines of any kind in social, core, chat-delivery, gateway: **0**. | **STAYS OPEN**: no use in the period. |
| A report notice reaches a moderator | `1.8.5` | `admin_report ... told to N of N handler(s)`: **0** (687 `[ADMIN_QUEUES]` lines, all count reads and one alumni recount; no report arrived). | **STAYS OPEN**: no report in the period. |
| A shared iPhone rings only the signed-in account | `1.8.4` | `[PUSH_REGISTER]` in chat-delivery: **481** registrations (350 and 131 at LOG, 0 error lines) and **1** takeover, which is the SAME-user branch (a new device id replaced that user's old row), not the different-user takeover this reading needs. | **STAYS OPEN**: the different-user takeover did not occur in the period. |
| An upload over 8 MiB crosses a release | `1.9.0` | The legacy chunk route's `Chunk upload ... completed`: **0**; `could not be` ERROR: **0**; `not removed` WARN: **0**. The newer session route did run: **4** `Upload session ... completed`, **3** expired. | **STAYS OPEN**: the chunk route was not used in the period. |

## Found on the way

Two defects and one known pattern, none in the candidates above.

- **media-service logs an ERROR when a download's client has gone** (fixed in 1.10.2,
  [media-service](services/media-service.md#a-download-whose-reader-already-left-2026-12-12)): **2** `ExceptionsHandler` ERROR lines
  `Cannot pipe to a closed or destroyed stream` from `download()` (2026-12-10 17:47 UTC and 2026-12-11 15:34 UTC), beside **5** `the store stream
  failed: Error: aborted` and **5** `the download stream failed after its head` WARN lines. Seven aborted downloads in 60 h is a client closing a tab; the
  ERROR is the visible end of the one that arrived after the response closed.
- **The `1.10.0` restart window reads as errors on one boot** (existing entry
  [the Sky handoff boot read](backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md#p3---core-services-boot-read-of-skys-handoff-access-timed-out-against-miconnect-once-2026-11-20)): at 2026-12-11 01:01:08 UTC, 11 s after MiConnect restarted onto
  2026.11, social-service logged three `[HANDOFF_ACCESS] ... could not be read` ERROR lines (the three sites) and a `[MICONNECT_SYNC] 3 failed reads in a row`
  ERROR, every one a `502` from the identity provider that was starting; the next sync (2026-12-12 01:05 UTC) scanned 631 and changed 0 with `errors=0`.
  The release restarts the identity provider and its readers in the same minute.
- **`LYDIA-READINESS ... reverted`** ERROR: 3 lines in social-service, a shop answering an error to the readiness probe; its own entry owns it.
