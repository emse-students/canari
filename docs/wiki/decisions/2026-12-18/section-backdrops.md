# The decorated section backdrops: what the owner decided on 2026-12-17 and 2026-12-18

Taken by the owner after a trial on the real app with fictional data (nine sections, desktop and
phone, light and dark, three skins, scroll measurements). Charter: **principle 6 (kindness)** and
**7 (simplicity)** - a discreet, optional decoration that switches itself off for anyone who asked
their device for less; nothing is sold or tracked (principle 3). The mechanism is in
[section-backdrops](../../frontend/section-backdrops.md).

1. **One fixed backdrop layer behind the app**, a mix of the earlier directions A (soft colour blobs)
   and B (small outline patterns), **no big icon**. Each of the nine sections has its own tint: Feed,
   Agenda, Discussions, Communities, Mail, Games, CanaQuiz, Settings, Shop. Discreet.
2. **Translucent surfaces on the READING pages only**: Feed, Agenda, Games (minesweeper), CanaQuiz,
   Settings and Shop; about **84 % opaque in light, 80 % in dark**. Discussions, Communities and Mail
   keep opaque surfaces (two big panels edge to edge: nothing to show, and the trial measured extra
   long frames on a long thread). This **supersedes, for those six pages, the "every structural
   surface is fully opaque" line of [design-reference](../../frontend/design-reference.md#3-the-reference-surfaces---opaque-and-the-glass-is-only-a-hover-state)**.
3. **No blur.** The 6 px trial blur was invisible against so soft a ground and was the costliest
   variant on a long conversation.
4. **The same rendering on phone and desktop** (a phone shows little of it: cards fill the width).
5. **A "Fonds decores" switch in Settings > Preferences, ON by default.** Off as well when
   `prefers-reduced-motion` or `prefers-reduced-transparency` asks for less. No native bridge reads
   the platform's own reduce-effects option: the media queries are how each platform says it.
6. **Light mode was too faint** in the trial. Raised as far as contrast allows, every text at or
   above 4.5:1; the numbers are on the wiki page and computed by a test from the tokens.
7. **Desktop only: a 200 ms opacity cross-fade between two sections' backdrops.** The SVG is never
   animated; under reduced motion, and on a phone, there is no transition.
8. **The dark Agenda tint is retouched**: the trial's coral turned brown on black; it is now a cooler
   coral, and the dark Feed rose is pulled toward magenta for the same reason.

What the owner did not decide, taken here as the recommended and reversible option: the exact hues
and the five patterns of each section, the 55 % / 26 % pattern strengths, and "no pattern under the
rail" (a gutter share of what is right of the 6 rem rail).

9. **(Later on 2026-12-18) Darken the light `--text-muted` a little, then raise the light backdrop as far as contrast allows.** Not applied as worded: the design reference's measured light value is the current `#65686c`, so there is no measured darker value to adopt ([contrast](../../frontend/section-backdrops.md#contrast-computed-backdropcontrasttestts)). The light backdrop already runs at the strength the unchanged token allows. A new value is a new decision.
10. **(Review, 2026-12-18) Navigation bars and sticky chrome stay opaque** on the reading pages, and so does the Minesweeper replay page.
