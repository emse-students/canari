## Reading owed - media load priority: scroll back through a conversation with several videos on a phone

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-06 ([media-service](../services/media-service.md#loading-order-what-the-gate-decides-when-a-conversation-scrolls-2026-12-06)): the media gate orders by visibility, distance, class and size, holds a slot to the end of the body, and a video over 6 MB waits for a tap. The numbers in the pull request come from a synthetic link; what is owed is the real one.

The reading that closes it: on the Mi 9T, over the dev conversation with several videos and photos, scroll up from the bottom. Photos on screen appear before any clip; at most one clip downloads at a time (log: `[request-gate]`); a clip over 6 MB shows its size and a play button, and a tap loads it; a clip already seen (cached) loads by itself; scrolling far past a row whose clip is still on its way logs `abandoned by its last holder`. Also read the tap button's look on the web and on the iPhone.
