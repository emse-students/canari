## P2 - A post's pictures and videos: the layout from one to many, designed (owner, 2026-11-15)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Owner, 2026-11-26 - THE UNIFICATION, the reason being "Globalement, je veux une app homogene"** ([decisions](../decisions/owner-decisions-of-2026-11-26.md), items 1, 2, 3 and 5): the same thing looks and behaves the same everywhere. To build, in `1.9.0`:

- **BUILT (2026-12-06, PR of the `post-single-viewer` branch) - ONE viewer for every post: CanaReels (`ReelViewer`)**, whatever is tapped - a photo, a video, the "+N". `MediaLightbox` is no longer used for a post ([posts](../frontend/modules/posts.md#one-viewer-for-every-post-canareels-owner-2026-11-26-built-in-190)). The rail carries the picture's save and an information button (`MediaInfoPanel`, shared with the lightbox).
- **ONE control set** in full screen: a thin draggable scrubber, tap = play or pause, long press = pause, the time shown while dragging. The conversation viewer takes it too, and keeps its own shell ([video-player](../frontend/modules/video-player.md): it is not folded into the reel pager).
- **BUILT (2026-12-06) - Stop at the edge**: no wrap past the last or the first media; a "3/9" counter and dots showing the position, display only plus swipe (the recommended option, taken as reversible).
- **Remove the duplicate paths** the inventory found: `MediaLightbox` for posts; the `lightbox` and `conversation` `VideoPlayer` variants converging on one; `BlurredBackdrop` against `ReelBackdrop` (one backdrop); `PostHeader` against the `ReelSlide` author line (one author-and-date line); `PostActions` against `ReelActionRail` (one placement of share).

Shipped ahead of it in `1.8.3` (not part of this entry): the post page's full text, the moderation preview's single-post reel, the comment picture's titled viewer, the grid viewer's Download, one date (`publishedAt`), post audio in the voice-note player.

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

**Owner, 2026-11-19:** a post with several pictures or videos shows a CAROUSEL with a counter (as
Instagram); a single one shows at its own shape ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

The second half of the owner's decision "Une seule famille de cartes" of 2026-11-15. The first half
shipped as the card zone - one card family for every non-media attachment, the fixed order text,
media, cards, poll, action bar, a form drawn once, the hero for a lone attachment
([posts](../frontend/modules/posts.md#the-card-zone-one-family-a-fixed-order-owner-2026-11-15)). What
is left is the media block itself, which the owner asked to be thought through: *"un truc beau,
coherent et pratique"*.

What exists ([posts](../frontend/modules/posts.md#several-media-square-cells-and-a-n-past-four-2026-10-05)):
one picture at its own shape under the `--media-max-height` ceiling; two side by side; three as one
large square and two stacked; four as 2x2; more as 2x2 with a "+N" veil; every cell square, a video
cell cropped; the viewer swipes through all of them; a tap on a video opens the CanaReels viewer.

To decide and build, against Instagram for the feed and the Messenger/Facebook numbers of
[design-reference](../frontend/design-reference.md):

- one to five-plus pictures: keep the grid, or a swipeable carousel with a counter (Instagram), and
  where the "+N" belongs; the feed and the post page may differ;
- portrait, landscape and square: the first picture's shape setting the block, or a fixed 4:5;
- a video in a grid: its poster, a duration badge, muted autoplay or not;
- the after-shots owed for: a lone image, 2, 3, 4 and 6 images, a mix of image and video, at 390 and
  1080 px.

**Reading owed on both phones (the unification above):** tap a lone picture, a lone video, a grid cell and the "+N" of a 6-picture post and of a picture-plus-PDF-plus-poll post; swipe to both ends (no wrap), read the "3/9" counter and the dots on the media's bottom edge; close returns to the feed at the same place; **the rail's save on a picture (a file lands in the gallery or Downloads, named as posted) and on a video (still the gallery), and the information button on a picture, a video and a carousel media (publisher, date, name, size, pixels), closed by its X and by Back before the viewer.**

Reading owed with it, on both phones: the card zone of the first half (a lone link, a lone PDF, the
combined post of the 2026-11-15 shots), feed and post page.
