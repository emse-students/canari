# A multi-media message WITH a caption is a folder pile

> **SUPERSEDED 2026-12-25 (owner report, Android 1.12.3, dark theme).** The folder tabs read as a stray
> strip of grey bubble above the photo (the tab colour is the bubble's, and the bubble no longer
> clipped), with the second photo's edge behind the first. A captioned stack is now ONE card, as
> [design-reference](../../frontend/design-reference.md) describes a media message with a caption:
> the front photo flush to the bubble's top corners at `--radius-bubble`, the count badge, nothing of
> the bubble visible around the media, and the bubble clips again (`overflow-hidden`, like a captioned
> single photo). `stackFolder`, the tabs and their hover lift were deleted. Restoring a peek needs a
> tab colour distinct from the bubble's and a read on a phone first. The rest of this page is history.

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

**The tabs lift on hover and while pressed** (owner, 2026-12-10): the nearest tab rises 1rem and
tilts -2deg, the second 2.125rem and +2deg, over .45s (`cubic-bezier(.2,.8,.2,1)`), only under
`motion-safe` (no motion with `prefers-reduced-motion`). A tap still opens the viewer. Two traps
avoided: the tabs are `pointer-events-none`, and while the pile is hovered a transparent zone above
it (`before:`, shown only on hover so it never steals a click from the row above) belongs to the
hovered box, so a lifted tab never leaves the pointer and the pile does not flicker. For the tabs to
rise out of the box, a captioned stack drops the `overflow-hidden` of the bubble and of the media
wrapper (the front photo clips its own top corners at the bubble radius).

## Known limit: the front photo's top corners

The front photo clips its top corners at a constant `--radius-bubble` (18px). In a grouped middle or
end bubble, or under a reply quote, the bubble's own top corner can be the 4px tail corner, so the
photo's corner is rounder than the bubble's there. Following it needs the bubble's shape class
threaded into the renderer; it is left out as not cheap, and read on the first alpha. The hover zone
height is derived from `stackFolder` (`hoverZoneRem`, the deepest lift plus the tilt allowance), and
`MessageBubble.captionedStack.svelte.test.ts` guards the missing `overflow-hidden`.
