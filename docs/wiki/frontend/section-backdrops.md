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
| `/associations`, `/institutions` | Communities | translucent |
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
  desktop width they sit in a gutter measured from the right of the 6 rem rail, on a phone only the
  first three are drawn, below the title band. No animation, no filter, no `backdrop-filter`, no image
  download (about 1.5 KB of path data per section, in the bundle).
- **The layer is positioned at `z-index: 0`, first in the shell, and the shell is NOT an isolated
  stacking context**: `isolation` would have turned the shell into one z-level and put every shell
  banner under any portalled sheet. The content column is `z-10`, the rail and banners have their
  own rungs, so the layer is under all of them.
- **Patterns keep out of the header band (alpha 3 reading, 2026-12-18)**: no desktop slot is above `DESKTOP_MIN_Y` (30 % of the layer), because a pattern behind a page title or subtitle on bare ground reads as drawn over it (`backdropTokens.test.ts`). **The phone slots obey the same rule since 2026-12-19** (`PHONE_MIN_Y`, 25 %): at 4 to 17 % an Agenda pin sat behind "Agenda des associations" on the Mi 9T (1.11.2-alpha.4 reading). A banner tinted with a translucent colour (the Agenda's moderation banner) shows the pattern through it, so such a banner mixes its tint into `--cn-surface-solid` instead.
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
  is not read; iOS WebKit exposes neither `prefers-reduced-transparency` nor a native bridge exists
  for its Reduce Transparency option, so an iPhone with it on still shows the backdrop until a bridge
  is written ([backlog](../backlog.d/section-backdrops-bench-reading.md)).
- **Cross-fade**: `transition:fade|global` on the keyed layer, duration `backdropFadeMs`: 200 ms
  from 48 rem of width, 0 on a phone and under reduced motion. Opacity only.
- **A phone draws the tint and NO pattern** (owner, 2026-12-19, [decision](../decisions/2026-12-19/backdrop-tint-only-on-phone.md)): the patterns blinked when changing screens.
  `backdropMotifsDrawn` (`backdropPolicy.ts`, wired as `backdropState.motifs`) is true from 48 rem only, so the pattern nodes are not rendered on a phone or a native app. Where the fade is 0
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
