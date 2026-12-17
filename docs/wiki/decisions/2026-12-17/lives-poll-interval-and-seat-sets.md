# Lives: one seat set per live, a poll interval the server tells, a card length from the media (lead brief 2026-12-17)

Charter: principle 7 (simplicity) and 4 (independence: the lives stay on our server, no outside service), principle 1 untouched
(no message is kept or read differently). All three are reversible and kept no new data about people.

- **One seat set per live, the host's set kept.** The entry's F1 offered a "host total" key; the host's set already is the
  cap's counter and is already swept by every take, so it stays and the per-live set is added beside it, written by the same
  script. A second total would need a second sweep. No migration, nothing in PostgreSQL.
- **`pollAfterMs` tiers: 1 s to 100 viewers, 2 s to 300, 3 s above** (`LIVE_POLL_TIERS`). The recommended option of the
  scaling page was a server-told interval without figures; the tiers are the smallest table that bounds the manifest's cost
  per second (viewers / interval) at about 100 polls/s. A choice, not a measurement. The client clamps to 0.5-5 s and an
  older server (no field) leaves 1 s, so installed clients from 1.8.6 are unchanged
  ([legacy-compatibility](../../legacy-compatibility.md) needs no row: the field is additive and optional).
- **Card length = max(arrival span, segments x 2 s).** The server cannot know a segment's media length (no column, and a
  migration to add one buys nothing the count does not); 2 s is the recorder's time slice.
- **Polling that stays, and why.** The manifest poll is the seat's lease renewal AND how a viewer learns of the next
  segment; the segment bytes are plain HTTP behind nginx's cache, so a pushed "segment N exists" would still need the
  viewer's lease renewal (a heartbeat) - a poll under another name. The live LIST is already pushed (`live-list-signal`).
  The broadcaster's chat loop rides the same manifest and follows the told interval.
- **Parked, not built:** the chat replay (stored chat, [open-questions](../../open-questions.md)).

## What it costs, stated plainly (review of 2026-12-17)

- **The rolling deploy lasts up to one 30 s seat lease.** A replica that predates the per-live set writes only the host's set;
  a new one writes both. During that window the viewer COUNTS shown are off (a new replica counts only the seats new
  replicas wrote; an old one keeps counting by prefix as before), and a seat is held in one set only. What is NOT left
  to chance: the end's purge reads `COUNT_LIVE_SEATS_PURGE_LUA` (the larger of the own set and the host's set counted by
  prefix), so it never reads 0 watchers while an old replica still serves some and never deletes segments under them; and a
  releasing close frees the host-set seats by prefix too. After one lease every live seat is in both sets and the counts agree.
  A second window of the same size applies to a ROLLBACK of this release.
- **The 3 s tier costs latency, above 300 viewers only** (the cap is 24 today, so nobody sees it yet). A viewer learns of a
  segment up to 3 s after it lands instead of 1 s and its buffer target grows by the same, so it sits about 4 s further
  behind the edge, and chat and reactions (which ride the poll) arrive in steps of 3 s. The 2 s tier (101-300) costs about half
  of that. One constant to change (`LIVE_POLL_TIERS`).
- **Replays already stored keep their old length.** `durationMs` is written once at publication; no backfill (the player
  re-measures the media at `endOfStream` anyway, so only the card's first display was short).
