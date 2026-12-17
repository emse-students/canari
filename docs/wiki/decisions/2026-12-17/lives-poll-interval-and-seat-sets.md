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
