# Decorated section backdrops (owner, 2026-12-17/18)

One layer (absolutely positioned to fill the shell, first in it) behind the whole app: soft colour blobs and five small outline patterns, tinted per
section, with the cards of the pages one reads slightly translucent over it. The owner's decisions
are in [2026-12-18](../decisions/2026-12-18/section-backdrops.md) and [2026-12-19, every page](../decisions/2026-12-19/backdrops-on-every-page.md); this page
is the mechanism and the measurements.

## Where things are

| What | File |
| --- | --- |
| Pathname to tint, and whether the page is "reading" (the ONE route table, and the plain list) | `frontend/src/lib/backdrop/backdropSection.ts` |
| Setting AND reduce-motion / reduce-transparency to "drawn or not", the 200 ms fade | `backdropPolicy.ts`, wired by `backdropStore.svelte.ts` |
| The five patterns of each section, their places | `backdropMotifs.ts` |
| The layer (nodes only) | `components/layout/SectionBackdrop.svelte`, first child of `.app-shell` in `routes/+layout.svelte` |
| Tints, strengths, the translucent rule, the reduced-less guard | the last block of `frontend/src/app.css` |
| The switch | Settings > Preferences "Fonds decores", `settings.sectionBackdropsEnabled`, key `canari_section_backdrops_enabled`, ON when unset |

Nine sections: Feed `/posts`, Agenda `/calendar`, Discussions `/chat`, Communities `/communities`,
Mail `/mail`, Games `/games`, CanaQuiz `/canaquiz`, Settings `/settings`, Shop `/shop`, **plus one `neutral` tint** for the pages with no parent section.
**Every signed-in page has a backdrop** (2026-12-19): `BACKDROP_ROUTES` in `backdropSection.ts` maps each route prefix to a tint and to "reading" or not, `PLAIN_PREFIXES`
lists the bare ones (login, auth, legal, camera, `/f`, `/q`, `/vss`, `/dev`, the SSR shell, `.well-known`), and a test fails on a route directory in neither.

| Route | Tint | Cards |
| --- | --- | --- |
| `/posts`, `/post`, `/lives` | Feed | translucent |
| `/live-reports` | Feed | opaque |
| `/calendar`, `/events`, `/timetable` | Agenda | translucent |
| `/chat`, `/g` (group invite) | Discussions | opaque |
| `/communities`, `/c` (invite) | Communities | opaque |
| `/associations`, `/institutions` | Communities (the theme's key only: a visual grouping, no link between a community and an association, [decision](../decisions/2026-12-24/communities-are-autonomous.md)) | translucent |
| `/mail` | Mail | opaque |
| `/games`, `/canaquiz`, `/settings`, `/shop`, `/account` | their own | translucent |
| `/notifications`, `/dashboard`, `/profile`, `/search`, `/help`, `/directory`, `/documents`, `/lists` | neutral | translucent |
| `/forms`, `/bookings`, `/admin` | neutral | opaque |
| `/profile/me/...` (own editors), and any path with a `new`, `edit`, `create`, `launch`, `manage`, `export` or `members` segment | its tint | opaque |
| `/login`, `/auth`, `/legal`, `/camera`, `/f`, `/q`, `/vss`, `/dev`, `/app-shell`, `/`, `.well-known` | none | - |

The neutral patterns are a bell, a person, a magnifier, a compass and a book.

## How it is drawn

- **Blobs**: three radial gradients (two on a phone, along the top) on one `div`, painted once.
  **Patterns**: five inline outline `svg`s per section, positioned by custom properties; on a
  desktop width they sit in a gutter measured from the right of the 6 rem rail, a phone draws none (below). No animation, no filter, no `backdrop-filter`, no image
  download (about 1.5 KB of path data per section, in the bundle).
- **The layer is positioned at `z-index: 0`, first in the shell, and the shell is NOT an isolated
  stacking context**: `isolation` would have turned the shell into one z-level and put every shell
  banner under any portalled sheet. The content column is `z-10`, the rail and banners have their
  own rungs, so the layer is under all of them.
- **Patterns keep out of the header band (alpha 3 reading, 2026-12-18)**: no desktop slot is above `DESKTOP_MIN_Y` (30 % of the layer), because a pattern behind a page title or subtitle on bare ground reads as drawn over it (`backdropTokens.test.ts`). A banner tinted with a translucent colour (the Agenda's moderation banner) shows the pattern through it, so such a banner mixes its tint into `--cn-surface-solid` instead.
- **Navigation and sticky chrome stay opaque** (review, 2026-12-18): `header`, `nav`, `.sticky`, `.fixed` and `.app-nav-rail` take the solid surface back, as do dialogs, menus, listboxes and fields, because with no blur scrolled text would ghost through a bar. The Minesweeper replay page and every place that paints TEXT with the surface colour use `--cn-surface-solid` too.
- **Translucency** is one rule on `.app-shell[data-backdrop-surfaces='translucent']`: it overrides
  `--cn-surface` and `--cn-surface-card` (so the ~500 `bg-cn-surface` and `bg-(--cn-surface)` sites
  follow with no edit) and re-points `--color-cn-surface` / `--color-cn-card`, which the theme
  declares at `:root` and would otherwise keep the opaque value. `--cn-surface-solid` and
  `--cn-surface-card-solid` keep the opaque colours; a `role=dialog|alertdialog|menu|listbox`,
  `aria-modal`, `input`, `textarea` or `select` inside the shell puts them back. Banners are built
  from `--cn-surface` at `:root` and stay opaque by construction.
- **Off** (setting off, reduced motion, reduced transparency): the layer is not rendered and the
  attribute is absent. `app.css` repeats the two media queries (layer `display: none`, surfaces
  opaque) so the first frame, before the script runs, already honours them. `prefers-contrast: more`
  is not read. iOS WebKit exposes no `prefers-reduced-transparency`, so a native bridge carries that option ([below](#reduce-transparency-on-ios)).
- **Cross-fade**: `transition:fade|global` on the keyed layer, duration `backdropFadeMs`: 200 ms
  from 48 rem of width, 0 on a phone and under reduced motion. Opacity only.
- **A phone draws the tint and NO pattern** (owner, 2026-12-19, [decision](../decisions/2026-12-19/backdrop-tint-only-on-phone.md)): the patterns blinked when changing screens.
  `backdropState.desktop` (the 48 rem query) gates the pattern nodes, so none is rendered on a phone or a native phone app. **A phone in landscape or a tablet at 48 rem or more counts as desktop** and keeps the patterns and the keyed fade. Where the fade is 0
  (phone, reduced motion) the layer is ONE persistent `div` whose `data-section` changes, never a `{#key}` re-creation; the keyed fade survives on desktop. Tested in
  `SectionBackdrop.svelte.test.ts`.

## Contrast (computed, `backdropContrast.test.ts`)

`--text-muted` is #65686c: 4.97:1 on the light ground (#f0f2f5), so a mid-tone blob would break 4.5:1
for grey text on the bare ground above about 5 % strength (the trial's 5 %). **The light tints are
therefore the section hue lightened to a luminance of 0.805**, at which the grey text keeps 4.55:1
even at full strength under two overlapping blobs; the strength is then free (100 %, the Shop 70 %).
Compared with the trial that is a colour shift of about 16 to 36 RGB units at the blob's peak instead
of 7 to 15. The patterns keep the saturated hue (55 % light, 26 % dark).

Worst ratio over the ten tints, per case (model: two blob peaks overlapping, a pattern stroke on
top, the card over that; the dark blobs are 15 %; tokens read by selector from `app.css`):

| Case | Light | Dark |
| --- | --- | --- |
| muted text on bare ground | 4.55 | 5.85 |
| main text on bare ground | 16.56 | 9.85 |
| accent text (links, counters) on bare ground | 4.55 | 8.68 |
| muted text on a translucent card (84 % / 80 %) | 4.91 | 7.76 |
| main text on a translucent card | 17.86 | 13.07 |
| muted text on a translucent feed card | 4.91 | 7.03 |
| accent text on a translucent card | 4.91 | 11.53 |

**Darker light `--text-muted` (owner decision, 2026-12-18): NOT APPLIED, and why.** The owner asked to darken it "to the measured Messenger value" of this page, but the page's measured light value IS the current one: `rgb(101,104,108)` = `#65686c` (see the quote text rows of the reply-bubble table). No darker value is measured anywhere, and one must not be invented, so the token is unchanged and the light strength stays at what the contrast test allows (pale tints at full strength). If the owner still wants more colour, the next step is a DECISION ON A NEW VALUE (for instance `#5c5f63`, 5.7:1 on the ground), after which the budget grows and `backdropContrast.test.ts` is the check.

## Scroll cost (Chrome, demo build, CPU 4x, other tasks on the machine)

Frames over 33 ms out of 3 600, off versus on, passes alternated (the "off" side hides the layer and
restores the opaque surfaces by a style rule; same page, same moment):

| Page | Off | On |
| --- | --- | --- |
| Feed, dark (9 posts, 3 623 px) | 5 | 22 (18 of them in the first pass, 1 in the retest) |
| Feed, dark, retest 4 x 600 | 0 | 1 |
| Feed, light, 4 x 600 | 1 | 1 |
| Discussions, dark (long thread, 10 011 px), 6 x 600 | 162 | 165 |

Median 16.7 ms and p95 17 to 19 ms on the Feed in both variants; Discussions is noisier (thread
inflated by cloning, median 24.7 ms both ways). The first dark Feed pass was a warm-up spike. **Not
measured**: a phone (the Mi 9T), where GPU raster cost shows ([backlog](../backlog.d/section-backdrops-bench-reading.md)).

## Screenshots

Before (setting off) and after, fictional demo data only, kept out of the repository with the other
trial pages: `section-backdrops-pr/` beside the trial (`feed-light-off|on`, `agenda-dark-off|on`,
`settings-dark-on`, `feed-phone-dark-on`).

## The top bar: one surface, glass or solid

Owner, 2026-12-20: on a phone the backdrop ran behind the status bar (clock, battery) and was then cut by the
opaque Canari header. Now the strip and `MobileHeader` are ONE element (`.phone-header`): the header owns the
safe-area inset as its `padding-top` (height `3.5rem + inset`) and the shell gives its own top padding back
(`@media (width < 48rem)`, no banner up; with a banner the strip stays the page ground and the header is a plain
`3.5rem`). The backdrop already starts at y = 0, so it shows under the whole bar.

- **Which material is a table by platform**, `frontend/src/lib/mobile/topBarSurface.ts`: `TOP_BAR_SURFACE = {ios:
  'glass', android: 'glass'}`, everything else (website, desktop, a phone's browser) `solid`. No timer, no frame
  sampling, no feature guess; **flipping Android to solid is that one line.** Reduced transparency (and a WebView without
  `backdrop-filter`) makes the glass solid through the ONE shared fallback block of `app.css` that turns the
  `--glass-chrome-*` tokens opaque; the bar has no rule of its own for it.
- **Glass** is `.glass-surface`: the `--glass-chrome-bg` / `--glass-chrome-blur` tokens of `.glass-chrome` (one
  recipe) without its pill border and shadow. The iOS tab bar is a native `UITabBar` (Liquid Glass, drawn by the
  plugin), so no CSS can share a recipe with it; the web glass tokens are the only shared set.
- **Solid** is `--surface-elevated`, the header's colour in both themes.
- **Contrast** (`backdropContrast.test.ts`): main and muted icons on the glass over the worst phone ground (two blob
  peaks, no pattern, the blur's `saturate(180%)` applied) are at least 5.3:1 in light and dark, every section (measured floor 5.32, asserted as 5.3).
- **Content scrolls UNDER a glass bar (1.12.4).** `MobileHeader` sets `data-top-bar-overlay` on the root only while its
  surface is glass (a solid bar has nothing to blur and stays in the flow). Under `@media (width < 48rem)` and with no
  banner up, `app.css` then takes `.phone-header` out of the column (`position: absolute`, the column is `relative`) and
  defines ONE token, `--phone-top-bar-inset` (the bar's height, `--phone-top-bar-height`, defined once: `3.5rem` plus the safe-area inset; `0px` everywhere else:
  website, desktop, a banner up, a conversation open). `.page-scroll-wrap` pads and scroll-pads by it, so the first row
  starts below the bar, a focused field or anchor clears it, and the chat shell (`.app-layout` is `height: 100%`)
  shrinks by it instead of running under. The sticky sites inside a page (`AgendaPhone`, `CalendarScheduleList`, the posts tab pill) use `top-0`: a sticky box
  measures from the scroller's content box, which the wrapper padding already moved below the bar, so the token as `top`
  counted the bar twice (iPhone, 2026-12-25: the feed pill 80 px too low, over the first card); the
  `lg:` and `md:` sticky asides and the sticky headers of inner scrollers (mail list, chat sidebar, emoji grid, the
  booking `SpaceGrid` hour axis, whose scrollport is its own `max-h-[75dvh] overflow-auto` box) are
  untouched and keep `top-0`, since the bar never overlays them. A new sticky header in a page uses `top-0`, never the token
  (`MobileHeader.topBar.svelte.test.ts`). Reduced transparency makes the bar solid through the shared fallback block;
  WebKit does not expose that query, so `prefers-contrast: more` also turns the glass bar solid, the layout unchanged.
  A `fixed` layer inside a page is laid out against the wrapper (it carries `will-change: transform`), whose box now
  starts at the top of the screen. Audit (2026-12-24) of `fixed` and `absolute inset-0` in the phone pages: the
  only `fixed` layers left inside a page are bottom-anchored (the calendar FAB, the `.fail` toasts of `q` and
  `canaquiz/play`), the agenda drawer and the modals are portalled, and the `absolute inset-0` hits are inside their own
  boxes, so nothing lands under the bar. The phone reading
  is [the entry](../backlog.d/top-bar-scroll-under.md).
- **Scroll cost of the glass (Chrome 4x CPU, demo build, 390 px phone, headless software raster, 2026-12-20).** Four
  alternated passes each of 599 frames (Feed scrolled up and down, bar `solid` versus `glass`, light and dark, the
  header's own class toggled on the same page): frames over 33 ms, solid 0, 5, 11, 0 (16) versus glass 3, 6, 6, 6 (21);
  median 16.7 ms and p95 16.8 ms in all eight passes. The spread between two identical solid passes is larger than the
  gap, so no cost is visible here. The layer behind the glass is static, which is the cheap case; the phones are
  the real reading (procedure below). "Before" (an opaque bar over a strip) is the `solid` variant: same paint cost.
- **Web and desktop** keep their bar: the website has no status strip (inset 0) and from 48 rem the header is not drawn.

### Reading procedure for the bench phones (the lead, next pre-release)

On the Mi 9T (Android) and the iPhone 12, in light and dark: (1) look at the top of Feed, Discussions and Agenda: no
seam between the clock area and the header, the tint visible through it; (2) scroll the Feed 20 posts up and down and
the Discussions list, watching for dropped frames (Android: `adb shell dumpsys gfxinfo <package> framestats` reset
before, read after; or the Profile GPU rendering bars); (3) compare against Settings, "Fonds decores" off.
**Android flips to `solid` if frames over 33 ms rise noticeably against the same scroll with a solid bar (the bar is
the only variable), or the header judders.** The iPhone is flipped on the same reading.

**Read on the Mi 9T, 2026-12-20, `1.12.1-alpha.2`, dark, Feed (20 swipes up then 20 down, `gfxinfo` reset
before each run): Android KEEPS `glass`.** The bar alone was isolated by injecting, over the WebView's DevTools
socket, a style that removes its `backdrop-filter` and paints it opaque (the bar is the only variable), alternated
twice. Glass gave 5.8 % then 5.2 % janky, p90 36 then 38 ms. Solid gave 4.1 % then 6.6 % janky, p90 36 then 38 ms.
The two runs overlap, so the cost is within the noise. No seam was seen between the clock and the header. The backdrops'
own cost on the same scroll (the bar glass in both): "Fonds decores" on gave 13.8 % janky, p90 36 ms, p99 46 ms. Off
gave 8.5 %, p90 34 ms, p99 40 ms. That is a visible but modest cost, and it does not change the default.
The p50 of 24 to 30 ms in every run is the WebView's own cost on this phone, not the bar's. The iPhone reading is still owed.

## Transparency is applied once, to the figure (2026-12-22)

A pattern's strokes are fully opaque (`stroke: var(--bd-ink)`) and the fade is `opacity` on the `svg` root, which composites the figure as one layer: where two strokes cross, the overlap no longer shows darker. The same holds for the learning-path scenery (`PathScenery.svelte`). Spinner and progress rings keep a translucent track under an opaque arc on purpose (the contrast is the point, there is no crossing of equal strokes). `backdropGroupOpacity.test.ts` pins the rule. Motif paths are Lucide shapes: a hand-drawn one (the old `users`) rendered as a clipped circle.

Read on dev (2026-12-22, `1.12.2-alpha.4`, desktop web, light and dark): the five motifs of each of the nine sections were captured one by one with the page content hidden. Every glyph is whole (the communities `users` pair, the gear, the coin, the question mark, the gamepad included), strokes are one uniform opacity where lines cross (the `#`, the paper plane, the star), and the computed opacity sits on the `svg` root (0.55 light, 0.26 dark).

Per-motif compositing layers (an `opacity` below 1 makes each motif svg its own layer) were NOT re-measured for jank: the motifs are desktop-only, five per page, static. Depth in the learning-path scenery is carried by SHADE (an opaque `color-mix` of the ink toward `--cn-bg`), never by a per-shape alpha. Credits: this repo has no third-party credits page (only `LICENSE`), so the Lucide paths (ISC) are credited in the header of `backdropMotifs.ts`.

## Reduce Transparency on iOS

WebKit on iOS has no `prefers-reduced-transparency` (elsewhere `backdropStore.svelte.ts` watches the query and `app.css` repeats it). The shell pushes UIKit's `UIAccessibilityIsReduceTransparencyEnabled` instead, like Dynamic Type (`CanariPublishReduceTransparency`, `canari_ios.mm`): `window.__canariReduceTransparency` plus a `canari:reduce-transparency` event (`detail {enabled}`), at every page load and activation and on the status-change notification. A push, not a pull handler: the window global makes the order of shell and page irrelevant.

`attachNativeReducedTransparency` reads the global, then listens; `parseReduceTransparency` takes only a real boolean. The flag is OR-ed with the media query into `backdropsActive`. Tests: `backdropStore.svelte.test.ts`; the native half is verified by compiling, the iPhone reading is [its entry](../backlog.d/reading-owed-ios-reduce-transparency.md).
