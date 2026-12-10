# A multi-media message WITH a caption is a folder pile

Owner, 2026-12-10, after seeing a mock-up (variant F). Several photos sent with a caption used to
fall back to one image with a count badge. Now: the first photo whole in front, the next ones
(up to 2 visible) straight and slightly narrower, only their top edge peeking ABOVE it like folder
tabs, the count badge kept, the caption in the same bubble directly under the front photo. A tap
opens the viewer on photo 1 as before.

**Without a caption nothing changes**: the loose fanned pile of
[one stack per send](../2026-12-09/media-of-one-send-show-as-one-stack.md) (`stackSheets`, turned
sheets) stays. The owner first asked for the folder everywhere, then cancelled that the same day.

Mechanism: `stackFolder(count)` in `frontend/src/lib/utils/chat/mediaBatchGrouping.ts` is pure and
returns the tabs (each 4% narrower per side than the one in front, 0.5rem of edge apiece) and the
height to reserve. `MessageMediaRenderer` draws them when `bleed` (a caption) and pads the wrapper
with that height (`padding-top`), so nothing is measured: the row's height is fixed before any byte
lands and the tabs stay inside the bubble's own box, never over the row above. Colours and radius
are tokens (`bg-cn-surface-alt`, `bg-control-fill`, `border-cn-border`, `rounded-t-2xl`), so light
and dark follow the theme.
