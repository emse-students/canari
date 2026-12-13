# Pinch to peek on post photos (owner, 2026-12-13)

Reported by users: a post's picture cannot be zoomed. Since 2026-11-26 a tap on any post picture opens the CanaReels viewer, which recognises a two-finger gesture and ignores it; the zoom lives only in the media lightbox. Charter principle 1 (your messages are yours) and 7 (simplicity): the photo you are looking at can be looked at closely, with no viewer to open and nothing left zoomed.

The owner's three decisions:

1. **Instagram's pinch-to-peek**, in the feed AND in the CanaReels viewer: two fingers on a PHOTO enlarge it under the fingers, it follows them (scale about the pinch centre, translation follows the midpoint), drawn ABOVE everything. On release it animates back into place. Nothing stays zoomed, and no viewer opens.
2. **Photos only.** A video keeps its current behaviour.
3. **Every post type**: a lone photo, grid or carousel cells, a pile, association posts.

How it is built, and what it must not break: [posts](../../frontend/modules/posts.md#pinch-to-peek-on-a-photo-owner-2026-12-13).
