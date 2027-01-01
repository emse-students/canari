# Slow links: the post photo setting stays, C4 is closed, the lower-bitrate video rendition waits for a reading (2026-12-29)

**Decision (lead, reversible; the first item is the owner's, 2026-12-28):**

1. **Photo size stays at 1600 px, quality 0.85** (owner, 2026-12-28, "Garder le reglage actuel", after
   `tools/photo-quality-measure`: 101 KB shipped against 160 KB at 1600/0.92 and 182 KB at 2048/0.85).
2. **C4 is closed, not built.** The key-package path reading its device list once would save 2 RTT per boot inside
   MLS key-package code, and `register-device` answering the published count does not fit: the count is needed
   before the mint, `register-device` comes after it
   ([key-package-pool](../../protocols/key-package-pool-empty-warn.md)). The cost is not worth the risk to MLS code.
3. **The lower-bitrate video rendition is not built** until a reading shows that video is the bottleneck on a
   slow link. The honest load already holds a video until it can play
   ([video-player](../../frontend/modules/video-player.md#a-link-slower-than-the-video-one-honest-load-2026-11-11)),
   and a transcode (where, which bitrates, how the player chooses) is a design no measurement asks for yet.
   Reopened by a reading: a throttled-link run where the hold exceeds what a user waits for a reel.

**Charter.** Principle 7 (simplicity) and 2 (the essential is never lost): no new surface in MLS code or the media
pipeline for a saving nobody measured.
