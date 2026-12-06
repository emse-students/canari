## P2 - the media cache never learns whether the server still holds a sole copy

target: 1.9.1

**Decided by the owner, 2026-12-06** ([open-questions](../open-questions.md#should-the-media-caches-sole-copies-count-against-its-cap---decided-owner-2026-12-06), facts in [media-service](../services/media-service.md#why-a-device-stays-over-its-cap-and-what-the-log-says-about-it-2026-11-28)): a device over its cap by its sole copies caches nothing new.

Build: the device asks the server, in the background, whether it still holds each sole copy. A confirmed copy becomes evictable. An unconfirmed one stays outside the cap, so the cap bounds only what it may evict. A copy the server no longer has is REPORTED with an accusing log, never dropped silently. A sole copy is never evicted blindly (charter principle 2).

Open: the owner asked how this stays bounded once the server's own copies expire; the measurement is in progress, and the answer lands on the media-service page before this is built.
