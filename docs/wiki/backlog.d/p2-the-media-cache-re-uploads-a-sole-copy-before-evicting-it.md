## P2 - the media cache evicts a sole copy without knowing the server still holds it: re-upload before eviction

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Decided by the owner, 2026-12-06**, on sourced evidence ([decision record](../decisions/media-retention-2026-12-06.md), [open-questions](../open-questions.md#should-the-media-caches-sole-copies-count-against-its-cap---decided-owner-2026-12-06), facts in [media-service](../services/media-service.md#why-a-device-stays-over-its-cap-and-what-the-log-says-about-it-2026-11-28)): a device over its cap by its sole copies caches nothing new, and the server purges a copy idle for 90 days (kept, as Matrix/Synapse does).

Build: a device evicts a local copy only after it has confirmed, in the background, that the server still holds it, or after it has re-uploaded it. Until then an unconfirmed copy stays outside the cap, so the cap bounds only what it may evict. A copy the server no longer has is re-uploaded from the device and REPORTED with an accusing log, never dropped silently; a sole copy is never evicted blindly (charter principle 2). No app documents this mechanism, so the design is written on the media-service page before it is built.

Open: how the cache stays bounded once the server's own copies expire. The first expiries are due around February 2027; the measurement continues until then.
