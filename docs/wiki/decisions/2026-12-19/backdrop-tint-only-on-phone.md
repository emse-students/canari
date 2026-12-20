# On a phone the backdrop keeps its tint and draws no pattern (owner, 2026-12-19)

Reading on the phone: since the section backdrops, changing screens on mobile looks odd, the background drawings BLINK. The owner's answer, "Sur telephone seulement":
keep the section tint, drop the decorative drawings, on a phone only. Charter: **principle 6 (kindness)** and **7 (simplicity)**, nothing moves behind what one reads.

1. **Phone**: the tint (the blobs) is drawn, NO pattern node is rendered (not hidden: absent, so nothing is created or destroyed). **Desktop** (from 48 rem, the
   app's one `DESKTOP_QUERY`): tint and the five patterns, as before. The native Android and iOS apps are narrow windows, so they count as phone with no extra branch.
2. **The "Fonds decores" switch** still turns the whole layer off (and the translucent surfaces), as does reduced motion or reduced transparency.
3. **Cause of the blink**: the layer was `{#key section}` with an out-transition, so each navigation across sections destroyed the layer and created a new one (blobs and
   SVG patterns), with a 0 ms fade on a phone: a hard swap of every node. On a phone (and under reduced motion) the layer is now ONE persistent `div` whose `data-section`
   attribute changes; the tint is a pair of custom properties, so it switches in place. The keyed cross-fade stays on desktop only.

Mechanism and files: [section-backdrops](../../frontend/section-backdrops.md). The phone pattern slots, their `PHONE_MIN_Y` band and the stylesheet rules for them were deleted (nothing draws them). A phone in landscape or a tablet from 48 rem is "desktop" and keeps patterns and fade.
