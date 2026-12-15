# The local media copy follows the cap, and a reopened expired media is sent back (owner, 2026-12-10)

The owner's media cache was ~900 MB and never shrank. He asked why the app does not re-upload a copy when the server no longer has it, then decided: *"Non, la copie locale suit la limite."* No re-upload before eviction; the cache obeys the limit the member chose, sole copies included. After reading the history he refined it into *"Cache limite + renvoi a la lecture"* (second half, below).

**What it supersedes.** Points 2 and 3 of [media-retention-2026-12-06](../media-retention-2026-12-06.md) (re-upload before eviction; unconfirmed copies stay outside the cap) and items 8 and 9 of [2026-11-22](../owner-decisions-of-2026-11-22.md) (never evict a sole copy). The server's 90-day idle rule (point 1) is unchanged.

**Charter.** Principle 2 of [principes](../../../principes.md) (the essential is never lost) is the one this weighs against, and the owner accepts the cost: the server's retention is the product rule, and the device cache is a cache, not an archive. A copy the server has purged and the device evicts is gone. What keeps this honest is that the member sees the comparison the app makes (used / cap in Settings) and chooses the cap.

**What was built.** Every cached copy is evictable, LRU, until the cache fits; the only exemptions asked for were a "keep this media" mark and a pending upload, and neither exists in the cache bucket (no pin or offline pack in the app; a pending upload lives in the outbox). Copies with no ledger record are counted and evicted first. Enforcement also runs once at start-up. The settings row shows used / cap, measured on the ciphertext bucket the cap governs (the small association-logo bucket is not capped and is counted under local data). Details and the old measurement: [media-service](../../services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10).

**The owner's "100 MB".** The app offers only 250 MB, 500 MB, 1 GB and unlimited, and a stored value outside them is ignored with a warning and replaced by the 500 MB default; no build ever offered 100 MB. No option was added.

## The second half: a reopened media that expired is re-uploaded (owner, 2026-12-10, planned for 1.10.2)

*"Cache limite + renvoi a la lecture."* The cache code above stays as built. What restores principle 2 for any media that is looked at again is a re-upload on READ, not before eviction:

- When a member OPENS a media from the local cache and the server answers that the object expired by retention (tombstone reason `retention_expired` or `reel_expired`, HTTP 410), the device re-uploads the SAME ciphertext under the SAME media id. The original message heals and its 90-day clock restarts. The "touch on read" half already exists (`mediaTouch.ts`).
- NEVER for `manual_delete`, `reel_deleted` or `reel_moderated`: a deliberate deletion never comes back.
- Only a member of the conversation holding the copy may do it. Two devices racing is idempotent. It is only possible while the tombstone exists (90 days after the purge); after that the media is gone for good.
- With this, an evicted copy is safe once the server holds it again; a copy evicted while the server has purged it and never reopened within the tombstone window is lost, which the owner accepts.

Build and tests: [the backlog entry](../../backlog.d/media-retention-reclaim-and-legacy.md#p2---a-media-reopened-after-its-retention-expiry-is-re-uploaded-from-the-device). Not in #4713.
