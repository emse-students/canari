# Owner answers of 2026-12-13, afternoon

Four decisions on P3 entries of the `1.10.2` plan.

1. **A released post's media follows the admin "idle file" setting** (charter 6, kindness: one rule
   for what the platform keeps). `POST /api/media/internal/retention-class` stamps `idleRetentionMs`
   (from `retention_idle_file_days`) on an object it moves INTO `ephemeral`, as an `ephemeral` upload
   is stamped; an object already `ephemeral` keeps its stamp. The setting's label names released post
   media, [retention-settings](../../retention-settings.md) and the Art. 30 register (C6) say so.
2. **Closed as won't-do: a private-salon administrator who never joined is not told live.** Cosmetic,
   heals at the next load; a fix needs a new contentless server signal. Noted in
   [channel-encryption](../../protocols/channel-encryption.md).
3. **Closed, cost accepted: the history stream's arrival filter reads more than it serves.** Bounded by
   `HISTORY_STREAM_MAXLEN`; the cursor-instant shortcut is unsafe, the safe one needs an arrival id in
   stream order. [history-reconciliation](../../protocols/history-reconciliation.md).
4. **Recorded only: a one-time permission kills the app on the save dialog.** The owner chose option 1
   (request the permission persistently, keep the save dialog) over the recommended MediaStore option.
   The entry stays open for its builder.
