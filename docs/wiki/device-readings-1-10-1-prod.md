# The production and school-mail readings before the 1.10.1 stable (2026-12-11)

Buckets G (production, read-only) and F (school mail) of [the readings campaign](readings-campaign-1-10-1.md).
Everything here is read-only: `SELECT` under `default_transaction_read_only=on` and `docker logs`
counts on the production estate, no restart, no write. Aggregates only; no user, session or device
id is recorded. **The retained window is short**: each service's container restarted at the
`1.10.0` deploy (core-service 2026-12-10 03:27 UTC, chat-delivery 2026-12-10 to 12-11, dev 2026-12-11 10:25 UTC),
and a container's log goes with it, so the production window is about 34 h, not a week.

| Entry | Verdict | Evidence |
| --- | --- | --- |
| Native client signed out as a replay (P1, production) | **PASS, closed** | `replay detected` lines in the window: **0** (so zero `protocol=clock currentReceivedAgo=never`). `Refresh answered from the previous token`: **8**, all `protocol=receipt`; 4 with `rotatedAgo` over 60 s (309 s to 24290 s: the lost answer, answered instead of signing the phone out) and 4 inside 60 s (16 s to 50 s: the sibling race). `DELIVERY_ALREADY_RAN`: 0 in core, gateway and delivery. |
| A Welcome sent again is published once | **OPEN** | `DELIVERY_ALREADY_RAN` on production chat-delivery: **0** over ~22 h, with 605 `[WELCOME]` lines but no re-send path hit. The zero branch of the procedure applies: a dev web seat must re-send a Welcome, which needs the cross-client harness (bucket C), not read-only access. No `arrived twice` is readable server-side. |
| Restore signing origin, production half | **PASS, closed** | `[RESTORE] key registered`: **4** in the window (3 with `cloudBackup=true`, 1 false), against the one accepted Android signing origin the boot line prints (`origins=1`); `registration refused ... origin`: 0. `restore_credentials`: 138 rows, 4 created in the last 40 h. A build whose origin disagreed would register nothing. |
| Rows before ratchet, `[ROW_HEALTH]` | **OPEN** | The route is mapped on production (`POST /api/mls/row-health`) but **0** `[ROW_HEALTH]` lines in ~22 h, and dev (restarted 3 h ago) has 0: no withheld-ack episode or poison row has occurred to be counted, so neither the dev PASS shape (reporter, platform, errorName) nor a weekly rate can be shown. Retake it after a week of production, or when a bench run produces an episode. |
| Signed-out iPhone sends no refresh | **FAIL, turned into a defect** | `x-canari-refresh=absent`: **92** in ~34 h; 28 from an iPhone, of which 23 are native builds older than the fix, 2 are Safari on the web and **3 are native `client=1.10.0`**. Entry [p2-an-ios-1-10-0-build-still-sends-a-refresh-without-a-credential](backlog.d/auth-refresh-sign-out-and-sessions.md#p2---an-iphone-on-1100-still-sends-a-refresh-with-no-credential-to-production), `1.10.2`. The remaining 64 are web tabs and Android builds where a cookie can exist. |
| Alumni merge, Le Cercle top-up follows the target | **PASS, closed** | `webhook_deliveries` with `userId='[deleted]'` and `status<>'delivered'`: **0 rows**; all 116 deliveries are `delivered`. |
| Live replays kept three days | **OPEN** | `lives`: **0** rows, `live_segments`: 0, `live_replay_cap_evictions`: 0, `posts` with `kind='replay'`: 0. No live has ever been broadcast on production, so expiry and bytes have nothing to measure; a read-only count cannot create one. It needs a live on production (a write by a seat, the lead's or the owner's decision). |
| School mail: the relay keeps places for screens (F) | **OPEN** | The takeable part is read: dev chat-gateway (restarted 3 h ago) and production (34 h) hold **0** of `hold their 300 places of 400`, `holds its 400 connections in all`, `watch_share`, and 0 `MAIL-RELAY` lines at all. The Mail tab of a client with a real mailbox is unread: the test accounts have no mailbox ([device-verification](device-verification.md)). The owner would need to open the Mail tab with the school mailbox on a dev build for a few minutes and keep the app open. |
| School mail: the iPhone periodic mail check (F) | **OPEN** | The bench accounts have no mailbox. The owner would need to enable "Notifications de nouveaux mails" on the iPhone with his school mailbox on a dev build, suspend the app, and have a school mail sent to him. |

Closed: 3 entries deleted, 1 turned into a defect (`READING_CEILING` 114 to 110). Open after this
sitting: 3 of bucket G, 2 of bucket F.
