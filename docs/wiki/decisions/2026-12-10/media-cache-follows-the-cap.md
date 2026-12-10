# The local media copy follows the cap: no re-upload, sole copies included (owner, 2026-12-10)

The owner's media cache was ~900 MB and never shrank. He asked why the app does not re-upload a copy when the server no longer has it, then decided: *"Non, la copie locale suit la limite."* No re-upload before eviction; the cache obeys the limit the member chose, sole copies included.

**What it supersedes.** Points 2 and 3 of [media-retention-2026-12-06](../media-retention-2026-12-06.md) (re-upload before eviction; unconfirmed copies stay outside the cap) and items 8 and 9 of [2026-11-22](../owner-decisions-of-2026-11-22.md) (never evict a sole copy). The server's 90-day idle rule (point 1) is unchanged.

**Charter.** Principle 2 of [principes](../../../principes.md) (the essential is never lost) is the one this weighs against, and the owner accepts the cost: the server's retention is the product rule, and the device cache is a cache, not an archive. A copy the server has purged and the device evicts is gone. What keeps this honest is that the member sees the comparison the app makes (used / cap in Settings) and chooses the cap.

**What was built.** Every cached copy is evictable, LRU, until the cache fits; the only exemptions asked for were a "keep this media" mark and a pending upload, and neither exists in the cache bucket (no pin or offline pack in the app; a pending upload lives in the outbox). Copies with no ledger record are counted and evicted first. Enforcement also runs once at start-up. The settings row shows used / cap, measured on the ciphertext bucket the cap governs (the small association-logo bucket is not capped and is counted under local data). Details and the old measurement: [media-service](../../services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10).

**The owner's "100 MB".** The app offers only 250 MB, 500 MB, 1 GB and unlimited, and a stored value outside them is ignored with a warning and replaced by the 500 MB default; no build ever offered 100 MB. No option was added.
