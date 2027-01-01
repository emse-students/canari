# The design reference - what Messenger and Facebook actually measure, and what Canari measures today

**Why this page exists.** The brief was to copy the ergonomics of Messenger and of a Facebook group
page, and the words for the current interface were *"fait trop IA"* and *"pas assez ergonomique"*.
That is an impression, and an impression cannot be implemented. This page turns it into numbers:
every value below was READ OFF A LIVE PAGE with `getComputedStyle`, not estimated from a screenshot,
so the redesign copies a system rather than a feeling. **Re-read this page rather than re-guessing;
the probes that produced it are described in the last section so any figure can be re-taken.**

**What is off-limits.** The yellow is Canari's identity and does not move (user, 2026-09-08:
*"Interdiction de toucher a l'identite jaune de Canari evidemment"*). Neither does the typeface -
Nunito stays (*"Ne change pas la police d'ecriture, je l'aime bien"*). Everything else - sizes,
weights, spacing, radii, surfaces, the whole colour treatment - is in scope: *"TOUT peut changer,
bouger, etre redimensionne"*. The goal is not to erase Canari's identity but to make it
*"BEAUCOUP plus ergonomique"*.

**Buttons, selects and text fields (2026-11-07):** their height, edge and corner are one convention,
not a measurement of the reference - [controls](controls.md).

---

## 0. The product principle, above every choice (owner, 2026-11-10)

*"La philosophie de Canari c'est de permettre aux gens de retrouver toutes leurs informations rapidement. L'engagement (et avoir une activité agréable) n'arrive qu'après, et ne doit jamais gêner le premier point."*

**This rule takes precedence over engagement, and over any reference copied below.** A layout,
ranking or insertion that makes a reader's own information slower to find loses, whatever Messenger,
Facebook or Instagram do. Its first applications: Campus and Associations are pure chronological
lists with nothing inserted, and Pour toi leads with the fresh posts of the people a reader follows
([posts](modules/posts.md#the-owners-decisions-of-2026-11-10), [engagement](../engagement.md#the-product-principle-owner-2026-11-10)).

---

## 1. The finding in one line

**Canari uses 36 distinct font sizes. Messenger and Facebook use five, and it is the same five on
both surfaces.**

That single ratio is the whole diagnosis. Everything below is its detail.

---

## 2. The reference type scale - measured twice, independently

Two different Facebook-built surfaces were censused separately: a Messenger 1:1 thread and a
Facebook group page. They agree, which is what makes the scale believable as a SYSTEM rather than
one page's accident.

| size | line-height | weights seen | role | MSG runs | FB runs |
| --- | --- | --- | --- | --- | --- |
| 12px | 16px | 400, 500 | timestamps, the rarest tier | 3 | 6 |
| 13px | 16px | 400, 600 | **the dominant secondary** | 84 | 144 |
| 15px | 20px | 400, 500, 600, 700 | **body, and the composer** | 46 | 52 |
| 17px | 20px | 500, 600 | section and thread headers | 2 | 5 |
| 20px | 24px | 600 | page title (Facebook) | - | 2 |
| 24px | 28px | 700 | page title (Messenger) | 1 | - |

Three properties of that table matter more than the numbers themselves:

- **Every size is an integer, and every line-height is a multiple of 4.** 12/16, 13/16, 15/20,
  17/20, 20/24, 24/28. There is not one fractional value on either surface.
- **`letter-spacing` is `normal` on all 31 measured text runs, both pages, no exceptions.**
- **Four weights exist and no more: 400, 500, 600, 700.** Nothing at 800.

The two heaviest tiers carry almost everything: 13px for secondary text and 15px for body. A chat
application is essentially those two sizes plus a header.

## 3. The reference surfaces - opaque, and the glass is only a hover state

**ONE EXCEPTION, OWNER 2026-12-18:** on the six reading pages (Feed, Agenda, Games, CanaQuiz, Settings, Shop) the cards, panels and bars are 84 % opaque in light and 80 % in dark over the decorated section backdrop, with no blur; Discussions, Communities and Mail keep every surface opaque ([section-backdrops](section-backdrops.md)).

| Messenger | role | Facebook | role |
| --- | --- | --- | --- |
| `rgb(31, 31, 31)` | app background | `rgb(36, 37, 38)` | app background |
| `rgb(46, 46, 46)` | raised panel | `rgb(37, 39, 40)` | card |
| `rgb(62, 64, 66)` | control / input | `rgb(59, 60, 62)` | control / input |
| `rgb(76, 76, 76)` | message bubble | `rgb(48, 48, 48)` | raised |

**Every structural surface is fully opaque.** The only translucency on either page is
`rgba(255, 255, 255, 0.1 / 0.12 / 0.18)`, and it is exclusively a hover or pressed overlay laid over
an opaque parent - never the surface itself. This is the measured justification for removing
Canari's glassmorphism: the reference does not use translucency to build surfaces at all, it uses it
to signal that a pointer is over something.

**ONE EXCEPTION, DECIDED (user, 2026-09-30): STATIC CHROME THAT FLOATS OVER CONTENT IS GLASS.** *"Only
static ui element, that are apart from content, should be liquid glass"* - the iOS tab bar, and IN THE
PHONE APPS (not the website) the conversation's header pieces, its polls and pinned pills
(2026-10-12) and the composer's "+", which content scrolls UNDER. Nothing
that IS content - a bubble, a card, a panel, a list - and no structural surface: this section still
holds for all of them. On iOS the chrome is Apple's native Liquid Glass; elsewhere it is
`.glass-chrome` in `app.css` (translucent `--glass-chrome-bg`, `backdrop-filter: blur(18px)
saturate(180%)`, a light edge and a soft shadow), the one place the app builds a surface from
translucency. The layout and the reasons are in [chat](modules/chat-thread-gestures.md).

**WIDENED BY THE OWNER, 2026-10-31: `.glass-chrome` IS THE MATERIAL OF EVERYTHING THAT FLOATS ABOVE CONTENT** - the feed bar, the header pieces, menus, popovers (post, community, ecosystem, emoji pickers) and sticky headers over a scrolling list; cards and lists stay opaque. One `--glass-chrome-blur` token carries the blur, and `@supports not (backdrop-filter)` or `prefers-reduced-transparency: reduce` sets it to `none` and the background to `--cn-surface` (opaque). Never glass a bar that no content scrolls under (the bottom nav, the desktop top bar): the blur would cost a low-end Android for nothing. Never stack two blurs.

**WHICH PHONE GETS WHICH CHROME, AND WHY THE GEOMETRY IS THE SAME FOR ALL OF THEM (2026-11-22).** Two independent switches, and neither may move a length:

| Where | Bottom bar | Floating chrome (feed tab pill, header pieces) |
|---|---|---|
| iOS 26+ app, built with Xcode 26+ | native Liquid Glass pill (`NativeTabBar`) | `.glass-chrome` (CSS blur; the conversation's pieces doubled natively, WP-G2) |
| iOS 16-25 app (the deployment target is 16.0) | native CLASSIC `UITabBar`, full width, the system's default translucent material - reads as a flat dark band in dark mode | `.glass-chrome`: every iOS WebKit from 16 has `-webkit-backdrop-filter`, so the CSS glass is drawn; the `@supports not` branch never runs on an iPhone |
| Android app, website | web `BottomNav`, opaque on purpose (no content needs blurring under it) | `.glass-chrome`, opaque under `@supports not (backdrop-filter)` (Chrome/WebView before 76) or `prefers-reduced-transparency` |

**THE RESERVE IS THE MEASURE, RE-TAKEN WHEN THE SAFE AREA SETTLES (2026-12-08).** The last row of every scrolling page sat under the native bar on the iPhone (owner's screenshots, light and dark): the plugin's measure is taken as the bar is configured, and a read before UIKit applies the home-indicator inset comes short (cause inferred from the code, to be read on the phone). A floor over that number was tried and refused: it patched a stale read (a fallback), left `nativeTabBar.inset` and the guided tour's band on the raw number, and would add a gap under the iOS 26 pill if the pill is truly smaller. `NativeTabBar` now observes a hidden probe whose height is `env(safe-area-inset-bottom)` and measures the bar again when it changes; ONE number (`publishInsets`) feeds `--bottom-nav-reserve`, `nativeTabBar.inset` and the tour band. `NativeTabBar.svelte.test.ts` holds the stale-then-settled path. The conversation header is glass again in the phone apps (2026-12-09, [chat](modules/chat.md)).

The bottom reservation is ONE fact per bar: the web bar's `--bottom-nav-reserve` is its own height plus the home-indicator strip, and the native bar overwrites that variable with the plugin's MEASURED inset (`getTabBarInsets`: 83 px for the classic bar on a notched iPhone, `NativeTabBar.svelte.test.ts`), so an opaque classic bar sits flush on the content exactly as the glass pill does. The two fallbacks set only `--glass-*` paint variables (`postsPanelOffset.test.ts` refuses a length there), so the opaque chrome keeps the translucent chrome's geometry. **The report of 2026-11-22** (an iPhone without Liquid Glass: a black band between the header and the tab pill, the first tab clipped to "...ations") was a build from `1.6.0`-`1.6.8` - its labels were "Associations / Suivis / Mon espace", which `1.6.9` renamed. Both symptoms were that build's on EVERY phone, glass or not: the tab row did not cancel the column's top padding (32 px under the header, 8 px since `1.6.9`, #3220, now cancelled with the token itself), and the three labels overflowed at 390 px (fitted in `1.6.9`). Measured on dev 2026-11-22 at 390x844 with the classic bar and the opaque fallback simulated: pill 8 px under the header, content running under the bar to the screen's edge, no tab row overflow at 390, 375, 360 or 320 px. No iPhone below iOS 26 is on the bench, so that measure stands as the only one ([closed readings](../device-verification.md)).

**AND THE VIDEO PLAYER'S CONTROLS, 2026-11-09 (owner: *"du liquid glass, de belles choses"*)** - they float over moving pixels, so they qualify, with their own sibling material `.glass-video`: a DARK tint (black 28 %, both themes - a video is dark whatever the theme), a 12 px blur instead of 18 px (it sits over a decoder), a specular top rim and a sheen. White glyphs; the brand yellow only on the played part of a scrubber and the sound-on glyph. Only short-lived or small pieces wear it (a play disc, a 28 px speaker, the lightbox bar while shown), a hidden one is unmounted rather than made transparent, and it flattens under the same fallbacks plus `prefers-contrast: more`, and on Android until the Mi 9T measurement ([video-player](modules/video-player.md#the-glass)).

## 4. The reference radii

| value | count (MSG / FB) | what has it |
| --- | --- | --- |
| `50%` | 79 / 80 | **avatars, always circular** |
| `999px` | 56 / 59 | pills: chips, filter buttons, badges |
| `18px` | 8 / 9 | **the message bubble** |
| `8px` | 28 / 23 | cards, menus, buttons, popovers |
| `12px` | 4 / 6 | the larger card |
| `6px` | 10 / - | small inline controls |

And the one that carries the most ergonomic information:

```
18px 18px 4px            <- a bubble grouped with the one BELOW it
18px 18px 18px 4px       <- a bubble grouped with the one ABOVE it
18px                     <- a bubble standing alone
```

**A 4px corner is how Messenger says "same speaker, same minute".** The grouping is expressed
entirely in the corner radius, with no separator, no repeated avatar and no repeated name.

### 4.1 Canari's radius scale, and the concentric rule (owner, 2026-12-17)

The scale is `--radius-*` in `app.css`. It departs from the measured reference in ONE place: the large desktop panels.

| token | value | what has it |
| --- | --- | --- |
| `--radius-lg` / `--radius-xl` | 8 px | card, menu, button, and every item that sits inside a panel or a popover |
| `--radius-2xl` | 12 px | the larger card, a popover or a segmented track (8 px item + 4 px padding) |
| `--radius-3xl`, `--radius-bubble` | 18 px | the message bubble |
| `--radius-panel` | **16 px** | every large desktop panel (8 px item + 8 px padding) |
| `rounded-full` | 999 px | pill |

**`--radius-panel` is ONE token for ALL the large panels of the desktop grid** (owner, 2026-12-17: they were 12 px, the navigation rail alone had gone to 16 px and the neighbours would have stayed 12): the rail (`.app-nav-rail`), the list (`.sidebar-panel`, mail folders and mail list included), the thread (`.chat-thread-panel`), `.side-panel`, `.side-panel-column`, `.app-drawer-panel`, the discussions mini panel, and the post-edit media tray. The reference measures 12 px there; Canari chose 16 px so that an 8 px item with 8 px of padding is concentric. Never write a literal (`1rem`, `rounded-[1rem]`) for one of these: use the token (`rounded-panel` in a class list), so they cannot drift apart. `concentricCorners.test.ts` reads the token and every panel rule.

**The concentric rule: when a rounded item touches the edge of a rounded container, outer radius = inner radius + padding.**

- Segmented controls and the theme and language pickers (`SegmentedControl.svelte`, `SettingsPreferencesSection.svelte`): track `rounded-2xl` (12) with `p-1` (4) around `rounded-lg` (8) tabs.
- Popovers (`FloatingSurface.svelte` and `MenuList.svelte`): popover `rounded-2xl` (12) with `p-1` (4) around `rounded-lg` (8) items.
- Desktop rail (`AppSidebar.svelte`): panel 16, `p-2` (8) around `rounded-lg` (8) items. The items carry `px-4` so that, with the 8 px of padding, the icon stays exactly where it was with the old `p-3` + `px-3`.
- Discussions mini panel and the conversation list (`ConversationsMiniPanel.svelte`, `Sidebar.svelte`, `ConversationTile.svelte`): panel 16, 8 px of padding (`px-2` / `p-2`, `md:` only in the list so the phone does not move), `rounded-lg` tiles and call to action.
- Post-edit tray (`EditPostForm.svelte`): tray 16, `p-2` (8) around `rounded-lg` (8) thumbnails.

## 5. The reference geometry - the bubble and the composer

Measured on the live thread:

| property | value |
| --- | --- |
| bubble padding | `8px 12px` |
| bubble line box, one line of text | **35-36px** (15px text, 20px line-height, 8+8 padding) |
| bubble max width | ~70% of the thread column |
| composer row height | **36px** |
| composer input | 15px / 20px, transparent, no border |
| composer container radius | `20px` |
| icon-button padding | `6px 6px 6px 6px` (94 occurrences - the single most repeated padding on the page) |
| list-row horizontal padding | `8px` and `16px` |

The composer is the same height as one bubble line. That is not a coincidence; it is why the surface
stays calm when a message is sent.

The reference padding scale, in order of how often it occurs: **6, 8, 12, 16**, then 2 and 56 for
special cases. Four numbers.

---

## 6. Canari today - the same measurements, on the same day

### 6.1 Type

One screen of `/chat` shows **nine** distinct (size, weight, line-height, tracking) combinations:

```
  4x  16px    | 700 | 24px    | normal | rgb(255, 212, 93)
  4x  15.2px  | 700 | 22.8px  | normal | rgb(234, 242, 255)   <- fractional
  4x  14px    | 400 | 20px    | normal | rgb(145, 166, 194)
  1x  20px    | 700 | 28px    | 0.5px  | rgb(234, 242, 255)   <- arbitrary tracking
  1x  11px    | 500 | 13.75px | normal | rgb(145, 166, 194)   <- fractional
  1x  12px    | 700 | 16px    | normal | rgb(234, 242, 255)
  1x  12px    | 700 | 16px    | normal | rgb(255, 212, 93)
  1x  20px    | 600 | 28px    | normal | rgb(243, 248, 255)
  1x  16px    | 400 | 24px    | normal | rgb(145, 166, 194)
```

`15.2 = 16 x 0.95` and `22.8 = 24 x 0.95`, from `font-size: 0.95rem` in `app.css`. **The fractional
values are not nine independent mistakes; they are what happens when a size is written as a fraction
of the root rather than chosen from a scale.**

Across the whole frontend the count is far worse. Source census of `frontend/src`:

| where | distinct sizes | occurrences |
| --- | --- | --- |
| Tailwind named (`text-sm`, `text-xs`, ...) | 7 | 1765 |
| Tailwind arbitrary (`text-[0.65rem]`, `text-[10px]`, ...) | **29** | 258 |
| raw `font-size:` in components | 8 | 8 |
| raw `font-size:` in `app.css` | 7 | 7 |

**36 distinct sizes.** The four commonest arbitrary ones are `0.65rem` (10.4px, 59 uses), `0.7rem`
(11.2px, 41), `10px` (29) and `11px` (28): **157 occurrences of text below 12px**, in an application
whose reference never goes below 12px and uses 13px as its secondary tier. Canari's secondary text is
systematically two to three pixels smaller than the interface it is being compared to, which is a
large part of *"pas assez ergonomique"*.

`app.css` declares **zero** `line-height` rules and exactly one `letter-spacing` (`0.04em`, line 894).
Line-heights therefore come from whatever Tailwind or the browser supplies, which is where `13.75px`
comes from.

> **Exception, 2026-12-01:** a Minesweeper CELL's corner is proportional, `calc(var(--ms-cell) * 0.2)`, outside the `--radius-*` scale on purpose: one tile has to look the same at a 28 px game size, a 60 px lesson size and any zoom ([minesweeper](modules/minesweeper.md#one-tile-one-viewport-and-a-lesson-that-leads-on-owner-2026-12-01)).

### 6.2 There is no type token, and there is no radius token

`app.css` defines colour tokens (`--text-main`, `--text-muted`, `--cn-*`) and nothing else about
type. **There is no `--text-sm`, no `--font-size-*`, no scale of any kind.** A size is chosen at each
call site, which is exactly why there are 36 of them.

**`--radius-*` does not exist either** - a search over `frontend/src` for `--radius` returns zero
hits in `.css`, `.svelte` and `.ts` alike. `CLAUDE.md`'s CODING STANDARDS section named it as part of
the single source of truth; that claim was stale and is corrected in the same change as this page.

What exists instead is 14 distinct `rounded-*` classes:

```
659 rounded-xl      306 rounded-full   266 rounded-2xl   155 rounded-lg   72 rounded
 16 rounded-t        15 rounded-3xl     12 rounded-md      3 rounded-r     3 rounded-none
  2 rounded-tl        2 rounded-sm       2 rounded-b       1 rounded-4xl
```

plus 8 distinct raw `border-radius` values in `app.css`, including `0.85rem`, `0.65rem` and
`1.75rem`. The dominant corner is `rounded-xl` = **12px**; the reference's card corner is **8px** and
its bubble is **18px**, so Canari sits between the two and uses one value where the reference uses
two that mean different things.

### 6.3 Surfaces

The same screen shows five translucent `oklab(... / 0.1 - 0.8)` layers used as STRUCTURE, not as
hover feedback - the opposite of the reference. This is the glassmorphism to remove.

### 6.4 One concrete divergence, visible without any tooling

Conversation-list avatars are **48x48 with `border-radius: 16px`** - squircles. Every avatar on both
reference surfaces is `50%`, a circle, 80 times per page. Nothing in Canari's identity depends on the
squircle.

**Decision 2026-10-05 (user): every NON-round avatar is a true squircle, groups included; circles stay
circles.** One utility, `squircle` in `src/app.css` (`border-radius: var(--radius-squircle)` = 32%, a
ratio so one token fits 24px to 56px, plus `corner-shape: squircle`), used by `Avatar`,
`AssociationAvatar`, `AnonymousAvatar`, `GroupAvatar` and the group-photo button of `ChatGroupPanel`.
Where `corner-shape` is unsupported the declaration is ignored and the plain percentage radius stays:
progressive enhancement of one property, not a second code path. The conversation header draws its
avatar in ONE 40px box that the avatar fills (it used to draw a 48px avatar inside a 40px wrapper),
and the phone apps' glass title pill, being a `rounded-full` surface, holds a CIRCLE avatar so the
two corners are concentric - a squircle inscribed in a pill was the mismatch.

**The native pill's avatar is a bitmap and must paint the same gradient (2026-10-31).** Placeholders
are `background-image` gradients since #2776, so `avatarBitmap.ts` can no longer read a
`backgroundColor` (transparent: bare initials on dark, white on white in light). It reads the
computed `--avatar-hue-from/to` of the `.avatar-placeholder` and paints a 135deg canvas gradient,
person, group glyph and association alike; `app.css` stays the only copy of the palette.

---

## 7. The target - what the redesign adopted (SHIPPED, see section 9)

Adopted from the measurements above, with the two exclusions honoured (Nunito stays, the yellow
stays).

**Type scale** - six steps, integers, line-heights multiples of 4:

| token | size / line-height | weight | replaces |
| --- | --- | --- | --- |
| caption | 12 / 16 | 400-500 | `0.55`-`0.7rem`, `9px`, `10px`, `11px`, `text-xs` |
| secondary | 13 / 16 | 400-600 | `0.72`-`0.82rem`, part of `text-xs`/`text-sm` |
| body | 15 / 20 | 400-600 | `0.875rem`, `0.9rem`, `0.95rem`, `text-sm` |
| emphasis | 17 / 20 | 500-600 | `1rem`-`1.1rem`, `text-base`/`text-lg` |
| title | 20 / 24 | 600-700 | `1.25rem`, `text-xl` |
| display | 24 / 28 | 700 | `1.45rem`+, `text-2xl`/`text-3xl` |

**`letter-spacing: normal` everywhere**, including the `0.5px` and the `0.04em`. **Weights 400 / 500
/ 600 / 700 only.**

**Families and heading letter-spacing (owner, 2026-11-09, audit findings S1 and Q11).** Facebook and
Messenger use ONE family throughout; Canari keeps two, the second as the exception.
`--font-body` (Nunito, the `body` family) carries every `h2..h6`, section and list heading
("Aujourd'hui", "Cette semaine", settings sections, sheet titles) at bold. `--font-display`
(Fredoka) carries only the page title (`h1`), a NAME (association tile, community title, contact
name in the chat header, profile name) via the `font-display` utility, and the wordmark
(`font-brand`, `CanariBrand` and the login title). An `h1` that is really a tab or sheet title opts
out with `font-body` - which works only because the `h1` rule is in `@layer base` (`appDisplayFaceLayer.test.ts`); unlayered it beat the utility. **No heading carries `tracking-tight`** (it was -0.5 to -0.7px on every `h1`
and section title against the reference's `normal`); the wordmark keeps its own `tracking-wide`,
it is identity. Eyebrow labels (`uppercase tracking-wide`) are not headings and are untouched.

**Settings sections** (finding Q12): the breadcrumb already names the section, so the card does not
say it again and carries no icon tile; the section heading stays as an `sr-only` `h2` for the
outline and the screen reader, and the description and the rows use the full card width.

**Spacing**: 2, 4, 6, 8, 12, 16, 24. The reference's 6px icon-button padding is adopted; Canari's
current 10px and 32px are not in the reference and go.

**Radii**: `8px` card and control, `18px` message bubble with the `4px` grouping corner, `999px`
pill, `50%` avatar. Four values with four distinct meanings, replacing fourteen with none.

**Attachment cards** (owner, 2026-11-15): ONE card for a link, an album, a form, a file and an event,
in a post and in a chat bubble - `AttachmentCard`, the `12px` larger-card corner (`rounded-2xl`),
`p-3`, a `64px` tile on the `8px` corner, an `--text-2xs` chip, an `--text-sm` title (`--text-base`
when the card is the post's lone attachment, drawn large), one `--text-xs` subtitle line, one
arrow (exit out of the app, chevron inside it) on a tile tinted `bg-accent/10`. The anatomy, the order and the hero rule are in
[posts](modules/posts.md#the-card-zone-one-family-a-fixed-order-owner-2026-11-15), the only copy.

**Surfaces**: opaque. Translucency survives only as a hover/pressed overlay
(`rgba(255,255,255,0.08-0.12)` over an opaque parent), which is the only role it has in the
reference.

**Colour**: `--cn-yellow` becomes the single interactive accent, everywhere, in place of the current
mixture (user, 2026-09-08). Where the reference uses blue for a filled primary action, Canari uses
yellow with near-black text on it, because yellow at that chroma cannot carry white text at any
accessible contrast.

---

## 8. How every number here was taken

The probes live in the session scratchpad; they are described here so they can be rebuilt, rather
than referenced by a path that will not survive the session:

- **`probe.mjs <port> <url-substring>`** - connects over CDP and walks every visible element,
  counting `(font-size, weight, line-height, letter-spacing, colour)` for each element that owns a
  text node, plus painted surfaces, radii and paddings. **It is a CENSUS, not a set of selectors**,
  because Facebook's class names are generated per session and "measure the post title" is not
  something one can write down. A type scale is the set of sizes that occur often, and it falls
  straight out of counting. A census also cannot be fooled by an unrepresentative pick.
- **`bubbles.mjs <port> <url-substring>`** - finds message bubbles BY SHAPE (painted background,
  non-zero radius, a text run inside, under 70% of the thread width) and prints radius, padding,
  fill and the gap to the previous bubble.
- **`chat-probe.mjs <port> composer|hover|menu`** - drives the surface, because Messenger's
  per-message controls do not exist in the DOM until the row is hovered. A resting census cannot see
  half of the interface a redesign most needs.
- **`measure.py` / `drive.py`** - the handset half. The phone runs at an override density of 396, so
  the scale is `396/160 = 2.475` and the usable width is **436.4 dp**, which is what the WebView
  reports as CSS pixels. Phone measurements therefore transfer to `app.css` unchanged.
  `uiautomator` gives a view's BOUNDS and never its font size, which is why the type scale above was
  taken on the desktop web and not on the device.

Only counts and geometry ever left the pages. **No message text, no name and no thread identifier is
recorded here**, because the accounts are real and this repository is public.

---

## 9. What shipped, and the two traps that only a measurement caught

The token layer landed in `app.css` and the sweeps ran across `frontend/src`. The counts are in
`CHANGELOG.md`; what belongs HERE is the part a later session would otherwise re-learn.

**The lever was Tailwind's own theme, not the components.** `--text-sm` and `--radius-xl` are
Tailwind 4 variables; redefining them in `@theme` retargeted **1765 call sites with zero component
edits**. Anyone tempted to "fix the sizes" by editing components is about to create 1765 chances to
invent a 37th size. Edit the token.

**Set the line-height as an ABSOLUTE LENGTH.** Tailwind's stock theme stores it as a ratio -
`--text-sm--line-height: calc(1.25 / 0.875)` - and multiplies. That is where `13.75px` came from. A
length cannot produce a fractional line box; a ratio always can.

**`app.html` outranks `app.css`, and it is not just a pre-paint flash.** The inline
`html[data-theme='dark'] body { background: ... }` in `src/app.html` is MORE SPECIFIC than the
`html, body` rule in the stylesheet, so it does not merely paint before the CSS loads - it wins. The
background stayed `#070b12` while every token read `#1f1f1f`, and the tokens looked correct in a
probe. Keep those three literals equal to `--cn-bg` by hand.

**AND IT HAPPENED AGAIN, TO THE PARAGRAPH ABOVE, ELEVEN HOURS LATER.** The dark palette went OLED -
`--cn-bg: #000` - and the three literals stayed at `#1f1f1f`. Measured 2026-09-08:
`getComputedStyle(document.body).backgroundColor` returned `rgb(31, 31, 31)` while
`--cn-bg` returned `#000`, so **every gutter in the app was painting a token nothing used**, and the
OLED request was delivered in the tokens only. Writing "keep them equal by hand" did not keep them
equal; nothing compares the two, and nothing can while one lives in an HTML file the stylesheet
cannot see. Until something does, **a change to `--cn-bg` is not finished until `src/app.html` is
edited in the SAME commit** - the literal is the winner, not the duplicate.

It also cost a wrong diagnosis on the way. The floating drawers looked borderless because the panel
measured rgb(18,18,18) against a surround of rgb(19,19,19), which reads as a case for raising the
panel onto a new elevation token - and a `--cn-popover` was duly added and applied. It was wrong:
`black/40` over a TRUE black ground is still black, and the surround only measured 19 because the
ground was secretly `#1f1f1f` (0.6 x 31 = 18.6). Fixing the literal gave the drawer the same
18-point step every other card gets, the token was reverted off it, and the interior surfaces that
the raise had turned into dark wells went back to matching. **A contrast that seems to need a new
token is usually a background that is not what the token says.** `--cn-popover` was kept, because
the reaction pill and the message menu DO need it: they sit on the thread panel, which is itself
`--cn-surface`, so no amount of correct background makes a same-token popover visible.

### Trap one: an invalid custom property fails silently and INHERITS

`--color-bubble-out-text: var(--cn-ink)` named a variable that does not exist - the token is declared
in `@theme` as `--color-cn-ink`, so the bare name is undefined. The declaration was dropped, the text
inherited the page's near-white, and the outgoing bubble rendered white-on-yellow at roughly 1.7:1.
**Nothing errors, nothing logs, and the result still looks like a colour somebody chose.** It was
found by reading `getComputedStyle(...).color` off a real bubble, not by looking at the screen -
a lighter-yellow-on-yellow reads as a styling choice at a glance.

### Trap two: what transfers from a measurement is the STEP, not the value

The handset pairs a `#f2f4f7` incoming bubble with a WHITE thread - about 13 points of separation.
Copying `#f2f4f7` onto Canari's `#f0f2f5` thread put the two within two points of each other and the
incoming bubble disappeared completely in the light theme. The fix was `#e4e6eb`, which restores the
measured STEP against the background Canari actually has, and mirrors the dark theme's
`#1f1f1f` -> `#3a3a3a`.

**Both were caught by re-measuring the running page after the change, and neither was visible in the
gates**: `bun run check` reported 0 errors and 0 warnings on 8171 files through both defects. A green
gate is not a working system - it is not even a legible one.

### What is deliberately NOT done

- Only the chat surface was hand-rebuilt (decision, 2026-09-08). The feed, associations, forms,
  calendar and admin screens moved with the tokens and were not individually re-examined.
- `--cn-border` is a 10% hairline where the reference measures 5%. It feeds all 566 border sites and
  most have not been re-examined; an input with no fill of its own must not vanish. **Take it down as
  surfaces get their fills** - that is the direction, not a value to preserve.
- Nine `em`-relative font sizes survive the sweep on purpose: a mention chip, inline code, and a
  markdown heading scale inside a bio must track the text around them, not a global step.

## 10. The per-message hover, and the one scrollbar

### The reference, measured 2026-09-08

Messenger reveals **three circular 28x28 transparent buttons**, adjacent at a 28px pitch, OUTSIDE
the bubble on the side away from the window edge and centred on the bubble's middle. Order **from
the bubble outward is react, reply, more**. There is **no transition at all** - they are simply
there. Pressing react opens a pill measuring **288x52, radius 24px, background `rgb(31,31,31)`,
padding `8px 12px`**, holding six emojis plus a **36x36 round "+"** that opens the full picker.

### What Canari had, and why the shape was the defect

One strip carrying six emojis AND every action, fading in over 200ms ABOVE the bubble. Two
consequences, both reported by the user: hovering any message that was not the last of its group put
the strip over its neighbour, because a bar hanging off the top edge has nowhere to go in a tight
run; and eight controls arrived at once for a question that is usually "react" or "reply".

The gutter placement is not a style preference - it is the only region a thread always has spare.
The earlier fix (2026-08-15) had moved the strip ABOVE the bubble precisely to stop a 383px bar
being laid into the sidebar, where a click on a reaction switched conversation. Three 28px circles
plus a 4px offset is 88px against a gutter that is at least 30% of the pane at `md` and up, so the
overflow condition that forced that move cannot recur at this width - and the popovers extend
INWARD over the bubble.

**They are the STRIP's children, and that reversed a sentence this page carried for a day.** The
first attempt (2026-09-08) anchored them to the strip and laid the reaction pill 292px into the empty
gutter, so this page said "anchor them to the bubble, not to the strip" - and the diagnosis was
wrong. What put the pill in the gutter was keeping the BUBBLE's side while changing the anchor: the
strip sits on the side away from the message, so a popover hung off it has to MIRROR and grow back
inward. With the side mirrored, the strip is the right anchor and has been since 2026-09-09 - it is
what puts the pill under the smiley that opens it, which is where the user asked for it. The root is
an `absolute inset-0` box over the bubble wrapper; `right-full` puts the strip in the gutter, and the
popovers pin to the strip's inner edge.

**"Bounded by the pane" is what this page used to claim next, and NOTHING MEASURED IT** (fixed
2026-09-13). Growing inward is a direction, not a promise of room: the popover's width is fixed - six
emojis and the button that opens the full picker - and the message's is not, so a bubble NARROWER
than the popover is overshot and the pill carries on past the far edge of the scroller. `overflow-y:
auto` computes `overflow-x` to `auto` as well, so that edge clips exactly as the top one does. The
user reported it on 2026-09-13 as a reaction bar running off the window on a short message, and asked
whether it was a z-index - the same question the vertical version of this defect provoked, with the
same answer: **a z-index is the wrong question about a box that is off-screen.** Their own control
case said so, since the full emoji panel is a different component and places correctly.

The fix is the measurement the vertical axis already had, on the other axis, against the same clipper
and with the same tie-break - prefer inward, mirror only when inward does not fit and the mirror is
roomier, keep inward when neither fits. **It is measured from the STRIP and not from the bubble**,
because the popovers pin to the strip's edges; measuring the bubble is right by accident on a long
message and wrong on the short one the rule exists for, and a test drives exactly that.

### `fixed` means the viewport only while no ancestor claims it (2026-09-13)

A non-`none` `transform` - and `filter`, `backdrop-filter`, `perspective`, `contain`, and
`will-change` of any of them - makes an element the containing block for every `position: fixed`
DESCENDANT. A full-bleed overlay left in the component tree therefore does not cover the viewport;
it covers whichever ancestor happens to be transformed at that moment.

`GifPickerModal` is ONE component opened from the chat composer and from a post's comment box, and it
misbehaved in exactly one of them. `PostCard`'s card carries `hover:-translate-y-0.5`, so while the
pointer was over the card, the picker and its scrim were confined to the card's rectangle.

**Measured in a browser, 2026-09-13**, on a 400x200 stand-in card: the overlay reads `1265x400` at
`(0,0)` with no transform and `400x200` at `(109,99)` with `translateY(-2px)` - the card exactly -
and returns to the viewport the moment the transform goes.

Two things follow that a static read would miss. It is INTERMITTENT on a desktop, because the
containing block appears and disappears with the pointer, and the 300ms `transition-all` keeps the
transform non-`none` on the way out. And it is WORSE ON TOUCH, because `:hover` sticks after a tap
until something else is tapped - so on a phone the card holds the transform for as long as the
overlay is open, which is how the user reported it (*"notamment sur mobile"*).

**The fix is `{@attach fromAction(portal)}`, never removing the transform.** The lift is a deliberate affordance on
every feed card; the overlay is what is in the wrong place. The repo already refused this shape for
ANCHORED panels - `fixedPopover.test.ts` fails a viewport-positioned panel left in the tree and names
this precise cause - and a `fixed inset-0` overlay is the same fact in a different spelling.

**Eleven other components declare `fixed inset-0` and stay in the tree, and they are NOT one thing**
(swept 2026-09-13, list in [backlog](../backlog.md)): five are a SCRIM behind a drawer, two are an
invisible outside-click CATCHER, and three are a modal CONTAINER. Only the third is a duplicate, and
it is a real one - `PollComposerModal`'s root class is character-for-character the picker's. The
guard shipped here is scoped to what is proven: anything the posts tree opens.

### One scrollbar, and the feature query that makes it work

There were **seven** definitions of the same scrollbar: `.chat-scrollbar` in `app.css` and
`.custom-scrollbar` redefined inside six components, agreeing on the shape and disagreeing on the
details (4px in three, 6px in four, two with no hover state, all webkit-only). A scroller that did
not remember to opt in got the OS bar, so three different scrollbars could be on screen at once.

All seven carried the same defect: the thumb was
`color-mix(in srgb, var(--cn-surface) 20%, transparent)`, and in light mode `--cn-surface` is
`#ffffff`. **The light-theme scrollbar was white at 20% over white - invisible**, and nothing
reported it because a missing scrollbar looks exactly like a pane that does not scroll. Measured
after the fix: thumb `rgb(214,214,214)` on white, `rgb(56,56,56)` on `#121212`.

It is now one rule on `*` in `app.css`, driven by `--scrollbar-thumb` / `--scrollbar-thumb-hover`,
which are taken from the TEXT side of the palette and flip with the theme. `.no-scrollbar` remains
the opt-out and still wins, a class selector outranking the universal one.

**The Firefox fallback needs `@supports not selector(::-webkit-scrollbar)`, and the guard is
load-bearing.** Declaring `scrollbar-width`/`scrollbar-color` unconditionally is the obvious way to
cover Firefox and it silently destroys the webkit rule: **Chrome ignores every `::-webkit-scrollbar`
pseudo-element on an element that declares `scrollbar-width`.** Measured here - the thread's bar came
back 10px and square-ended, wearing our colour with no hover state, and `bun run check` was green
throughout. Firefox is the only engine that fails that selector query, which is exactly the set that
needs the fallback.

### And it cost five pixels on every phone before anyone looked

The rule above shipped applied to every element unconditionally, and the first Android build after it
showed why that is wrong. **Styling `::-webkit-scrollbar` converts a platform's OVERLAY scrollbar
into a classic one that reserves layout width, permanently, whether or not anything is scrolling.**
Measured on the Mi 9T: `page-scroll-wrap`, the app's main scroller on a phone, went from a **0px
gutter to 5px** - five pixels off the content width of every scrolling pane in the app, plus a grey
track sitting there for a user with no pointer to aim at it.

`@media (hover: hover) and (pointer: fine)` is the guard, and it is about the INPUT DEVICE rather
than the width: a desktop window narrowed to 390px keeps the styled bar (verified), an Android
WebView at any size does not. A scrollbar is a control for a mouse; on touch the platform's own
transient bar is already the right answer.

Nothing here was catchable from the workstation. `bun run check` was green, `bun run lint` was green,
the desktop measurement was correct, and the light/dark thumb colours were correct - the defect only
exists on a device with a coarse pointer, which is the class
[device-verification](../device-verification.md) exists for.

### An instrument fact: `Page.captureScreenshot` drops CSS `:hover`

A probe read `opacity: 1`, `display: flex`, `visibility: visible` and a real rect off the hover
toolbar; the captured PNG had nothing at those coordinates, uniform `#121212`. The DOM read and the
capture disagree because the capture loses the synthetic hover state. **A hover affordance cannot be
photographed through `Input.dispatchMouseEvent` alone** - drive it into a state the component holds
in `$state` (open the popover) and photograph that, or trust the computed-style read and say so.

## 11. The notification list

### The reference, measured 2026-09-08

Row **664 x 72-74**, radius **8px**, transparent fill. The avatar is **56x56 and it is the ACTOR'S
photo**, carrying a small coloured disc (~28px) in its lower-right corner with the type glyph -
not a type icon standing in for a face. Body text **15px / 20px**, names at weight 600, and the
whole sentence in ONE colour. The timestamp is a second line at **13px**, and it is what carries the
read state: `rgb(90,167,255)` at weight 600 while unread, `rgb(176,179,184)` at weight 400 once read,
with the row's body text muting to the same grey. There is also a dot at the right edge. Rows are
banded under bold headings - new / today / earlier - and two pills above the list filter all vs
unread.

Content was deliberately not recorded: these are the user's real notifications, and every number
above is a geometry or a colour.

### What Canari had

A **40px circle carrying the type icon** and no avatar at all, so the row answered "what" and never
"who". The actor's name was painted dark and the rest muted, which reads as two pieces of
information where the reference has one. The timestamp was 12px muted in both states, and the only
unread signal was a blue dot - blue, in an app whose entire accent is the yellow. No bands, no
filter, and the list was 40px rows on the bare page ground where every other region of the shell is
a card.

The badge colours survive the move; only their size and place change. The unread accent is the brand
amber rather than the reference's blue, for the same reason the palette went neutral: the yellow is
the identity and nothing else in the app is blue.

### Two defects the rework surfaced, neither of them cosmetic

**`[].every(...)` is `true`, so an emptiness guard on a list that has not loaded yet reads as
"nothing to do".** `/notifications` fired `load(50)` and `markAllRead()` side by side without
awaiting. `markAllRead` guards on `notifications.every((n) => n.read)`; on a cold load the store is
still `[]` when that runs, the guard passes, and **the read receipt was never sent - opening the
page did not clear the badge**. The bell hid it for as long as it has existed: a dropdown only opens
after the store is populated, so that path always worked. Sequencing the two is the fix.

**A row drawn from `notif.read` cannot show what the reader came to see**, because both surfaces
mark everything read as they open. The flag is `true` for the whole list within a frame. Both now
snapshot the unread ids BEFORE the receipt goes out and style from the snapshot for the life of the
view; the server still gets the receipt, so the badge clears.

### One row, two surfaces

The page and the bell dropdown each carried their own copy of the row - icon switch, text switch,
timestamp, dot - and had already diverged: the page resolved `@[id]` mention tokens to display
names and the dropdown printed the raw token. `NotificationRow.svelte` is the single implementation,
with `compact` for the 320px dropdown.


## 12. The page shell - one column, one heading, no logos

**The user's brief, 2026-09-09:** *"il faudrait homogeneiser les pages du site"*, with Feed,
Communautes and Discussions named as the reference pages, and four specific complaints - Notifs is
much narrower than Feed and carries a white zone, Agenda has a link to "Associations" and a logo to
remove, Boutique has a logo to remove, Tableau de bord has a logo to remove. Then the general form:
*"toutes les pages devraient garder la meme UI (largeur du contenu principal, logo ou non, tailles
de polices pour les titres et sous-titres, emplacements), et c'est l'occasion de factoriser des
choses"*.

**Two of the three named reference pages are the same component.** `/communities` and `/chat` both
render `MainChatPage`, a full-height three-column shell with no reading column at all. So the only
reference for a *document* page was Feed, and its numbers are what the shared component now carries.

### What was measured, before any change

Every `+page.svelte` in the repo, for the container width and the `h1`:

| page | column | `h1` | logo in the heading |
| --- | --- | --- | --- |
| Feed (`/posts`) | `max-w-[42.5rem]` = **680px** | `text-2xl` + `font-brand` | no |
| Notifs | `max-w-xl` = **576px** | `text-xl` | no |
| Agenda | `max-w-3xl` = **768px** | `text-2xl` | `CalendarDays`, 28px |
| Boutique | `max-w-4xl` = **896px** | `text-2xl` | `ShoppingBag`, 28px |
| Tableau de bord | `max-w-4xl` = **896px**, `p-6` | `text-2xl` | `LayoutDashboard`, 28px |
| Annuaire, Documents, Formulaires, Parametres, Profil, admin | 3 more distinct widths | `text-xl` .. `text-3xl` | 4 more logos |

**Eight distinct content widths across 34 routes, and nothing chose any of them** - each was whatever
the page that came first happened to carry. The visible consequence is the one the user reported:
moving between two tabs of the same app moves the text under the reader.

Two findings the sweep produced that the eye could not:

- **`font-brand` on the Feed's title is a no-op.** `app.css` gave `h1..h6` the Fredoka
  face (since 2026-11-09 only `h1` and `font-display`), so the class made one page look deliberate and the other 33 look accidental while changing
  nothing. It is not set in the shared heading.
- **Three routes nested a `<main>` inside the shell's own `<main id="main-content">`** - a landmark
  inside itself, so a screen reader had two "main" regions to choose between. The shared container is
  a `div` for that reason, and the count is now 1 everywhere.

### What the shared components are

`PageContainer.svelte` and `PageHeader.svelte`, in `src/lib/components/layout/`.

- **The column is the Feed's**, 680px, with the Feed's rhythm (`px-4 py-6 md:px-8 md:py-8`) and its
  `animate-rise-in`. `wide` is a SECOND declared value (`max-w-5xl`) for the four surfaces that are
  editors rather than documents - the form builder, form creation, the export table and the service
  status board - where 680px cannot hold the controls. Two named widths, not eight ad-hoc ones.
- **No bottom padding for the mobile tab bar.** The shell's scroll wrapper already reserves
  `4rem + safe-area`; Notifs was adding `pb-24` on top of it and padding twice.
- **The heading is `text-2xl` bold over `text-sm` muted**, which is the majority convention the
  measurement found - 21 of 34 routes already used exactly that. The two outliers were Notifs at
  `text-xl` and the legal pages at `text-3xl`.
- **NO ICON, on any page.** A glyph beside a word that already names the page costs vertical space and
  makes three pages look like three products. The navigation carries the icons and is where the reader
  looks for them.
- **`backHref` / `backLabel`** is the one place a back link may be drawn, so its placement is the same
  on the five pages that are genuinely sub-pages. The Agenda's was DELETED rather than moved: the
  agenda is a top-level navigation destination, so following its link to `/associations` sent the
  reader somewhere they had never been.
- **`aside`** carries the Feed's `ConversationsMiniPanel`, the one column that lives outside the
  reading width.

### What it covers, and what it deliberately does not

**26 of 34 routes** are on the shared column. The eight that are not, and why:

| left alone | why |
| --- | --- |
| `legal/cgu`, `legal/privacy`, `legal/child-safety` | public legal documents drawn by `LegalDocument` through `PageHeader` (the app's one heading and back arrow); outside French a note says the French text alone governs (`legal_french_only_note`; MiConnect's page is localized and opts out) |
| `c/join/[token]`, `g/join/[token]` | invite landing cards, outside the shell |
| `forms/[id]` | the public form view, whose coloured hero IS its heading |
| `profile`, `profile/[id]` | on the shared COLUMN, but with no `PageHeader`: a profile's title is the person, drawn inside the identity card, and a name above it would say it twice |

Three raw French literals were found in the pages being converted and localized in the same pass -
`Retour aux publications`, `Publication introuvable` and `Gestion de la liste`. Nothing types a string
as user-visible, which is why they survived; the sweep is what surfaced them.

## 13. The composer row, and the rail that clipped every text it had

Two reports from the user on 2026-09-08, both measured before anything was changed, and both with a
cause that is not the one the symptom suggests.

### The composer sat 4px low, on a phone and nowhere else

Measured at 390x844 through CDP, on the live local estate:

| element | phone (390px) | desktop (>=768px) |
| --- | --- | --- |
| `.chat-composer-icon-button` | **44px** | 36px |
| `.chat-composer-send-button` | **44px** | 36px |
| `.chat-composer-textarea`, one line | 36px | 36px |
| centre-line delta, field vs icons | **4px** | 0px |

**THE DESKTOP COLUMN IS 38px SINCE 2026-09-10 AND THE BOX IS NO LONGER THIS ROW'S** - see *One box
for every icon button* below. The 44/36 split this row invented for itself is what the whole app
uses now, at 44/38; the field's desktop padding moved to `0.5625rem` in the same change so the two
still agree, measured 38 against 38.

The row is `align-items: flex-end`. That is CORRECT once the field has grown - the buttons hug the
bottom, as the reference does - and it is only wrong when the field is one line and shorter than the
controls beside it. Below 768px the controls are 44px because a touch target is 44px; the field was
36px everywhere. So the text sat exactly 4px below the icons' centre line, on a phone only, which is
why it survived every look at a desktop browser and got reported twice.

**The height comes from the PADDING, never from a floor above the natural height.** The placeholder is
`absolute inset-0` and positions its text with the same padding as the editor, so a `min-height`
taller than the content leaves the placeholder off the line the real text sits on - that was the
defect this file already records at section 9, and it is why the fix is `padding: 0.75rem` (12 + 20 +
12 = 44) on a phone and `0.5rem 0.75rem` (8 + 20 + 8 = 36) from 768px up. `--composer-field-height` is
declared in the same block as the padding that produces it, so a floor and a padding in two different
files can no longer disagree.

Measured after: **`midDelta` 4 -> 0** on the phone, 0 -> 0 on the desktop.

### The edge controls fold while you type

The user's words: *"sur messenger, les icones sur les bords disparaissent quand tu commences a taper
pour laisser toute la place"*. Three of the four already did this - poll, GIF and the voice recorder
all guarded on `isComposing` - and the paperclip did not, which reads as an oversight rather than a
rule.

It is a **fold, not a removal**: a chevron takes the group's place and brings every button back for as
long as the message lasts. Hiding a control with no way to reach it would mean clearing a half-written
message to attach a file. The request is tracked separately from "is there text", because one flag
doing both would forget it on the next keystroke.

Measured, field width while typing: **206px -> 274px** on a phone (a third more room), 1328 -> 1336 on
a desktop DM where the paperclip is the only control. In a community channel the folded group is
paperclip + poll + GIF + voice.

**One of the fix's own defects was caught by the same measurement.** The chevron is styled narrower
than the buttons it stands for, but it also carried `.chat-composer-icon-button`, and the desktop
block set `width: 2.25rem` on that class LATER in `app.css` - a single-class rule beating a
single-class rule on source order. The chevron rendered at 36px and folding freed exactly **0px**.

**IT WAS STILL 36px UNTIL 2026-09-10, and the two-class rule is not what fixed it.** The desktop
override is gone: the box comes from `.ui-icon-button`, which is in `@layer components`, and
`.chat-composer-icon-button.chat-composer-chevron` is UNLAYERED - unlayered beats layered whatever
the specificity. The chevron is 28px wide at every width now and folding frees 10px on a pointer.

### One box for every icon button, and two sizes rather than four

Measured on one screen of `/chat` at 1280px on 2026-09-09, then decided by the user (*"Poser la
reference ET tout aligner maintenant"*): 163 icon-only buttons visible at once, in FOUR sizes.

| button | before | after |
| --- | --- | --- |
| "Parametres de la discussion" (conversation header) | 40px | **38px** |
| "Joindre un fichier" (composer paperclip) | 36px | **38px** |
| "Envoyer le message" | 36px | **38px** |
| "Nouvelle discussion" (sidebar) | 32px | **38px** |
| "Repondre" / "Reagir" (message hover strip) | 28px | **28px** |

Four gaps of four pixels, side by side. Nobody chose them: each button was written against the one
neighbour its author had in mind.

`.ui-icon-button` declares the box and NOTHING else - 44px below `md` OR on a touch screen, 38px
from `md` up UNDER A FINE POINTER only (the width alone described a touch tablet too, whose header
icons measured 38px in portrait, 2026-09-30), with
`.ui-icon-button--sm` at 28px for a control that only ever appears under a pointer inside a dense
row. **It deliberately does not declare the corner**, which #447 made a four-meaning scale, nor the
colour: one property, one owner. Re-measured after the sweep at 1280px - 38, 38, 38, 38, 28 - and
at the touch form - 44, 44, 44, 44, 28.

**104 call sites moved onto it; the exclusions are held by file and count in
`iconButtonScale.test.ts`, each with its reason.** Two shapes are out by construction rather than
by list: a button whose padding is asymmetric (`px-3 py-1.5` is a pill sized to a label) and a
button that declares no box at all (an inline affordance - the 12px pencil in a comment's meta
row, the cross in a chip). A third is out by name: a box measured against
a neighbour, such as a cross on a 64px thumbnail or the 48px community rail.

**A control drawn under 44px on a touch screen takes `.tap-target`** (2026-09-30, from the
viewport audit in [phone-comparison](../phone-comparison.md)). It changes nothing visible: under
`(pointer: coarse)` a centred `::before` extends the hit box to `max(100%, 2.75rem)` on each axis,
so a 28px pill, a 20px inline link or a 32px avatar is tapped as a 44px target without its row
growing. Eleven controls carry it - the feed pills, the header's "Accueil", the
legal back link, the admin tabs and dashboard link, the notification filters and the profile photo
badge. Both rules are held by `touchTargets.test.ts`.

**ONE EXCEPTION TO THE 44px FLOOR, THE OWNER'S: the chat composer's row on a phone** (2026-11-13,
[keyboard-and-send-motion](keyboard-and-send-motion.md)). Its controls are 40px with a 6px gap (Messenger has none, but our "+" and send are disks; owner, 2026-11-20) and its
field 42px - Messenger's measured row - below 768px only; a touch tablet keeps 44px and its gaps, a
pointer its 38px. `iconButtonScale.test.ts` holds the rule rather than the value: any icon-button box
under 44px is under `pointer: fine`, is the hover strip's `--sm`, or is this row inside
`(max-width: 767px)`.

**A STACKED LIST NEVER TAKES `.tap-target` - its rows take `pointer-coarse:min-h-11`.** Where two
hit boxes overlap, the later element in the DOM wins, so in a column pitched under 44px each box
swallows the lower part of the row above it. On the Mi 9T the legal table of contents (a 21px
pitch) opened section N+1 on a tap on N's centre, 13 entries of 15 - found by `elementFromPoint`
on the device, invisible to any size check since every box measured 44px. The legal lists, the
sidebar channel rows and the admin menu items therefore got a real 44px row instead. The viewport
audit's class `Z` (`tools/phone-bench/viewports.mjs`) probes each control's own drawing for a
neighbour's hit box, so the next stack that takes the class is reported.

### The expanded rail clipped all eighteen of its texts

`w-64` is 256px. The row is `px-3` + a `w-7` icon + `gap-4`, so the text gets
256 - 24 - 28 - 16 = **188px** - and every description in the list is wider than that:

| natural width | text |
| --- | --- |
| 282px | `settings_page_subtitle` - "Preferences, securite et gestion de votre compte" |
| 219px | "Reactions, mentions et commentaires" |
| 205px | "Messages directs et petits groupes" |
| 194px | "Espaces d'associations et canaux" |
| 187px | "Vue d'ensemble de l'application" |
| 178px | "Le fil social de la communaute" |
| 131-149px | the other four |
| 34-113px | every LABEL, which always fitted |

**The 282px entry is not like the others.** The settings row borrows a PAGE subtitle - 47 characters -
where every other row uses a purpose-written `nav_*_desc` of 3 to 5 words. Fitting it would have cost
a 384px overlay, so it was given `nav_settings_desc` instead and the rail sized for the real widest,
219px, with room for the unread badge the two counted rows carry:
24 + 28 + 16 + 219 + 30 = 317px, rounded up to **`w-[21rem]` = 336px**.

Measured after: 18 texts checked at 336px, **0 clipped**.

The lesson is the one section 12 also produced: when one value in a distribution forces a layout
number, check whether it is an outlier in the CONTENT before paying for it in the LAYOUT.
## 14. Four ways to show one thing, and the one that survived

**The user's report, 2026-09-08**, naming three of them: *"Membres d'un salon de communaute ajoute un
element a cote et diminue la largeur du bloc conversation, tandis que 'Medias, liens et fichiers' fait
quelque chose par dessus, et 'Parametres du canal' ouvre un modal. Je pense qu'on pourrait tout faire,
comme sur messenger, avec un blob qui s'ajoute a cote (mais comme les autres blocs, avec les coins
arrondis etc) au lieu de par dessus. On laisse cette histoire de par dessus pour la navbar."*

### There were four, not three

Reading the code for the three named surfaces turned up a fourth with the same job:

| surface | how it drew itself | where the state lived |
| --- | --- | --- |
| Membres (channel) | inline `xl:flex` column **plus** a hand-rolled `fixed` drawer, mounted TWICE | `useConversations` |
| Medias, liens et fichiers | portalled `fixed inset-0` + scrim, on **every** viewport | a local inside `ChatArea` |
| Parametres du canal | `<Modal maxWidth="max-w-4xl">` with its own 16rem tab rail | `useConversations` |
| **Parametres de la discussion** (group/DM) | portalled `fixed inset-0` + scrim + `role="dialog"` | a local inside `ChatHeader` |

The last two are reached from **the same gear icon**: `ChatHeader` called `onOpenSettings` when the
parent supplied one (channels) and otherwise fell back to its own `showPanel`. That fallback WAS the
divergence - one button, two mechanisms, decided by a prop being absent.

Three consequences, all of them things nothing forbade rather than things anyone chose:

- **Two panels could be open at once.** The media sheet's state was a `ChatArea` local and the members
  column's was in the store, so neither could see the other. Opening media over an open members column
  drew a scrim across a column that was still there underneath.
- **The media panel covered the conversation it was describing**, on a 1920px desktop with room for a
  third column, because a child component cannot become its parent's sibling. Where the panel lived in
  the tree decided what it could look like.
- **Escape closed exactly one of the four** - the group panel, through a `svelte:window` handler inside
  `ChatHeader` keyed on that component's own flag.

### What replaced them

`ConversationSidePanel.svelte`, plus a single `sidePanel: 'members' | 'media' | 'settings' |
'conversation' | null` in `useConversations`. **One value cannot hold two panels open**, so the
illegal state stopped being reachable rather than being guarded against.

- **One instance, not two.** A desktop card and a mobile drawer as separate `{#if}` branches would
  mount `children` twice - two copies of the media panel, two decrypt passes, two of every request its
  content makes. The chrome is the only thing that differs, so the media query moves the chrome:
  `.side-panel` is `position: fixed` at the base, and `.side-panel-column` makes it
  `position: static` from 1280px up.
- **The three CSS blocks are contiguous and ascending**, and that ordering is the mechanism. Written
  apart they were wrong: the 1280px rule sat *before* the 768px one, so at 1400px the drawer's own
  top-bar offset won on source order and pushed the column down by a whole bar.
- **Escape, the scrim, the header and the close button are declared once**, in the shell.
- **The shell is shared, and the COLUMN is the opt-in.** Since 2026-09-17 the community settings
  render into it too, from the sidebar - a fourth shape for the same idea until then. What they
  could not take is `position: static`, which needs a row with a place for it; the sidebar covers
  the whole app and has none. So the drawer is `.side-panel`, every panel's, and the column is
  `.side-panel-column`, which a host adds because only a host knows. Measured on the working tree
  at the three rungs: 436 px full-bleed, 448 px inset and rounded from 768 px up, and 320 px
  `static` at 1400 px for the chat panel only.
- **A drawer is PORTALLED and a column is not - the same boolean decides both.**
  `.page-scroll-wrap` carries `will-change: transform`, so it is the containing block for every
  `position: fixed` written inside a page: a drawer left in place is laid out against `<main>`,
  between the header and the bottom bar, and painted under both however high its rung is. The
  conversation panels hid it, because their screen hides `MobileHeader` and `BottomNav` and the
  content area IS the viewport there; the community settings, opened from the conversation list,
  had their foot under the bottom bar. Measured A/B in Chrome, window 958 x 944: a `fixed inset-0`
  child of a wrapper inset to `top: 120` / 734 px tall measures **120 / 734** with
  `will-change: transform` and **0 / 944** without it - 210 px of window unreachable, exactly the
  header plus the bottom bar. A column must NOT portal - at `xl` it is a flex sibling of the chat
  cards, and a node moved to `<body>` has no row left to join.
- **The back gesture is one entry.** `openSidePanel` unwinds the previous panel's history entry before
  pushing its own - stacking them would make one visible panel need two back presses, the second of
  which closes something that was never on screen.

Measured after, at 1920px on the live estate: opening Medias takes the thread from **1480px to 1142px**
and puts a **320px** panel beside it at `position: static`, on the same 18px gutter as the other cards.
Nothing overlays.

### What it cost, said plainly

The channel settings lost their wide two-column form. It was `max-w-4xl` with a 16rem tab rail; a
352px panel can never satisfy that, so the phone layout the file already had - a horizontal tab
scroller over one column - became the only one. Keeping the wide form behind a media query would have
left markup that nothing can ever render.

### The bottom sheet that rides the keyboard

Same session, same class of finding. `Modal` aligns `items-end sm:items-center`, so **every** modal is
a bottom sheet on a phone - pinned to the bottom edge, which means opening the keyboard shoves the
whole panel up the screen and closing it drops it back (*"le fait que ce soit colle en bas n'est pas
pratique (deplacement lors de l'ouverture et la fermeture du clavier par exemple)"*).

`topAnchored` anchors it to the top instead, and the three creation modals - new chat, new channel,
new community, each of which opens with a text field - now pass it. It is a flag and not a change of
default because a sheet is still right for a short modal with no input. `fullViewport` was NOT the
lever: it also blows the panel up to `90rem` on desktop, which a contact picker must not be.

Measured on a Mi 9T, 2026-09-09, keyboard opening and closing on the new-chat modal:

| | layout viewport | panel top | panel height |
| --- | --- | --- | --- |
| keyboard closed | 945px | **34px** | 870px |
| keyboard open | 588px | **34px** | 541px |

The top is invariant, which is the whole claim: the panel re-fits the shorter viewport instead of
being translated by it.

### What sizes a modal panel, and the two utilities that never did

`topAnchored` sets a RADIUS and nothing else, and that is the corrected version - it shipped with a
height and a max-height too, and both were inert or harmful. The rules that actually decide a panel's
box, in the order they win:

| Property | Owner | Value |
| --- | --- | --- |
| max-height | `.keyboard-aware-modal-panel` (`app.css`) | `min(92dvh, var(--app-viewport-height))` **`!important`**, no media query, every panel |
| height on a phone | `[data-keyboard-aware-overlay]` being `items-stretch` | the padded box, for any panel with no explicit height |
| the four insets | `[data-keyboard-aware-overlay]` (`app.css`) | `max(1rem, env(safe-area-inset-*))` on all four sides |

Three consequences a reader gets wrong by reading the component alone. **No `max-h-*` utility in
`Modal.svelte` has any effect** - the `!important` cap outranks all of them, so `fullViewport`'s
stated intent of `96dvh` is not what renders either; the panel measured 540.85px against a `100dvh`
of 587.88px. **A `h-[100dvh]` is redundant under `items-stretch`** and costs 3px of overflow past the
backdrop's own bottom padding. **And `rounded-none` is wrong for every one of these panels**, because
the backdrop's 1rem inset means none of them ever reaches a screen edge - square corners just draw a
slab in a moat.

The same four insets were ALSO set inline by the component, from an exported constant whose last
`max(` was never closed. It rendered anyway - CSS closes a function block left open at the end of a
value rather than dropping the declaration - which is a parser's error recovery standing in for the
value being right. The stylesheet rule is sufficient on its own, proven by the three other
`data-keyboard-aware-overlay` elements that never carried the inline copy, so the constant is deleted
rather than repaired.

## 15. The layer ladder - twenty rungs, and the two inversions that paid for it

**Counted 2026-09-09, before any of this: nineteen distinct z-index values and no scale.** `0, 1, 5,
10, 20, 22, 25, 30, 35, 40, 42, 50, 60, 110, 120, 130, 190, 200, 255, 260, 280, 300, 9999`. Every
one of them was chosen locally, by someone looking at the single neighbour they happened to think
of, which is the only way this number gets to nineteen. The user's report was the general case:
*"Regler problemes de Z-index (les panneaux peuvent se retrouver en dessous d'une partie de
l'interface, comme les bandeaux)"*.

**Two inversions were already in the tree**, neither of them visible by reading the file it lived
in:

| what | was | should have been | consequence |
| --- | --- | --- | --- |
| `MessageMobileActions` vs the banner column | `110` vs `120` | above | a full-screen scrim with a banner painted through it |
| `Sidebar`'s drawer scrim vs its drawer | `42` vs `40` | below | the scrim is a full-screen `<button>`, so the drawer stops answering |

The second was not reproduced live - `drawerMode` did not render on any route reachable from the
test estate - and it is fixed anyway, because the ladder makes it unspellable.

### The rungs

Declared in `app.css` in **ascending order**, so that reading the block is reading the stack. Markup
says `z-(--z-banner)`; twenty-six call sites were converted. **OVERLAYS ARE NO LONGER ON THE LADDER (2026-11-13): see "The overlay stack" below - the sheet, popover, side-panel, modal, guide, viewer and critical rungs were retired, and the toast moved from the 60 shown in the history below to 310.**

| rung | value | what it is |
| --- | --- | --- |
| `--z-nav-scrim` | 22 | the scrim under the expanded nav rail |
| `--z-nav-rail` | 30 | the nav rail, open OR shut - see "A rung that is ANIMATED" below |
| `--z-page-overlay` | 40 | the chat's own banner stack (the day pill is its last row), the composer footer |
| `--z-nav-drawer-scrim` | 42 | |
| `--z-nav-drawer` | 44 | |
| `--z-banner` | 120 | the window-scale banner column in the root layout |
| `--z-toast` | 310 | the answer to what the reader just did, over every overlay; non-interactive |
| `--z-call` | 330 | the full-screen call, ABOVE every overlay and any confirmation; and the banner column while a minimised call's bar is up ([calls](modules/calls-screen-and-sounds.md#two-shapes-one-flag-storescallviewsveltets-minimised)); a minimised call is a row of the banner column, in flow, and the 340 incoming-call rung went with its toast on 2026-10-19 ([calls](modules/calls-screen-and-sounds.md#two-shapes-one-flag-storescallviewsveltets-minimised)) |
| `--z-tooltip` | 400 | follows the pointer, never interactive |
| `--z-skip-link` | 500 | the way out for someone who cannot use a pointer |

**An overlay sits above the banner deliberately** (the stack starts at 200, the banner is 120). A banner is ambient; a sheet is what the reader just
asked for.

### The overlay stack - what is on top is what opened last (2026-11-13)

Every overlay (dialog, sheet, popover, drawer, viewer, guide, confirmation) used to sit on a fixed
rung, and "what a dialog opens must clear it" was enforced by naming one more rung and one more
context reader per nesting (`utils/viewerLayer.ts` and the `--z-viewer-dialog` pair). That is gone.
**An overlay REGISTERS when it opens and takes its z-index from its place in the open order; it
RELEASES on close or destroy.** No component names a rung, so no nesting needs a new one.

- `utils/overlayStack.ts` - the pure stack: `register(label)`, `release(id)`, `placeOf(id)`. A
  z-index is `OVERLAY_Z_BASE` (200) plus two per overlay below it (each owns `z` and `zAbove = z+1`,
  for a drawer's panel over its own scrim); the range ends at `OVERLAY_Z_LIMIT` (310, the toast).
  Closing one below the top closes ranks; a later open lands on top. Past the capacity (55) the
  overlay shares the last slot and `Log.w` accuses a leak. Logs at register and release.
- `utils/overlayLayer.svelte.ts` - `useOverlayLayer(() => open, 'Name')` during initialisation:
  registers in `$effect.pre` (so the first frame already has its z-index), releases when `open`
  goes false and on destroy. Markup: `style:z-index={layer.z}`; the SidePanel sets `--overlay-z` to
  `layer.zAbove` and `.side-panel` reads it.
- Consumers (all of them): `ModalOverlay` (its `layer` prop is gone - sheet, modal and critical are
  one overlay), `Modal`, `CommentsDrawer` (page-level only), `FloatingSurface`, `UserAutocomplete`,
  `SidePanel`, `ComposerGifPanel` (full screen), `EventFormModal`, `PayerEmailPrompt`,
  `GuideOverlay`, `FullScreenViewer`, `ReelViewer`, `CameraOverlay`, `LiveViewer`, `LiveOverlay`,
  `MessageMobileActions`, `MessageEmojiPicker`, `ComposerEmojiPicker`, `PostActionsMenu`,
  `GlassMenuButton`, `CommunityRailMenu`, `EcosystemLauncher`, `ReelActionRail`.
- **The pinned gate tier.** The surfaces that stand between the person and the app take a FIXED
  place above the whole normal stack and under the toast and the call, not an open-order one:
  `BootGate` on top, then `PinModal`, `PinRecovery` (the recovery `ChangePinModal` in
  `ChatBackgroundService`), `BiometricBottomSheet`, `BiometricEnrollSheet`. The membership is one
  explicit allowlist, `GATES_TOP_FIRST` in `utils/overlayStack.ts`; a component passes `gate="..."`
  to `Modal`/`ModalOverlay` and a name not on the list does not type-check. Nothing in the normal
  stack can be drawn over a gate: a viewer mounted by a deep link or a push tap while the PIN is up
  stays under it, and the PIN opened while the boot gate is up stays under the boot gate (tests in
  `shared/overlayLayer.svelte.test.ts`). The normal stack's capacity is what is left below the tier.
- `useOverlayLayer` registers on a DERIVED boolean, so a signal `isOpen` reads (a dropdown's result
  count) changing while it stays open never re-registers it above a later dialog; and a released
  overlay HOLDS its last z-index, so a node playing a `transition:` outro (SidePanel,
  FloatingSurface, MessageMobileActions) is not dropped to `auto` mid-outro. Both are tested.
- What stays on the ladder: navigation (rail, drawer, their scrims), the page layers, the banner
  column, the toast, the call, tooltips, the skip link.
- Behaviour changes to know: a confirmation raised BEFORE another overlay opens is now under it
  (it used to be pinned above); the call (330) still covers every overlay; the toast (310) covers
  every overlay including a confirmation.
- Gates: `layerLadder.test.ts` fails on a `z-(--z-x)` naming a rung that is not on the ladder (a
  retired one) and on a keyboard-aware overlay without `style:z-index`; `callBarLayer.test.ts`
  holds the stack's limit under `--z-call`; `shared/overlayLayer.svelte.test.ts` mounts the real
  components (a dialog over a viewer, a picker in a modal or a drawer, a popover in a nested modal,
  release on destroy).

**AND A RUNG IS NOT A RESERVATION.** `--z-banner` says what the column paints OVER; it says nothing
about what the column DISPLACES, and until 2026-09-14 the answer was nothing at all: the column was
`fixed`, so it took no space and simply covered whatever the top of the page happened to be. What it
covered is the app header, which is `sticky top-0` and therefore lands in exactly that band -
measured on dev at 1440px the banner was 44px tall and hid the header's top 44px, the logo included;
at 390px it was 84px tall and hid the whole 56px mobile header, so a phone showed no top bar at all.
On production the environment banner never renders, but `MaintenanceAdminBanner` and
`MlsFatalErrorBanner` share the column, so the same band went missing exactly when a reader most
needed the header.

The column is now a `shrink-0` row of the shell's own flex column in `routes/+layout.svelte`, and the
sidebar-plus-content row below it is `flex-1 min-h-0`. A row cannot overlap its sibling, so this
holds at any width and for any number of banners with nothing measured and no variable to keep in
step - verified on the local estate at 390px and 1440px with zero, one and three banners up: the row
begins exactly at the column's bottom every time, the shell stays exactly one viewport tall, and the
page never gains a scrollbar. It is the same lesson `.mobile-nav-inset` in `app.css` already records
for the BottomNav at the other edge, which was `fixed` for the same reason and covered content for
the same reason.

**A page that fills the shell asks for `min-h-full`, never `min-h-dvh`.** The height to fill is the
one the shell was LEFT, which is a viewport minus the banners; a whole `dvh` inside a box that is
deliberately shorter is a second, independent statement about one height, and it wins by exactly the
banner's height. `LoginForm.svelte` carried that and would have gained a scrollbar of precisely that
size on the one screen with nothing to scroll.

**Below 60, nothing was touched.** A `z-10` ordering two children of one card competes only with its
own siblings and is invisible to everything else; naming it here would imply it can be compared with
a modal, which it cannot. The boundary is whether the element can be on screen at the same time as
something from another component.

### What keeps it a ladder

`src/lib/styles/layerLadder.test.ts`, and **two of its assertions condemn a raw number rather than
one**, because one cutoff cannot express both halves of the boundary:

- a literal `z-*` of **60 or more**, anywhere in the markup;
- a literal `z-*` of **any value at all** on an element that also carries `fixed inset-0`.

Either failure names the file, the offending token and every available rung. It also fails on a
ladder declared out of order (it caught exactly that on the first run), on two rungs sharing a value,
on any scrim that is not strictly under the panel it dims, and - since 2026-09-23 - on any element
that carries TWO different `z-*` values in one class attribute together with `transition-all`, which
is the subsection below.

**The second branch asserts an ABSENCE, so a sibling test asserts the SWEEP still sees anything at
all** - more than 500 class attributes read, more than five of them `fixed inset-0`. A regex that
stopped matching would otherwise pass for ever, silently, which is the failure mode of every gate
written as "there are none of these".

### The cutoff that a full-viewport overlay escapes, and the dialog that opened under a toast

**"Below 60, nothing was touched" is right about a `z-10` inside a card and wrong about anything
`fixed inset-0`.** The boundary above is stated correctly - *whether the element can be on screen at
the same time as something from another component* - but the gate implements it as a NUMBER, and a
full-viewport overlay is on screen with everything by construction whatever its number is.

Measured 2026-09-14, sweeping the seven hand-written modal containers: `routes/admin/agenda`'s reject
dialog carried a raw `z-50`. That is not a rung - it sits between `--z-page-overlay` (40) and
`--z-toast` (60) - so the dialog opened UNDERNEATH a toast and below every other modal on the page.
`layerLadder.test.ts` never saw it, because 50 is under the cutoff.

Nobody chose that. It is what a number picked in isolation does, and the fix is to remove the choice
rather than to police it: `ModalOverlay` takes a layer NAME (`sheet` / `modal` / `critical`) and
holds the three class literals itself. The literals have to be literals - Tailwind scans source text,
so `z-(--z-${layer})` compiles to nothing and the modal sits at `auto` - and that is exactly what
makes the CALLER able to be dynamic while the scanner stays static.

**THE GATE IS THE FIX, AND THE FIVE EDITS ARE ONLY ITS FIRST OUTPUT.** Lowering the cutoff was
never available: it would condemn every local `z-10` in the tree, which the paragraph above is right
to leave alone. The second branch condemns exactly the case the cutoff's own justification excludes,
and nothing else.

The five it found on 2026-09-14, each a different KIND - which is why none of them was already a
`ModalOverlay`, and why the fix is five different rungs rather than one:

| File | Was | Became | Why that rung |
| --- | --- | --- | --- |
| `BiometricBottomSheet` | scrim + panel, both `z-50` | `ModalOverlay layer="sheet"` | a surface a gesture opened; the hand-rolled pair is gone with it |
| `BiometricEnrollSheet` | the same shape | `ModalOverlay layer="sheet"` | the same |
| `FormBuilder` | `z-40` catcher, `z-50` dropdown | `--z-popover-scrim` / `--z-popover` | the pair designed for exactly this |
| `FormQuestionsSection` | `z-40` catcher, `z-50` picker | `--z-popover-scrim` / `--z-popover` | the same |
| `routes/admin/carte/[id]` | `z-50` full-page editor | `--z-page-overlay` (40) | a page's own surface expanded to the window, not a claim against the window |

**Both halves of a scrim/panel pair move together or the pair inverts.** The catcher is the half the
gate names - it is the one carrying `fixed inset-0` - but it exists to sit one rung UNDER the
dropdown it closes. Renaming only the catcher would have sent it from 40 to 190 and left the panel at
50: a full-screen click target over the thing it dims, which is the `Sidebar` defect this ladder was
written to end, reintroduced by the gate meant to prevent it.

**`CallOverlay` was on the suspect list and is clean** - it took `--z-critical` then (its own `--z-call` rung since 2026-10-19) on its
`fixed inset-0` root. Its class attribute spans lines, which is why a line-oriented sweep could not
say so; the gate collapses whitespace before reading, so it can.

### A rung that is ANIMATED is not the rung it declares (2026-09-23)

**The nav rail's hover panel stopped opening, and the icons flickered.** The rail climbed from a raw
`z-20` to `--z-nav-rail` (30) as it opened - a shape that reads as "it only needs to beat the scrim
while the scrim exists". But `z-index` is an INTEGER, so `transition-all duration-300` INTERPOLATES
it. Measured on the local estate at the rail's own coordinates: it computed **20, then 21, then 22**
on successive frames instead of 30, while its scrim - mounted at 22 in the same flush - sat ON TOP of
the thing it is one rung under. The scrim took the pointer, `mouseleave` fired on the rail,
`isExpanded` went false, the scrim left with it and the pointer came back to the rail: **6 to 14
`mouseleave`s per hover, a ~190ms cycle.** Pinning the rung took it to **0 leaves on 6 of 6 hovers**,
and removing the pin brought it back - reversed twice.

**IT HAD BEEN WRITTEN THAT WAY FOR MONTHS AND BROKE ON A DAY NOTHING IN THE MARKUP CHANGED.** Until
[#967](https://github.com/emse-students/canari/pull/967) an unlayered theme rule was overriding
`transition-property` on every `nav`, `aside`, `header`, `button`, `a`, `input`, `textarea` and
`select` in the app, so this `transition-all` animated nothing at all. Moving that rule into
`@layer base` did not introduce the defect; it DELIVERED it. That is the whole case for a gate rather
than a note.

The fix is both halves, because either alone leaves the class of bug: the rail carries
`--z-nav-rail` **whether it is open or shut** - nothing in the ladder sits between the scrim's 22 and
it, so the second rung bought nothing - and its transition NAMES its four properties, because `all`
is a promise to animate whatever anyone adds next. The colours are named too: a bare
`transition-[width]` beats the `@layer base` crossfade and would drop the rail out of the theme fade
that same commit restored.

**A SINGLE `z-*` PLUS `transition-all` IS NOT AN OFFENCE and the gate does not report it** - a value
that never changes never transitions. Three such elements exist in the tree, all local `z-0` / `z-10`
orderings inside one card, and a gate that accused them is one people learn to silence.

### The thing a ladder cannot fix

**A rung is only comparable inside its own stacking context, and `will-change: transform` makes one
silently - plus a containing block for `position: fixed`.**

`.page-scroll-wrap` carries it for the swipe-between-tabs gesture. Measured on `/chat` at 393px, the
ancestor chain of the message-actions sheet was:

```
.page-scroll-wrap        will-change: transform   -> stacking context + fixed containing block
div.relative.z-10        z-index 10               -> the whole page sits at rung 10
```

So `inset-0` resolved against the WRAPPER's box rather than the viewport, and the sheet's rung was
compared only with the wrapper's own children: a sheet asking for 160 was really asking for
160-of-10, and anything the wrapper does not cover stayed outside the scrim. On the web at 393px the
wrapper happens to fill the screen, which is why the sheet looked right there and was reported wrong
on the phone.

**Anything that must escape a page entirely has to be portalled to the body.**
`MessageMobileActions` now is; `UserAutocomplete` already was. `transform`, `filter`,
`opacity < 1`, `contain: paint` and `isolation: isolate` are the same trap.

**The trap does not need `will-change` - a plain `:hover` transform springs it just as silently,
and the element it traps need not even be full-page (2026-09-18, reported by a user: a post's
overflow menu opened below the next post in the feed).** `PostCard` lifts on hover
(`hover:-translate-y-0.5`), and the card a menu opens ON is exactly the card under the cursor - so
opening the menu is the one moment its OWN card becomes an isolated stacking context.
`PostActionsMenu`'s `z-(--z-popover)` still won against everything else inside that context, which
is why the number looked right by every local check; from OUTSIDE, the card's own box is still
`z-index: auto`, and the next post - later in DOM order, same layer - painted over the whole card,
popover included. `PostActionsMenu` is now portalled too, positioned against its button with
`bindFixedPopover` rather than `absolute top-full`.

## 16. Three questions measured and settled, so nobody counts them again

Each of these closed a backlog entry on 2026-09-09. They live here rather than there because a
closed entry has to LEAVE the backlog - the story goes to `CHANGELOG.md`, the rule to
[durable-rules](../durable-rules.md), and the measurement to the page it is about, which is this
one.

**The emoji picker scrolls, and it stays on screen, INCLUDING at the edges.** Measured on the live
app: the shadow root's `.tabpanel` reads `clientHeight=263` against `scrollHeight=880` and
`scrollTop = 400` takes; the panel is `350x400 at 332,177`, fully inside. Forced to a `1000x420`
viewport and opened from the FIRST and the LAST bubble in a thread, it lands `352x282 at 420,130`
and `352x340 at 344,8` - both entirely inside, both scrolling. The inline `height:` that the old
report blamed was already gone, and deleting it was NOT sufficient on its own: with `flex-1` kept,
the section still measured 973px inside 417. `min-h-0 w-full flex-auto` is what sizes correctly, and
the reason is in the component's own comment.

### Two more, from the graphical pass itself (2026-09-14)

Both were written down on the way through as defects to fix, and **neither survived being measured**.
They are here because the next reader of a network panel or a DevTools Issues tab will reach for the
same two conclusions, and the evidence against them is cheap to record and expensive to re-derive.

**A face with no photo does NOT cost a request per load.** The note said `GET /api/users/<id>/avatar`
404s on every page load and that the client should have learnt it from the user payload instead.
Measured on the local estate: the endpoint answers `404` with `Content-Length: 0` and
`Cache-Control: public, max-age=600`, and the browser honours it. Three `fetch`es in one document
gave `transferSize` 300, then **0**, then **0**; after a full reload, **0** again, in 1 ms, with no
network request at all. So the cost is one bodyless 404 per face per ten minutes per device, which
is the freshness policy the endpoint was deliberately given - an avatar can appear in MiGallery at
any moment, and core-service cannot know that it has without asking.

Carrying a `hasAvatar` flag on the user payload would not remove those requests; it would MOVE them,
from a lazy per-face `fetch` the client can cache to a per-user upstream call made while a list is
being assembled, and it would make the user payload fail when MiGallery does. **The discriminator
this rule asks for has to be known to the layer that would carry it, and here it is not.**

**Chromium DOES warn about a lone `apple-mobile-web-app-capable` (re-measured 2026-11-01).** An
earlier note here said it did not (Chrome 153); on Chrome 156 a bare page carrying only the Apple tag
logs `<meta name="apple-mobile-web-app-capable" content="yes"> is deprecated. Please include <meta
name="mobile-web-app-capable" content="yes">` as a `warn`, and a page carrying BOTH tags logs nothing.
So `app.html` keeps both: the standard name silences Chrome, the Apple one is the only spelling Safari
reads for "added to the home screen, opens without Safari's chrome". There is no web app manifest in
this repository, so neither name installs anything by itself.

**`MIN_USEFUL_HEIGHT` exceeding the room on the chosen side is not a fault.** A panel smaller than
it shows a header and a clipped first row, so the height is KEPT and the panel is moved instead.
What it may never exceed is the viewport, and that IS enforced. Both are pinned in
`fixedPopover.test.ts`.

**Two things were looked for and NOT found, while sweeping the corners.** The 73 raw hex values in
markup are overwhelmingly legitimate - canvas drawing in `AssociationLogoCropper` and
`PosterCanvas`, and the swatch DATA in `ColorPicker` and `EditProfileTab`, where a literal colour is
the content and not a token violation. The nine `text-[Nem]` values are proportional sizing, a
different intent from the seven `--text-*` steps. Neither is a finding, and counting them as one
would have made the sweep wrong in the other direction.

### The association tile: one card, five copies, and a colour that existed all along (2026-09-13)

`/associations` and `/lists` drew the same card FIVE times between them - "mes associations", every
active association, the archived fold, a campaign shelf, and the archived list fold. Every copy
`truncate`d the name and cropped the description at a raw `max-h-[2.75rem]`, which is what five
copies of a decision always means: fixing one fixes one.

**The pixel crop was measured, not merely disliked.** Against this app's own compiled CSS, that
`max-h-[2.75rem]` is 44px where the line box is 20.625px - it stopped **2.13 lines in**, leaving the
tops of the third line's letters showing. The replacement is a line CLAMP, which cuts on a line
boundary and says so with an ellipsis: 165px of description becomes 62px, exactly three line boxes.

**The clamp goes on the CONTAINER, not on the paragraph**, and that is the part worth writing down.
A `-webkit-box` clamps everything inside it as one run of lines, so a two-paragraph description is
cut once, at the third line, wherever it falls. Clamping the first paragraph instead cuts each one
separately and rendered 95px where 57 was asked for - a truncation that forgot to truncate. All
three numbers came from a browser at the real 240px column.

**AND THE TILE NOW CARRIES `Association.color`, WHICH NOTHING IN A WALL HAD EVER READ.** The field
has fed the calendar and the Carte de la Vie Asso for months, and `cardGrid.ts` sized its 15rem
minimum with *"an association's colour bar"* explicitly in the budget - a bar no tile ever drew. So
this is not a new design: it is `CardTile`, which already implements that accent (the top bar, the
hover outline gated on `(hover: hover)`, a `contrastColor`ed badge), finally being called from the
page the grid was sized for. The fallback is the one the rest of the app already spells,
`generateAvatarColor(name)`, so one association is one hue everywhere.

`CardTile`'s header row became OPTIONAL for this, and only for this: the tile puts an
`AssociationAvatar` beside the name because that falls back to INITIALS where the header frame falls
back to a generic glyph, and an association with no logo would lose the one mark that tells it
apart. Absent, never empty.

## 17. The width sweep - three references, 52 routes, and the three pages that invented a number

Section 12 gave the app one page column and two named widths. This section is what happened when
every route was actually MEASURED against it, and against the web, on 2026-09-10. The user's
report: *"Il y a des disparites importantes de largeur, et c'est tres bizarre. C'est tres bizarre
quand c'est trop large, trop etroit, ou quand ca change tout le temps."*

### 17.1 The three web references, measured the same day at a 1920px window

Geometry only. Facebook and Messenger are read for element boxes and computed colours, never for
content, and no capture is kept.

| Reference | What was measured | Value |
| --- | --- | --- |
| Facebook, feed | the post column | **680px exactly** - 153 elements at that width, three articles each `left 613, width 680` |
| Google Agenda, month | `[role=main]` | **1592px** (`left 256, right 1848`) - effectively full-bleed |
| Amazon, catalogue | `.a-container` | **1905px**, full-bleed |
| Amazon, tiles | the most repeated tile width | **205px** (290 elements), then 207, 290, 192, 306; the main product grid is 5 columns of **331px** |

**Canari's own doctrine survived the comparison unchanged.** `reading: 680` is Facebook's feed
width to the pixel, and `grid: 1600` is within half a percent of Google Agenda's 1592. Nothing in
`pageWidth.ts` moved as a result of this sweep - which is the useful outcome, because it means the
disparities were pages NOT USING it rather than the values being wrong.

### 17.2 What the sweep found

**27 of 52 routes do not use `PageContainer` at all**, and most of them are right not to:
`/communities` renders `MainChatPage`, the full-height three-column shell, exactly like `/chat`.
Two GROUPS, though, had invented a width, and both did it in a place that reached many pages at
once:

| Group | Was | Now | Why it mattered |
| --- | --- | --- | --- |
| `/admin/*`, 11 pages | `mx-auto max-w-4xl` = **896px** in `admin/+layout.svelte` | `PageContainer width="tool"` = **1024px** | A FOURTH width, and being an ANCESTOR it CLAMPED the pages below it - `/admin/status` declared `width="tool"` and was drawn at 896 with nothing reporting the difference. Measured at 1440px: eleven pages, eleven times 896. |
| `/legal/*`, 3 pages | `mx-auto max-w-2xl` = **672px** | `PageContainer width="reading"` = **680px** | A FIFTH width, on the same element as the heading, so it capped the chrome too. |

**A fourth width applied by an ancestor is worse than one applied by a page**, because the page
still declares the right thing and every instrument agrees with it. The only way to see it is to
measure the rendered box, which is why this sweep exists.

### 17.3 The card wall - the rule had the wrong shape, and six copies hid it

Six grids across `/associations` (3), `/lists` (2) and `/shop` (1) carried the identical literal
`grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4`. Six copies of one decision is a decision
nobody can change; but the deeper fault is that **a fixed column count states the wrong thing**. It
says how many cards to draw and lets the WIDTH fall out, so a card's size depends on whichever page
column it happens to sit in - and once `grid` pages went to 1600px, four columns meant **388px
tiles**, roughly double Amazon's dominant 205.

`frontend/src/lib/components/layout/cardGrid.ts` inverts it: the CARD's minimum is stated at
`15rem` and the column count follows.

| Window | Was (4 cols at the cap) | Now |
| --- | --- | --- |
| 1280px | 4 x ~267px | 4 x **267px** |
| 1440px | 4 x ~308px | 5 x **242px** |
| 1920px | 4 x **388px** | 6 x **253px** |

All three pages measure identically, which is the property that was missing. `cardGrid.test.ts`
asserts every card wall uses the constant - **by naming `CardTile` rather than by matching classes**,
and §17.7 is the story of why the first version of that guard, which matched the ladder
`sm:grid-cols-2 lg:grid-cols-3`, missed four walls including the one the user reported next.

`auto-fill` and not `auto-fit`: `auto-fit` collapses the empty tracks and stretches the survivors,
so a section holding one association would draw a single card 1600px wide. Every one of these
grids can hold one item.

### 17.4 Two defects the narrower tile surfaced, and they are the same defect

A number input inside a shop tile could not shrink below its intrinsic ~170px, so the currency
label beside it was cut off by the card's edge at 242px. The cause is that **a flex item's
`min-width` is `auto`, which resolves to min-content** - the exact rule that made a grid `1fr`
track overflow `/calendar/export` in the same sweep, since `1fr` is `minmax(auto, 1fr)`. One rule,
two symptoms, two call sites: `min-w-0` on the flex item, `minmax(0, 1fr)` on the grid track.

**A layout bug that only appears at a narrower size was always there.** Neither of these was
introduced by the width work; both were held out of sight by a container wide enough to hide them.

### 17.5 The legal documents

Sharing the shell (`lib/components/legal/LegalDocument.svelte`) is the smaller half. The design was
*"vraiment pauvre"*, and the three causes are each a rule:

1. **The body was set as caption text** - `text-text-muted text-sm` on nearly every paragraph of a
   legally binding document. A muted colour means "subordinate to something", and there was nothing
   for it to be subordinate to. The one place it IS right is a note ABOUT a clause, which is what
   `.legal-fineprint` is for.
2. **Everything was a card.** Twenty-odd `rounded-xl border bg-white/10` blocks meant the two that
   are genuine warnings - the encryption note, the CSAE prohibition - read exactly like a list of
   defined terms. Cards are now spent on callouts only; a definition list is a `<dl>` with a
   hanging rule.
3. **It wore the login screen's glass.** `bg-white/20`, `border-white/40`, `shadow-2xl` and a
   centred favicon work over the auth screen's backdrop and float over nothing on a document route.

The type is set once, on the elements, in the shell's own `:global()` block: three documents
totalling ~900 lines cannot hold one measure if every paragraph restates it, and they did not. The
table of contents uses an `IntersectionObserver` rather than `:target`, because `:target` only
changes when the reader CLICKS - scrolling would leave it pointing at whatever was clicked last.

### 17.6 An instrument fact this sweep cost an hour to

**The local estate's frontend image is `frontend/build`, and that directory means two different
things.** A bare `bun run build` produces the adapter-static SPA; the SSR container needs
`BUILD_WEB=1 bun run build`, which produces adapter-node with an `index.js` at the root. Building
without it and baking the image leaves the container crash-looping on
`Cannot find module '/app/index.js'` while nginx still serves the PREVIOUS assets - so the site
answers, the pages render, and every measurement is of the old build. Rebuild both `frontend-ssr`
and `nginx`, and always through the Makefile's env file: `docker compose` without
`--env-file infrastructure/.env` starts garage with a blank RPC secret and takes half the estate
down with it.

### 17.7 The seventh wall, and a guard narrowed to the shape of the defect it already knew

The sweep of 17.3 shipped, and the user came back the same evening with a screenshot: *"Les tiles
de /shop m'ont l'air tres large toujours."* They were. Two partnership tiles, **660px each at a
1384px window**, against the 205px Amazon tile the sweep had measured against.

**The wall was real and the guard reported the tree clean.** `PartnershipCardList.svelte` carried
`grid gap-4 sm:grid-cols-2`, and it escaped `cardGrid.test.ts` twice over, for two independent
reasons - either one alone would have been enough:

1. **The walk covered `src/routes` only.** This wall lives in `src/lib/components/shop/`, where the
   scan never went. Three more were found there once looked for.
2. **The pattern demanded the full ladder** `sm:grid-cols-2 lg:grid-cols-3`. This wall stops
   climbing at two columns, so it never matched.

The second reason is the instructive one, because it was **deliberate**. A first draft had matched
any `sm:grid-cols-2` and caught `/calendar`'s start/end datetime pair - a form row, correctly a
fixed count, because two inputs do not re-flow into three. The response was to narrow the pattern
to the ladder the six known copies happened to share. **That reasoned about the false positive and
threw away the true positive hiding behind it**: the guard was left describing the copies it was
written against rather than the rule it was meant to hold.

**So the rewrite names the thing instead of the styling.** `CardTile` IS the card, and a grid that
renders one is a card wall by construction - a fact no re-typing of classes can disguise. Measured
against the population before being believed, per the standing rule: a draft matching any grid
above an `{#each}` accused **21** places - a PIN keypad at 3 columns, a month at 7, a colour
palette at 5, a photo mosaic at 2 - every one a fixed count that IS the design and must never
re-flow. **None of them renders a `CardTile`, and that is the entire difference.**

Four walls were repaired: `PartnershipCardList`, `AssociationDetailView`'s products, and the
`EditBoutiqueTab` / `EditPartnershipsTab` edit grids. Measured on the compiled stylesheet:

| Window | Was (`sm:grid-cols-2`) | Now (`CARD_GRID`) |
| --- | --- | --- |
| 1384px (the user's) | 2 x **660px** | 5 x **254px** |
| 1600px | 2 x 768px | 6 x 245px |
| 1920px | 2 x 792px | 6 x **253px** |

The 253px at 1920 is the same figure 17.3 records for the other three pages, which is the property
that was missing. **`auto-fill` earns its keep here specifically**: the screenshot showed a section
holding exactly TWO cards, and `auto-fit` would have collapsed the empty tracks and stretched those
two back to 660px each - the defect restored by the fix.

**Two things the rewrite is careful about.** The guard now carries a second assertion that it
FINDS the walls it checks, and that assertion failed on its own first run: the pattern was
case-sensitive, every repaired wall spells `{CARD_GRID}` in upper case, so it matched zero grids
and the offender check passed vacuously - the exact failure of its predecessor, reproduced within
minutes. And its floor is **five, measured**, not the seven a first draft guessed from the "six
copies" story: six files render `CardTile`, five in a wall, and `CardIconEditor` draws one tile as
a preview of an icon being chosen, which is correctly not a grid at all.

### 17.8 `/calendar` - the page the sweep never touched, and the shape it was missing

**`/calendar` was not in 17.2's table**, and that was not an oversight in the measurement so much
as a limit of what the measurement asked. The sweep compared page WIDTHS against three references
and moved the two groups that disagreed; `/calendar` was already `grid` (1600px), which is the
right width for a month. It was the ARRANGEMENT inside that width that was wrong, and a width
audit cannot see an arrangement.

The user named it exactly (2026-09-10): *"On pourrait reprendre exactement les formes de
/calendar/export pour /calendar (pour la version web du moins), avec le calendrier a droite et le
panneau a gauche."*

**What was there.** Everything stacked: a full-width control bar (month navigation, association
filter, export and subscribe), then the month grid, then the events of the selected day BELOW the
grid. Two consequences, both measured at a 1440px window:

- the month had the whole column, so seven columns came out at **182px each**, and
- the day you clicked rendered under a 700px-tall grid, which on that window is below the fold.

**What it is now** - `lg:grid-cols-[360px_minmax(0,1fr)]`, the identical declaration
`/calendar/export` uses, with the rail `lg:sticky lg:top-4`:

| | Was | Now |
| --- | --- | --- |
| left rail | none | **360px**, sticky, holding nav + filter + actions + the selected day |
| month grid | 1272px | **896px** |
| day cell | 182px | **128px** |

**This is also Google Agenda's shape**, which matters because Google Agenda is one of the three
references this page was measured against in the first place. Its `[role=main]` measured 1592px at
a 1920px window with its left edge at 256 - that 256 is a fixed rail, and the month takes the rest.
17.1 recorded the width and not the arrangement, so the sweep copied the number and missed the
form.

**The rail is 360 and not 256 because the user asked for the export page's shape exactly**, and
that page states 360. The cost is visible and worth stating: at a 1920px window the day cell comes
out at **173px**, inside Google's own band, but at 1440px it is 128px, which is narrower than
Google would give (~169px). Narrowing the rail toward 300px is the lever if that reads too tight;
nothing else needs to move.

**One defect fell out of the narrower cell, and it was always there.** On a day whose first event
carries a long title, the centred title ran straight over the absolutely-positioned day number in
the corner - "29" rendered as "2". At 182px cells `px-3` left enough slack that the two never met.
**This is 17.4's lesson a second time: a layout bug that only appears at a narrower size was
already there**, held out of sight by a container wide enough to hide it. What it took to actually
close it is 17.9.

### 17.9 The month grew, took the sheet's title, and the day number stopped being overrun twice

**The ask, verbatim** (user, 2026-09-10): *"Tu peux afficher plus grand (en hauteur) le calendrier,
et mettre le titre 'Septembre'... En fait tout comme l'export PDF, qui est tres bien, bien
lisible."* So the reference for this section is not Google or Facebook - it is `/calendar/export`,
which is the version of this same calendar the user already finds comfortable.

**The sheet's geometry, from `lib/utils/calendarExport.ts`**, which is an HTML-string generator for
a fixed 1080x764 A4-landscape page rather than a component: `HEADER_H = 88`, `WEEKDAY_ROW_H = 40`,
`CELL_H = floor((764 - 88 - 40 - 20) / nRows)` = **123px for a 5-row month against a 154px cell
width**, the month title 30px Fredoka centred in the header, and the first event slot a flex
column - **day number in its own 20px row, title centred below it**.

| | Was | Now | The sheet |
| --- | --- | --- | --- |
| month title | none on the grid | **"Septembre"**, 28px Fredoka | 30px Fredoka |
| day cell | 127 x **100** | 127 x **128** | 154 x 123 |
| whole card | 620px tall | **748px** | 764px |

Measured at the user's 1440x950 window, September 2026 (5 rows).

**Three things were copied and one was deliberately not.** Copied: the title band, the cell height,
and the first slot's flex column. Not copied: the sheet's 9px font floor. `app.css` states that
`--text-2xs` is 12px and that "nothing goes below this", 9px being "the single largest contributor
to *pas assez ergonomique*". So `fitEventText` gained a `minFontSize` parameter defaulting to 9 -
the sheet's behaviour byte-for-byte - and the screen passes 12. At that floor the ladder can only
land on 12 or 13, which are exactly `--text-2xs` and `--text-xs`: **the screen never leaves the
scale**, and the component emits the token rather than the number so it cannot drift off it.

**The "29" defect took two fixes, and the first one is the interesting failure.** 17.8 reserved
`px-5` on the first slot. That treats the symptom as horizontal, and it is not. A day with THREE
events splits a 128px cell into 42px slots; the number takes 20; a title clamped to two lines wants
`2 x 12 x 1.25 = 30px` in the 22px that remain, so the centred span overflowed its row in both
directions and painted over the number again - visibly, on the 29th, in the screenshot taken to
confirm the first fix. **`line-clamp-2` was a guess about how much room a slot has.** The fix is
not a bigger inset but the sheet's own two answers: a row the title cannot enter, and a clamp
computed from the height rather than written down. `fitEventText` is now exported and called by
both, so the screen and the sheet cannot disagree about what fits.

**One number, one statement.** The cell height is an inline `min-height:{CELL_H}px`, not a
`min-h-32` utility, because the slot arithmetic needs the same figure: a class and a constant would
be two statements of one fact, and a drift between them shows up only as titles that no longer fit
boxes they were sized for. There is also no breakpoint on it - `MonthCalendarGridRich` renders only
above `SCHEDULE_AGENDA_QUERY` (767.98px), so the `sm:` variant the cells used to carry could never
not apply.

**What guards it**: four tests on `fitEventText` in `calendarExport.test.ts` - the sheet still gets
its 9px floor, the screen never goes below 12, the day-29 case resolves to one line, and across
every height from 4 to 200px at both floors the clamp never asks for more height than it has.

**The controls became snippets, and not to save typing.** They have two homes now - the phone's
bar and the desktop's rail - and the phone's branch is byte-for-byte what it was. Copying them
would be two month navigations able to disagree about what `prevMonth` resets, in a component
that already sets `selectedDay = null` from three places.

### 17.10 The five columns the sweep could not see, and the guard that can (2026-09-14)

17.2 measured 52 routes and was right about all 52. **Five page columns were still hand-written**,
because a width does not have to live in a route:

| Where | What it wrote | Why 17.2 missed it |
| --- | --- | --- |
| `AssociationDetailView` | `mx-auto max-w-4xl` = **896px** | a COMPONENT. `/associations/[slug]` and `/lists/[slug]` are eight-line files that render it, so the width sat one level below every file the sweep opened - and it reached TWO route families at once, exactly like the `admin/+layout.svelte` ancestor case |
| `forms/[id]` | `mx-auto max-w-2xl` = **672px** | eight pixels off the reading measure. Nothing looks wrong at 8px |
| `forms/[id]`, sticky bar | the same literal again | it is rendered OUTSIDE the column so it can stick, so the alignment is restated - and restating the value is what lets two numbers drift |
| `c/join/[token]`, `g/join/[token]` | `mx-auto max-w-md` = **448px** | two byte-identical files, and neither reads as a page |

**A COUNT OF ROUTES IS NOT A COUNT OF PAGE COLUMNS.** Same shape as the standing rule that a count
of call sites is not a count of implementations: the sweep counted the things it could enumerate,
and the defect lived in what that enumeration was a proxy FOR.

**What each became.** `AssociationDetailView` took `width="tool"` - the identical 896 the eleven
admin pages carried, becoming the identical 1024 they became - and **that single column lasted until
2026-09-14, when the mixture that justified it was read the other way**: a page that is prose on one
tab and a card wall on the next has no one right width, and a compromise fits neither half. It now
picks per ACTIVE TAB - `grid` for `calendar` (a month, `pageWidth.ts`'s own example for `grid`),
`shop` and `partnerships` (the same card walls `/shop` and `/associations` draw at `grid`), `tool`
for `about` and `members`. Capping the card walls at 1024 never shortened anything, it drew fewer
columns; and the calendar tab could not hold `/calendar`'s 360px rail until it had the width (user:
*"les pages doivent utiliser l'espace disponible. Donc si on a besoin de la largeur, on prend la
largeur"* - [calendar](modules/calendar.md)). The about text carries `PAGE_WIDTHS.reading` itself,
so widening the page never lengthens a line - which is what makes the widening free. `forms/[id]` is `width="reading"` and its sticky bar
takes the same constant rather than a second copy of the number. The join pages are
`PageContainer`s whose CARD keeps the 448 - that number was never wrong for a card, only for a page.

**The header was cutting the name off, and the measurement is brutal.** Measured at 375px against
the app's own compiled CSS: the `truncate`d `h1` had a **98px** box for content needing **573px** -
83 % of an association's name gone - because avatar and actions were both `shrink-0` in a row that
never wrapped, and `min-w-0 flex-1` handed the name what was left. With `flex-wrap`, `basis-64` and
the actions taking their own line below `sm`, the same name draws **325px over two lines with
nothing clipped**, and the card goes 122px -> 260px. That is the user's *"sur mobile, la plupart des
textes sont coupes"*: the same defect the association TILES had, in the page that exists to show
a name.

**The guard is `pageColumn.test.ts`, and it is a NUMBER rather than a list.** `mx-auto` plus a
max-width of **640px or more** is a page column, whatever the file calls it. 640 sits just under
`reading` (680) and just under the `max-w-2xl` (672) that `forms/[id]` had, so nothing can park
beside the scale; below it nothing is asserted, which is what lets the join cards keep their 448
without an exemption list. It collapses whitespace across the whole file before matching, because a
class attribute that spans lines is how the 2026-09-13 overlay sweep left two components unread.

**The management page (`/associations/[slug]/edit`, 2026-10-05) was the sixth column nobody counted**: it took `PageContainer`'s default `reading` (680px) while the association's own page above sat at `tool`/`grid`, so going from one to the other moved the whole column (user, with screenshots). It is now `width="tool"` (1024px), the same named shape the public page's `about`/`members` tabs use - one declared value, no raw `max-w-*`. The Membres/Paiements/Achats tabs were the reason to look twice and they only gain room.

Every value here was read off the running app, not off the Tailwind docs: `max-w-4xl` 896,
`max-w-5xl` 1024, `max-w-[42.5rem]` 680, `max-w-2xl` 672, `max-w-md` 448.

### 17.11 The shop wall is wider, and still `auto-fill` (2026-12-06, corrected 2026-12-08)

A shop tile (`ProductCard`, `MembershipCard`) carries a title, a badge, five amount chips and a
full-width button, so it has its own wall, `SHOP_CARD_GRID` in `layout/cardGrid.ts`, with a 24rem
minimum instead of 15rem. On 2026-12-06 it was also switched to `auto-fit` so that "a lone product
spans the full width"; that is exactly the 17.3 defect again, and the owner's reading on
2026-12-08 was a single recharge tile stretched across a 1600px page. It is `auto-fill` again:
empty tracks are kept and a lone tile stays 24-32rem wide. `cardGrid.test.ts` now refuses
`auto-fit` in the shop wall as it does in `CARD_GRID`.

## 18. One association, one colour - the defect that was two right answers

An association picks a colour, or it does not. When it does not, the app derives one so that it is
at least STABLE. That derivation existed **thirteen times**, in two families that had been seeded
differently, and the result was visible to any member: a club with no colour of its own was drawn in
one hue on its tile in `/associations` and in a different hue on its events in `/calendar`.

| Family | Seed | Sites |
| --- | --- | --- |
| card accent | `name` | `AssociationDetailView`, `AssociationTile`, `EditBoutiqueTab`, `EditPartnershipsTab`, `routes/shop` (x2) |
| calendar accent | `id` | `feedEvents`, `MonthCalendarGridRich` (x2, the second is the co-owner line), `calendarExport` (x2, likewise), `routes/admin/agenda` |
| a third spelling | `id`, with `?.trim() \|\|` rather than `??` | `carte/generator` |

**Nothing was wrong at any single site.** Each of the thirteen expressions is obviously correct
where it stands; the duplication is not the defect, it is the reason the defect was invisible. Only
a reader holding two screens side by side could see it, and a reader holding two screens is not a
test.

**The seed is the `id`.** An id survives a rename; a name does not, so the `name` family repainted
an association on the day it changed its title - silently, and only on the six screens that used it.
The id was also already the majority (the calendar's six plus the carte, against the cards' six).

**`color?.trim() ||`, never `color ??`.** `??` only rejects `null` and `undefined`, so an
association whose colour was saved as an empty string kept `''` AS its colour and rendered
`style="background: "` - not a fallback, an absent accent. One of the thirteen already had this
right; twelve did not.

**The guard is a TREE guard, and it has to be.** `lib/associations/accent.test.ts` unit-tests
`associationAccent` and then walks `src/lib` and `src/routes` for a `generateAvatarColor` call
sitting beside a `color` fallback - the shape, not the function, because `generateAvatarColor` keeps
honest users (a member's avatar in the trombinoscope is seeded on a USER id). **A unit test of the
shared helper would have passed on every single day the two families disagreed.** It reads `.ts` as
well as `.svelte`: four of the thirteen sites were plain TypeScript, which is how the first sweep -
markup only - came back with eleven.

The count itself hid twice, and for the same reason both times: a sweep that counts FILES misses the
co-owner maps, which derive the accent a second time one line below the primary, inside the same
function. Eleven, then twelve, then thirteen.


## 19. Selecting a tab was what stopped its name fitting

> **SUPERSEDED THE SAME DAY, AND KEPT FOR WHAT IT EXPLAINS.** The bar stopped drawing text on
> 2026-09-14 (section 23), so this cell budget constrains nothing, `shortLabel` is gone from
> `AppPlace` and `bottomNavLabels.test.ts` is now `bottomNavNames.test.ts`. What survives is the
> reasoning: this is the measurement that proved a four-cell bar cannot hold a name at the type
> floor, which is half of why the labels went.

**A bottom-bar cell is a quarter of the window, and it is the narrowest measure in the app.** The
bar draws the four `mobileNav` places, so the cell is `width / 4`: 97.5px at 390, 93.8px at 375, and
**90px at 360** - one of the commonest Android widths, and narrower than the 375px this page
measures everything else against.

Measured at the `--text-2xs` floor (12px; section 3 says nothing goes below it) against the app's own
compiled CSS, 2026-09-14:

| label | 500 | 700 (active) | narrowest cell it fits |
| --- | --- | --- | --- |
| Feed | 26.3px | 26.8px | 108px |
| Discussions | 63.8px | 65.2px | 261px |
| Communautes | 78.3px | 80.1px | 321px |
| **Tableau de bord** | 89.4px | **90.2px** | **361px** |

**The active state is what pushed it over.** A selected tab goes from weight 500 to 700, and bold
text is wider - so at 390px "Tableau de bord" had 89.5px of room and wanted 90.2px. It fit until it
was chosen, and choosing it clipped it to "Tableau de bo...". **0.7px**, which is the shape of the
defect rather than its size: the same label failed by 0.2px at 360px and by 10px at 320px.

**The padding was taken from the only element short of room.** `px-1` on the anchor spent 8px of a
90px cell on side padding the 24px icon never needed, and the label is the widest thing in the cell.
It is gone; the label gets the cell.

**That is not enough, and no layout on this page could be.** Even with the whole cell, 90.2px does
not fit 90px. **One string was being asked to work at two widths that are not comparable** - the
expanded sidebar rail is `21rem` (336px), where "Tableau de bord" is the right name and reads well.
So `AppPlace` carries a second one: `shortLabel`, identical to `label` for every place whose name
already fits, and "Tableau" (44.1px) for the dashboard. Nothing else changed name.

**The guard was a CHARACTER budget, and it said so.** happy-dom lays nothing out, so
`bottomNavLabels.test.ts` converted at the rate the table above gives - 90.2px over 15 characters is
6.01px each, and the widest sample is 6.70px - and caps a short label at **12 characters**, which is
80.4px at the pessimistic rate against a 90px cell. It runs in **both locales**, because a
translation is exactly how a name nobody measured gets in. Raising the number needs a new
measurement written beside it.

**Below 360px the bar still relies on `truncate`**, and that is deliberate rather than unnoticed:
"Communautes" wants 80.1px against a 320px cell of 80. 320px is an iPhone SE (2016); this page's
reference is 375.

## 20. The truncation census - 131 clips, and the one place none may be

From the user, 2026-09-14: *"si dans une utilisation normale il y a des choses tronquees, c'est
qu'il faudrait revoir la mise en page"*. Swept the same day: **115 `truncate` and 16 `line-clamp`
across 66 components**. They are not one defect, and treating them as one would either forgive the
real one or churn sixty files. Three categories, each with its own answer.

| Category | Count | Verdict |
| --- | --- | --- |
| A page's own `<h1>` | 2 | **Never acceptable** - fixed 2026-09-14, guard added |
| A heading in a bar or card with actions beside it on one line (`<h2>`) | 4 | Correct as it stands; wrapping moves the actions |
| A list row, a preview, a filename, a poll option | ~125 | Correct; the full value is one tap away |

**THE `<h1>` RULE, AND WHY IT IS THE ONLY ONE WORTH A GUARD.** A page title names the page the
reader is already on, so there is nothing to tap through to - and the page has a whole column to
give it, so the text WRAPS: one more line, nothing clipped. The two offenders were **the same
header written twice**:

| | shape | what the name got at 390px |
| --- | --- | --- |
| `profile/[id]` | `flex flex-col gap-5 sm:flex-row` | the whole column |
| `profile` | `flex items-center gap-5` at every width | **183px** - 96px avatar, 40px of gaps, ~39px of settings link |

One had been fixed and the other never was. Nothing was wrong at either site on its own, and only a
reader holding both files could see it - the same shape as section 18's thirteen accent
derivations. `/profile` now stacks below `sm` like its sibling, and neither carries `truncate`.

`pageTitleNotClipped.test.ts` holds it, with **no allowlist**: an `<h1>` may not carry `truncate` or
`line-clamp`, anywhere under `src`. It reads the class attribute with whitespace collapsed, for the
reason `pageColumn.test.ts` does.

**WHY `<h2>` IS DELIBERATELY NOT ASSERTED.** All four remaining are a heading sharing one line with
controls: the conversation name in `ChatHeader`, the workspace name in the sidebar's sticky header,
the panel title in `ConversationSidePanel`, and a form's title in a card of the `/forms` grid. A
heading that wraps there pushes the controls down, so the bar changes height whenever the selection
changes - a worse behaviour than a clipped name, and one the reader meets on every conversation
switch rather than once. **None of the three bars exposes the full name on hover**, which was the
open half of this: a `title` is no answer on a touch screen, and the honest one is that the full
name is on the screen the header belongs to.

**THAT OPEN HALF IS CLOSED, BY MEASUREMENT RATHER THAN BY A FIX (2026-09-14).** `ChatHeader` was
opened on eight real conversations at 390px, and it is the only one of the three that clips in
practice - the sidebar's sticky header and `ConversationSidePanel`'s title did not, with real data
at phone width. The header's arithmetic is exact and leaves the name whatever the others do not
take:

| the bar's four children at 390px | width |
| --- | --- |
| back (phone only) | 32px |
| avatar | 40px |
| **the name, the only child that yields** | **118px** |
| the actions, `shrink-0` | 140px |

plus `px-3` either side and three `gap-3`s. So **a name is cut above about eleven characters, and
five of the eight clipped** - by 9 to 26px. The three actions are 44px each because that is the
touch-target floor, and the cluster can hold six once calls revive, at which point the name has
nothing left; the `md:hidden` back button is itself a 44px target inside a `w-8` box, so it already
overhangs its own gap by 12px.

**It stays as it is because the census's own rule is satisfied, and that was checked rather than
assumed**: the settings button sitting in that same bar opens a panel whose first line is the
conversation name, rendered at 248px against the 144px it wanted - **unclipped, one tap away**. A
name that has somewhere to be read in full is a list affordance, not a defect. What would make it
one is a fourth action or a name shown nowhere else, and both are now measurable.

**The bottom bar's clipped tab label is NOT in this census**, and has its own section: nothing there
was `truncate`d by choice - the label fit until the active state made it bold, so it is a width
defect rather than a clipping decision.

**The profile header's details are centred under the name below `sm` (left-aligned from `sm`), and the Minesweeper block is two rows (2026-12-22):** the medal strip on its own row, then the "Démineur #N" and "N succès" pills, each row `hidden` until it holds a link (`ProfileMinesweeperHighlights`).

## 21. The comment box cut the one sentence with nothing behind it

**A placeholder is the only text in the app with nothing to tap through to.** A list row that
clips is fine because the row opens; a heading that clips is fine when the same name is on the
screen the button beside it opens (section 20). A placeholder has neither: it is replaced by what
the reader types, so a clipped one is never read in full by anybody.

The comment composer's editor is the only flexible child of its row, and everything beside it is
fixed - a 24px avatar, a 10px gap, 14px of pill padding either side, the 44px send target with its
4px margin, and the card's own padding. Measured on the local estate at five widths, 2026-09-14,
the relation is exactly linear: **the editor gets `viewport - 184px`.**

| viewport | editor | `Soyez le premier a commenter...` (215px) | `Ajouter un commentaire...` (173.6px) |
| --- | --- | --- | --- |
| 430 | 246px | fits | fits |
| 390 | 206px | **cut by 9px** | fits |
| 375 (the reference) | **191px** | **cut by 24px** | fits, by 17px |
| 360 | 176px | **cut by 39px** | fits, by 2.4px |
| 320 | 136px | cut by 79px | cut by 37.6px |

**The layout could not pay for it.** Dropping the pill's `px-3.5` to `px-3` and the row's `gap-2.5`
to `gap-2` returns 6px of the 24 the reference is short, and 44px is the floor for the send button.
One string in one locale was roughly a quarter longer than both its English counterpart (169.9px)
and the French string beside it that fits (173.6px); it is now "Soyez le premier...", 122.7px, which fits **at every width
the app can meet, 320 included**.

**THE CHARACTER BUDGET, AND WHY SECTION 19's RULE DOES NOT TRANSFER.** happy-dom lays nothing out,
so `commentPlaceholders.test.ts` converts px to characters the way `bottomNavLabels.test.ts` did
(retired with the labels; see section 19's banner).
Section 19 takes the widest per-character rate of any sample; here that is `Add a comment...` at
8.44px each - fourteen characters in which one ellipsis and one capital dominate - and applying it
forbids `Ajouter un commentaire...`, which fits with 17px to spare. **Take the rate from the
strings long enough for the cap to bind.** Among samples of twenty characters or more the widest
is 7.55px each, and 191px over 7.55 is 25.3, so the cap is **25 characters**, in both locales,
leaving the longest string that passes 2px of room.

## 22. The post card - Facebook's chrome measured on the same phone, and the 162px it gave back

**THE REFERENCE, MEASURED 2026-09-14.** `com.facebook.katana` on A1 (Mi 9T, 1080 x 2340 real px,
436 x 945 CSS px, dpr 2.477), read with `uiautomator dump` on a GROUP page rather than the home
feed, because a group is the shape Canari's association feed actually is. Real px below; divide by
2.477 for CSS px.

| part | bounds (real px) | CSS px |
| --- | --- | --- |
| post header | y305-464 | **64 high** |
| avatar | x30-129 | 40 |
| name row | x149-956 | 326 wide |
| meta row ("2 j - Groupe prive") | y393-422 | 12 high |
| overflow `...` | x976-1080, y305-408 | **42 x 42**, flush to the screen edge |
| post text (one line) | y464-519 | 22 |
| photo | y519-1957 | 581 |
| **action bar** | x30-1050, y1958-2067 | **44 high**, 412 wide |
| like / comment / send | x30-140, x140-250, x250-360 | **44 each, grouped hard LEFT** |
| reaction faces, one kind | x1000-1050 | 20, **right-aligned on that same row** |
| reaction faces, three kinds | x920-1050 | 52, same row |
| gap to the next card | y2067-2072 | 2 |

**THREE FACTS THE DUMP SETTLES, none of them guessable from memory.**

1. **There is no reaction row.** The tally is not under the bar, it is AT THE RIGHT END OF IT. One
   44px line carries every control and every count a post has.
2. **Counts live inside the button they belong to.** The like button was 110px wide on a post with
   no count and 125px on one reading "12" - the digits sit at x95-125, inside the button's own box.
3. **There is no comment composer at rest.** Nothing is drawn for a post nobody has commented on;
   the comment icon opens it.

The header carries exactly TWO controls, each ~42 CSS px, and page names truncate there too - which
is the point already made in `PostActionsMenu`: truncation is not the defect, truncating to eight
characters is.

**CANARI, THE SAME PHONE, THE SAME MINUTE.** Measured over CDP on `/posts`, first card:

| part | before | after | Facebook |
| --- | --- | --- | --- |
| header | 68 | 68 | 64 |
| action bar | 65 | **45** | 44 |
| reaction tally | 49 (own bordered row) | **0** (on the bar) | 0 |
| comment composer at rest | 90 (every card) | **0** | 0 |
| **chrome per post** | **272** | **113** | **110** |
| card height, that post | 540 | 382 | - |

**WHAT PAID FOR IT.** The bar dropped the words "J'adore" and "Commenter" - Facebook labels
neither, and the emoji a reader chose names their own reaction better than its name did; both words
survive on `aria-label` and `title`. `ReactionsDisplay` lost its bordered band and became a
`flex-nowrap` strip rendered as a snippet inside the bar, so six kinds of reaction clip rather than
growing the bar to two lines. The resting composer's `{:else}` branch went, `showComments` being the
only thing that opens it now. Both controls grew from 36-40px to a full 44px target in the process,
which the row height was already paying for.

**WHAT IS DELIBERATELY NOT COPIED: the full-bleed card.** Facebook's cards run x0-1080 with a 2px
separator; Canari's sit at x16-420 of 436, rounded, bordered. Escaping that would mean negative
margins against `PageContainer` - **the one page column**, whose whole purpose (section 12) is to
end per-page widths and paddings. The gain is 32px of text width; the cost is reintroducing exactly
what that component exists to prevent. Not a close call, and not to be re-opened without a reason
better than "Facebook does it".

**MEDIA IN THE CARD IS FULL-BLEED, AND THE 2026-10-01 INSET IS REVISED (design audit S3, 2026-11-09).** Dev held no post with a photo or a video, so three fictional ones were posted from a test account (a 4:3 photo, a 3:4 photo, a 16:9 clip) and read on `dev.canari-emse.fr` at 390 x 844 (dark, headless Chrome, secondary to the app) against the Facebook feed read the same day on the Mi 9T (a photo edge to edge, the action bar directly under it). "Before" is the dev build; "after" is the same page with the change's geometry applied live to the DOM (the box's corner, the wrapper's padding and margin, the text's bottom padding), so the numbers are the arithmetic of the classes and the Mi 9T reading stays owed:

| part | before (dev) | after | Facebook |
| --- | --- | --- | --- |
| media box width (card is 358) | 332, inset 13 | **356, the card's padding box** | 390, no inset (the page has no gutter there) |
| media corners | 8 | **0** (the card's radius only if first or last block) | 0 |
| text to media | 16 (`pb-3` + `mt-1`) | **8** (`pb-2`, no `mt`) | about 0-8 |
| media to the action bar | 4 | **0** | 0 |
| 4:3 / 3:4 / 16:9 box | 332 x 249 / 332 x 443 / 332 x 187 | **356 x 267 / 356 x 475 / 356 x 200** | 390 x 292 / 390 x 520 / - |

**WHY THE DECISION OF 2026-10-01 IS REVISITED.** It inset and rounded the media because a full-bleed picture was cut across the card's 18 px corners. Two things changed: the owner chose Instagram and Facebook as the feed's references (media edge to edge, square corners), and the card's corner is now 12 px and the media is never the first or last block of a post card (a header above, the action bar below), so nothing is cut: the block clips to the card's radius (`first:rounded-t-2xl last:rounded-b-2xl`) only for a card that one day starts or ends with media. The inset was the cost of a corner the card no longer has. The `--media-max-height: 60svh` ceiling (506 at 844) is unchanged and still binds only a 9:16 clip, letterboxed not cropped; a multi-image grid and a document row keep their own shapes (the grid loses its rounding, a document row keeps the text's 16 px inset). `PostContent.mediaBleed.test.ts` pins the geometry.

**THE DARK POST CARD HAS NO HAIRLINE, AND IS A STEP LIGHTER THAN THE PAGE (design audit S4, 2026-11-09).** The owner asked on 2026-10-01 that the dark card stand off more on the Mi 9T (10 % hairline to 15 %); the audit finds an outline is noise where the reference separates by tone. Revisited: `dark:border-white/15` is now `dark:border-transparent` (the box keeps its size), and the card's fill is a NEW token, `--cn-surface-card` (`bg-cn-card`): `--cn-surface` in light (unchanged), `#1c1c1c` in dark instead of `#121212`, the Facebook dark step (page `#18191a`, card `#242526`) transposed onto true black. Only the post card (and its video letterbox) takes it; every other panel keeps `--cn-surface`. Measured on the dev feed, 390 x 844, dark, computed fill of the card against the page (`#000000`):

| | before | after |
| --- | --- | --- |
| card fill | `#121212` (18) | `#1c1c1c` (28) |
| step over the page | 18 / 255, WCAG contrast 1.12 | **28 / 255, contrast 1.23** |
| outline | 2 px white at 15 % (read 53 against 18 at the edge) | none |

The dev build predates the token, so "after" is the fill applied to the live card; the PIN overlay of the shared test session covered the viewport in later screenshots, so the step is read from computed colours and the edge column read of the first pass, not from a second pixel capture. Read it on the Mi 9T before the stable: if 28 is still faint on that panel the token is the one number to raise, the hairline does not come back. `postCardDarkEdge.test.ts` keeps both from changing unnoticed. The other bordered cards (association, calendar, settings lists) still carry `--cn-border`; they move with the sweep section 9 asks for.

**HOW THE FACEBOOK SIDE WAS TAKEN, for anyone repeating it.** `uiautomator` cannot dump a locked
screen. MSYS rewrites an absolute POSIX path handed to `adb shell` (`/sdcard/x` becomes
`C:/Program Files/Git/sdcard/x`), so the dump needs `MSYS_NO_PATHCONV=1`, and `adb pull` needs a
Windows-style destination. A first dump caught only the composer, the stories bar and one header -
the action bar was below the fold - so the feed has to be scrolled until a bar is fully on screen
before the dump is worth anything.

### The feed card brought to the reference (2026-11-09)

The owner's *"C'est beaucoup moins beau que Facebook"* sent an audit of the app on both bench phones (Mi 9T at `font_scale` 0.85, dp = CSS px). The post card's numbers, before and after this change (the "after" column is the class arithmetic, to be read on the phones):

| part | before | after | Facebook |
| --- | --- | --- | --- |
| post header | 68 | 60 (`py-2.5` + a 40 tile) | 64 |
| header avatar | 32 | **40** (`h-10 w-10`, `PostAuthorAvatar fill`) | 40 |
| text inset from the screen edge | 37 (16 + `px-5`) | **32** (16 + `px-4`, header, body, preview, action bar) | 12 (full-bleed, not copied) |
| body line pitch | 20.7 (`leading-relaxed`) | 17 (the token's 15/20 at 0.85) | 17.8 |
| body colour | `opacity-90` | full `--text-main` | full |
| card gap | 24 (`mb-6`) | **12** (`mb-3`) | 2-8 |
| card corner | 18 (`rounded-3xl`, the bubble tier) | **12** (`rounded-2xl`, the larger card) | 8 |
| pinned marker | amber-500 uppercase sticker over the edge | muted `Pin` + word on the time line | a muted word |
| time line | clock glyph + time | time only | time only |
| band between top bar and the feed tabs (phone) | 32 (`--page-column-top` 24 + `pt-2`) | 8 (`-mt-6` on the sticky wrapper, below `md`) | 0 |

`ui/Card` (also the calendar's panels) takes the 12 px corner with the post card. `PostCornerBadge` stays for the feed's "new" chip only.

## 23. The two bars - Instagram measured on the same phone, and the size that became the reference

From the user, 2026-09-14: *"Je viens de t'installer instagram pour que tu puisses observer les
elements et leurs tailles aussi. Notamment la barre de navigation en bas : pas de texte, des logos
reconnaissables, un petit point pour la notification"*, and then: *"Pour la barre du haut et celle
du bas, les tailles peuvent devenir des references (des boutons ni trop gros ni trop petits)"*.

So this section is not only a comparison. **It is where the app's chrome scale is written down.**

### The reference, in three numbers

| | value | why it is that number |
| --- | --- | --- |
| **Glyph** | **24px** | Instagram draws 59 real px in both bars on A1 (dpr 2.475) = 23.8 CSS. Canari already drew 24 in the bottom bar and 18-20 in the top one; 24 is now both. |
| **Touch target** | **44px minimum** | The smallest dimension of any Instagram control: its bottom tab is 87 x 48, its top-bar controls are 36-48 wide but the full 56 tall. 44 is the floor a control may not go under. |
| **Bar height** | **56 top, 48 bottom** (+ the safe-area inset) | Measured below. Both are Instagram's to within half a pixel. |

A control smaller than 44 is not "compact", it is a control the thumb misses; a glyph larger than 24
in a 56px bar is a bar that shouts. Neither number is a preference, and neither may move without a
new dump beside it.

### What was read, and how

A1 (Mi 9T), 436 x 945 CSS px, dpr 2.475, screen 1080 x 2340 real px - so **real px / 2.475 = CSS
px**. Instagram via `uiautomator`, Canari via CDP on port 9333, on 2026-09-14, in the same minute.

**The top bar.**

| | Instagram | Canari, before | Canari, now |
| --- | --- | --- | --- |
| status inset above it | 84 real = 33.9 | 34 | 34 |
| bar | 138 real = **55.8** | **56** | 56 |
| control box | 89 x 138 / 119 x 138 = 36 x 56, 48 x 56 | **36 x 36** | **44 x 44** |
| glyph | 59 real = **23.8** | **20**, and the bell **18** | **24** |
| avatar | - (Instagram keeps none here) | **24 x 24**, the whole button | **32**, centred in a 44 box |
| unread mark | 23 x 27 real = 9 x 11, at the glyph's top-right | a 17.6px counter, same corner | unchanged |

The height was already right and every control inside it was small: four tap targets at 36, one of
them a bare 24px avatar that WAS its own button, and a bell glyph at 18 next to two at 20. Three
sizes for one row of peers.

**The bottom bar.** Instagram's five tabs carry a `content-desc` and **not one `TextView`**.

| | Instagram | Canari, before | Canari, now |
| --- | --- | --- | --- |
| bar's own box | 118 real = **47.7** | **64** | **48** |
| + safe-area inset | 59 real = 23.8 | 25 | 25 |
| tab | 216 x 118 real = 87 x 48 | 109 x 64 | 109 x 48 |
| glyph | 59 real = **23.8** | **24** | 24 |
| text under the glyph | **none** | 10px at the `text-2xs` floor | **none** |
| unread mark | **10 real = 4 CSS**, a bare dot centred under the glyph | 10px + a 2px white ring = 14 | **6px**, no ring, under the glyph |
| profile tab image | 74 real = 29.9 | n/a (Canari draws four places, not five) | n/a |

**The glyph was already right, so the 16px is the label row and nothing else** - a third of the bar,
on every screen of the app, spent on four words.

### The three things the dump settles

**A name that is not drawn is still owed.** `sr-only` keeps each tab's accessible name, so a screen
reader loses nothing; and because no 90px cell has to hold it any more, the name is the FULL one.
"Tableau de bord", not "Tableau" - which is `shortLabel`, added hours earlier for exactly that cell
(section 19) and now deleted from `AppPlace`, from all eight places and from `messages/*.json`.
`bottomNavLabels.test.ts` became `bottomNavNames.test.ts`: the old budget constrained a width
nothing occupies, the new test asserts the thing that IS now invisible - a name, non-empty, in every
locale.

**The dot's ring was load-bearing only where the dot was.** A red disc at a glyph's top-right
overlaps the glyph, so it needed a 2px white ring to stay legible - 14px of decoration for a
one-bit fact. The label row vacated the space under the glyph, which is where Instagram puts its
own, and in clear air the dot separates itself. 6px, no ring.

**The active underline had nothing left to say.** `h-1 w-8` of amber with an 8px glow, pinned to a
bottom edge now 16px closer to the glyph, repeating what the amber tint and the 2.5 stroke on the
glyph already carry. Instagram marks its active tab with the glyph alone.

### Deliberately NOT copied

**The glyphs themselves.** Instagram's bar is home / reels / messages / search / avatar; Canari's is
feed / communities / chat / dashboard, drawn with Lucide's `Newspaper`, `Users`, `MessageCircle`,
`LayoutDashboard`. Whether `Newspaper` reads as "the page you land on" the way a house glyph would
is a product question about what the app's home IS, not a sizing one, and it is not settled by a
dump. **Left open for the user.**

**The fifth tab.** Instagram's avatar tab is its profile; Canari's profile is in the top bar, where
Instagram has a create button instead. Two different places to put the same two controls, and the
measurement says nothing about which is right.

**HOW THE INSTAGRAM SIDE WAS TAKEN.** As section 22's Facebook dump - `MSYS_NO_PATHCONV=1` for both
`adb shell uiautomator dump` and the `adb pull`, a Windows-style destination. One trap beyond it:
**launching another app steals the foreground and drops the Canari webview's CDP bridge**, so the
Canari half has to be re-armed (`bun pin.mjs --device A1`) after the Instagram half is taken, never
before.

## 24. The long-press sheet covered the message it acts on, and the thread moved instead

**Measured on A1 on 2026-09-14**, in the same guided session as sections 22 and 23. Long-press a
message near the bottom of the thread and the action sheet opens over it: the bubble at `731-767`,
the sheet's reaction strip starting at `749` - **18 of the bubble's 37 px covered, its lower half,
straight through the middle of its single line of text**. The user presses a message and can no
longer read the message they pressed.

### Why the sheet is not what moves

`[data-keyboard-aware-actions]` in `app.css` anchors it to the bottom of the screen,
`bottom: max(1rem, safe-area + 1rem)` under `.mobile-convo-open`. That is right and it stays:
**the sheet's position is a claim about where a thumb is, and the thread's is a claim about
nothing.** WhatsApp and Messenger both raise the message above the sheet and dim the rest; the half
that moves is the thread.

### The three numbers, and the one that is not obvious

`sheetClearance` in `frontend/src/lib/utils/chat/sheetClearance.ts` is the whole decision, and it is
arithmetic on measurements a caller takes once at open - no clock, no animation frame, no retry.

1. **The overlap.** `bubbleBottom + 8 - sheetTop`, the 8 being the gap that keeps the bubble off the
   sheet's edge rather than flush against it. On A1: `767 + 8 - 749 = 26`.
2. **The cap.** The lift stops when the bubble's TOP reaches the scroller's. A message taller than
   the room above the sheet cannot be shown whole whatever anyone scrolls, and lifting it until its
   bottom clears pushes its FIRST line off the top - trading the half a reader can do without for
   the half they are reading.
3. **The room, which has to exist first.** The message someone long-presses at the bottom of the
   screen is usually the LAST one, so `.chat-messages-scroll` is already at its maximum and
   `scrollTop += 26` does **nothing at all** - the obvious fix is a no-op in exactly the case that
   motivates it. The deficit is borrowed as bottom padding on the scroller while the sheet is open
   and returned when it closes, which is also what puts the thread back: nothing has to remember a
   scroll position.

### Reading the sheet's top without waiting for its transition

The sheet flies in over 220 ms, so `getBoundingClientRect().top` on the frame it opens is wherever
the transform has it, not where it comes to rest - a lift measured from that is short by whatever
the transform has left to travel. Waiting for `transitionend` would put a clock back in.

`sheetRestingTop(overlayBottom, bottomInset, sheetHeight)` takes three numbers a transform cannot
touch: the portalled `inset-0` overlay's bottom edge, the sheet's computed `bottom` (an absolute
length once resolved), and its `offsetHeight` (layout). On A1: `945 - 16 - 180 = 749`, the number
the phone reported.

### Measured on a real engine, W1 at 393x945, 2026-09-15

The arithmetic is unit-tested; this is the engine agreeing with it. One sample per animation frame,
recorded from inside the page (a CDP sample always arrived after the sheet had started closing - see
the instrument note below). The thread was at its maximum, `scrollHeight - scrollTop - clientHeight`
= **0**, which is the case the borrowed room exists for.

| frame | sheet | bubble bottom | sheet top | gap | `scrollTop` | scroller `padding-bottom` |
| --- | --- | --- | --- | --- | --- | --- |
| before | closed | 865 | - | - | 3022 | (none inline) |
| open +0 | flying in | **693** | 725 | **+33** | **3194** | **236px** |
| open +157 | at rest | 693 | 702 | **+9** | 3194 | 236px |
| closing | outro | 865 | 701 -> 724 | -163 | 3022 | (none inline) |

Three things are settled by that table.

**The computed `bottom` really is a length.** `getComputedStyle(sheet).bottom` read `16px` against a
source value of `calc(max(1rem, var(--safe-area-inset-bottom, 0px) + 1rem) + var(--keyboard-layout-inset-bottom, 0px))`.
`945 - 16 - 228 = 701`, and the sheet's own rect settled at 701. The layout computation and the
engine agree to the pixel.

**And reading the rect instead would have been wrong by exactly the fly distance.** On the first
frame the sheet is open, its `getBoundingClientRect().top` is **725**; at rest it is **701**. A lift
measured from 725 would have been 24 px short - the bubble still covered, by less, which is the
worst kind of wrong because it looks like a rounding error rather than a design fault.

**The lift is entirely borrowed.** `865 + 8 - 701 = 172`, the scroller had 0 px of room, so all 172
went into the padding: 64 px of its own becomes 236. `scrollTop` 3022 -> 3194 is the same 172, and
the bubble's bottom moves 865 -> 693 - clear of a sheet whose top is 702, by 9 px. Closing returns
every one of those numbers.

**An instrument fact this cost two runs.** Emulated touch on a DESKTOP Chrome synthesises a click
after the long press, and the portalled scrim takes it, so W1 dismisses the sheet ~200 ms after
opening it. Nothing is wrong with the app - A1 holds it open, which is how it was measured there in
the first place - but a CDP sample taken after `longPressBubble` returns always lands in the outro
and reads as "the lift never happened". **Arm a recorder before the gesture when the window you are
measuring is shorter than a round trip.**

### What the tests pin

`sheetClearance.test.ts` holds the arithmetic on A1's own numbers, and
`MessageMobileActions.clearance.svelte.test.ts` holds the wiring - that the sheet finds the scroller
from the bubble it was handed, measures from layout, borrows before it scrolls, and gives the room
back. Geometry in happy-dom is all zeroes, so every box is stubbed; that is the point, since the
rule compares numbers no engine there can produce.

**One environment fact the second file cost.** Closing the sheet plays an outro on two elements, and
tearing the test down cancels whatever is still in flight. happy-dom creates `Animation.finished`
EAGERLY and rejects it on `cancel()`; Svelte's `transitions.js` cancels the animation and never
touches that promise, so in a browser nothing is ever unhandled. The rejection is the environment's,
not the app's, and `src/test/adoptTransitionAnimations.ts` adopts it rather than changing anything
the product does. A component test that plays an outro needs it; one that only plays intros does not.

## 25. Whose is that reaction? The chip was measured, and the tie is there

Filed during the 2026-09-14 guided session on A1, alongside the three findings of section 24, with
its own verdict deliberately withheld: *"a heart sits alone, left-aligned, between the message it
decorates and the next one, and a reader cannot tell which of the two it belongs to. NOT YET
MEASURED - what would settle it is the chip's box against both neighbours' boxes, and whether any
border, offset or overlap ties it to one."*

It was measured on 2026-09-15, W1 at 393x945, on a 52-row thread carrying one reaction.
**The tie exists, it is authored rather than accidental, and the finding does not survive as filed** -
but the margin is thin enough to be worth writing down rather than simply deleting.

### The three ties, and the number behind each

| Tie | Measured | Where it comes from |
| --- | --- | --- |
| Vertical proximity, 2:1 | 6 px to its own bubble, 12 px to the next row | `mt-1` + `pt-0.5` above, `pb-2` below, on the row in `MessageReactions.svelte` |
| Side alignment | chip left 58, own bubble left 54 | `justify-{start,end}` driven by `isOwn`, `px-1` inset |
| Fill against the bubble | chip `rgb(255,255,255)`, peer bubble `rgb(228,230,235)` | `bg-cn-surface` + `shadow-sm` |

The proximity is the load-bearing one, and it is exact rather than approximate: `mt-1` is 4 px and
`pt-0.5` is 2 px, which is the 6 above; `pb-2` is 8 px and two consecutive bubbles in a grouped run
sit 4 px apart, which is the 12 below. **A reader is not asked to judge a ratio, they are asked to
judge 6 against 12**, and the closer of the two is always the message the chip decorates.

### Why the margin is still thin

**Four pixels is all the contrast the proximity has to work against.** Consecutive bubbles in a
grouped run are 4 px apart, so the 12 px below the chip is 8 px of padding plus that gap. Break the
run - a timestamp, a day separator, a sender change - and the number below grows; keep it, and 6
against 12 is the whole of it.

**The border carries none of the load, and the visible one is the wrong variant.** The chip the
report was looking at is the one the CURRENT USER cast, which is amber
(`oklab(0.769 0.0640531 0.176752 / 0.3)` at 1 px) - the most visible variant there is, and the one
least likely to be mistaken. A reaction cast by SOMEONE ELSE draws `border-black/5`, which resolves
to `oklab(0 0 0 / 0.05)`: present in the computed style, invisible on screen. So on the common case
the separation is fill and shadow only, measured by cloning the live chip and swapping its classes -
the technique the component's own comment records.

**What is NOT there is any overlap.** Messenger and WhatsApp both tuck the chip INTO the bubble's
bottom edge, which makes the ownership structural rather than metric. This app sets `marginTop: 0px`
and stacks the chip below, so the only ownership signal is distance. Adopting the overlap idiom is a
product decision with a measured margin of 6 px against 12, and it belongs to the user rather than
to a sweep.

### The row got smaller, and folds (2026-09-28)

Asked by the user with a Messenger capture: *"on pourrait mettre les reactions en plus petit, ca
prend beaucoup de place"*. The chip went from `rounded-xl px-2.5 py-1`, emoji at `--text-base`, to a
`rounded-full px-1.5 py-0.5` pill at `--text-2xs` with the emoji at `--text-sm`. The ties measured
above are untouched: the row keeps `mt-1 pt-0.5 pb-2` and its `isOwn` alignment. Past
`VISIBLE_KINDS + 1` (5) distinct kinds the row draws the four most chosen (ties in arrival order)
and a `+N` chip whose tap unfolds every one - a DECLARED fold, which is what separates it from the
silent `max-h` clip removed on 2026-09-14. A `+1` is never drawn: it would cost the width it hides.
**Not yet measured on a device.**

## 26. The only way past the PIN gate could be off screen, and no overflow check could see it

Reported by the user on 2026-09-14, in the words that name the whole finding: *"l'ecran du pin de
chiffrement est tres grand et charge, il ne s'affichera pas bien sur beaucoup d'ecrans"*. The backlog
recorded 901 px of content against A1's 945 and read it as a near-miss - fits here with 44 px to
spare, a tablet in landscape at 800 px is 101 px short. That reading was about the wrong quantity.

### Why 52 routes of sweeping could not find this

`Modal` gives its body `overflow-y-auto` inside a panel capped at `max-h-[92dvh]`. **A scrollport
never clips.** Content taller than it scrolls, so `scrollWidth - clientWidth`, "does anything exceed
its container", and "does the document scroll sideways" - the three questions section 17's sweep
asked of every route in the app - all answer correctly and all answer no. The quantity that decides
whether a screen works is not whether content is CUT, it is **what is below the fold at scroll 0**,
and nothing was asking.

### Measured on W3, 2026-09-15, numeric keypad, before the fix

`useNumpad = isCoarsePointerDevice()`, so a desktop Chrome under a device-metrics override renders
the TEXT-INPUT variant and measures 628 px with no problem at any size. The keypad variant is the one
a phone gets, and the modal offers the switch itself, so it is reached by clicking "Clavier
numerique" rather than by faking a media feature.

| Viewport | Form | Scrollport | Unlock button |
| --- | --- | --- | --- |
| 393 x 945 (A1) | 907 px | 810 px | ends 821, visible |
| **360 x 640** | **928 px** | **530 px** | **195 px BELOW THE FOLD** |
| 1280 x 800 | 841 px | 677 px | ends 748, visible |

At 360 x 640 the sign-out button - the gate's only exit, whose own comment claimed it was *"ALWAYS ON
SCREEN"* - sat some 398 px below the fold. **A person could see the keypad, type their PIN, and not
see the button that submits it**, on the one screen in the app they cannot navigate away from.

### What the 907 px is made of, and what is actually the task

At 393 px wide, in order: 73 px of description, 30 px of PIN dots, **254 px of keypad**, 32 px of
hint, 127 px of stay-signed-in, 48 px of submit, 41 px of forgot-PIN, 126 px of sign-out - plus six
`space-y-6` gaps, which is **144 px of rhythm on their own**. The task is the dots and the keypad:
284 px. Everything else is explanation, and it outweighs the task two to one. That is the "charge"
half of the report, and it is a number rather than an impression.

### The fix, and why the footer rather than a trim

`Modal` already had a `footer` snippet rendered `shrink-0` OUTSIDE the scrollport. Both exits moved
into it, so **no content height can push either anywhere**, at any viewport, in either variant, with
or without the biometric row. A trim would have bought margin; the footer buys a guarantee.

The submit reaches its form by `form="encryption-pin-form"` rather than by nesting. That association
is the engine's to make, so it is verified as such - `submit.form === form` read on a real Chrome,
and the end-to-end proof is an actual unlock (`bun pin.mjs --device W3`, 302 ms), because a submit
button whose `form=` names nothing renders correctly and does nothing.

The rhythm went to `space-y-4` in the same change, which is the one place a trim was worth taking:
48 px, free, and the footer's own 110 px had made the keypad's last row clip by 5 px at 360 x 640
without it.

| Viewport | Form, before -> after | Keypad at scroll 0 | Unlock |
| --- | --- | --- | --- |
| 393 x 945 | 907 -> 741 px | visible | pinned, ends 866 of 945 |
| 360 x 640 | 928 -> 762 px | visible | pinned, ends 561 of 640 |
| 1280 x 800 | 841 -> 675 px | visible | pinned, ends 705 of 800 |

### What the tests pin, and what they cannot

`PinModal.exits.svelte.test.ts` asserts STRUCTURE, not pixels: both controls are outside the
scrollport, the submit names the form it no longer nests in, and both hold in the first-setup shape
and with the biometric row and stay-signed-in box up. happy-dom has no layout, so a geometry
assertion there would be a stub asserting itself. Falsified against the unfixed component: five of
six go red, and the one that stays green is the counterpart - the destructive reset stays inside its
disclosure, where it scrolls.

**One rig fact this cost.** `pin.mjs` activated `form button[type=submit]`, which matched nothing
once the button left the form, and threw on a modal plainly on screen. It is now scoped to
`[role="dialog"]` - the thing that OWNS the button rather than a nesting the layout may change - and
`atoms.mjs` records the widened rule.

### The sibling, measured rather than assumed

`ChangePinModal` had the same shape, so it was measured rather than waved through: at 360 x 640 its
form stood 567 px in a 510 px scrollport and the submit ended **69 px below the fold**. Milder, and
NOT a softlock - this modal is dismissible and its close button is in the header, which never
scrolls. **What made it worth the same treatment is the keyboard.** Every field here is a text input,
so the on-screen keyboard is up whenever anyone uses this screen, and it takes far more than the
69 px that were already missing. Same fix; the body falls to 499 px at 360 x 640 and the submit sits
in the footer at all three sizes.

**The two form ids are deliberately different** (`encryption-pin-form`, `change-pin-form`) and a test
says so. The gate raises the change modal on the recover path, so both can be mounted at once, and
two forms sharing an id would make every `form=` resolve to whichever the parser saw first - while
still looking perfectly correct.

## 27. The side panel is a box, and the wider the window the narrower it gets

Reported by the user on 2026-09-16 from a screenshot of "Gestion du groupe", with no diagnosis
attached: *"Le panneau de gestion de groupe a l'air d'avoir des problemes d'interfaces."* The
screenshot showed the amber check button of the rename row cut off at the panel's right edge.

### The quantity nothing was measuring

`.side-panel` ([app.css](../../../frontend/src/app.css)) has two shapes and neither is
proportional to the window:

| Window | Panel | Why |
| --- | --- | --- |
| < 1280 px | `width: 100%`, `max-width: 28rem` | drawer, capped at 448 px |
| >= 1280 px | `width: 20rem` | column beside the thread, 320 px - `.side-panel-column` only |

So **the panel is at its NARROWEST on the widest screens**, and any `sm:`/`md:` variant written
inside it reads a box it is not in, in the wrong direction. `ChatGroupPanel` had four: `sm:flex-row`
on the rename row, and `md:p-6` / `md:p-5` on the two boxes around it - which together take 88 px of
the 320 from 768 px of window up, so the panel's contents are squeezed twice by the same mistake.

### Measured against the app's own compiled CSS, 2026-09-16

The rename row is `input` (`flex-1`, no `min-w-0`, so it will not shrink past its intrinsic width)
plus a `px-5` button reading `Valider`, with a 12 px gap.

| Window | Panel | `sm:flex-row` | Row needs | Card gives | `Valider` |
| --- | --- | --- | --- | --- | --- |
| 1400 px | 320 px | ON | 341 px | 230 px | right edge 66 px **outside** the panel |
| 1000 px | 448 px | ON | 358 px | 358 px | fits, 45 px inside |
| 400 px | 400 px | off | - | 374 px | fits, stacked |

The column carries `overflow: hidden`, so on a desktop the button was neither visible nor
clickable: **renaming a group was impossible exactly where there is the most room on screen**, and
only there. A user on a laptop meets it every time; the drawer forms are all correct, which is why
it survived.

### The fix is one arming point, and a container question

The panel body declares `@container` once, in `SidePanel`; its children spell widths
`@md:` (28 rem - exactly the drawer's `max-width`, so a side-by-side form exists in the full drawer
and nowhere narrower). The input takes `min-w-0`, which makes the overflow unrepresentable rather
than merely unlikely - a translation that lengthens the button cannot bring it back.

After, same three widths: 246/246, 358/358, 326/326 px of row against card, button 37 / 45 / 37 px
inside the panel, and the panel's padding follows the panel (20 px at 320, 24 px only at 448).

`container-type: inline-size` makes that div the containing block for `position: fixed` descendants.
It is safe here because everything full-screen inside the panel portals out to `body` - the invite
`Modal` and the media `FullScreenViewer` both `{@attach fromAction(portal)}` - and a future child drawing a fixed
overlay IN PLACE would be positioned against the panel instead of the window.

### What the same reading found next door

`ChannelSettingsPanel` kept TWO copies of its danger zone: one in the content behind `md:hidden`,
one in the tab strip behind `md:flex`. The second is left over from the two-column rail this panel
had as a modal - the rail was deleted when it moved into the side panel, the copy inside it was not.
From 768 px of window up, "leave channel" and "delete channel" were therefore rendered as two more
items of a `flex-row overflow-x-auto` tab bar, off its right end, while the content copy was hidden.
One copy now, unconditional.

**The guard is [sidePanelWidth.test.ts](../../../frontend/src/lib/components/chat/sidePanelWidth.test.ts)**,
and it derives the panel family from what `MainChatPage` renders between the shell's tags rather
than listing four files. It asserts padding and flex-direction only: `md:hidden` decides WHICH
CONTROLS EXIST, which is a question about the device, not about how much room there is.

## 28. Every scroll in the app ran on the main thread, for a gesture ten prefixes cannot perform

**Reported from an iPhone on 2026-09-20** - the first iOS feedback this project has ever had -
as *"ca lag assez fort quand je scrolle"*, *"Canari se bave un peu dessus"* and *"le tactile bug un
peu aussi ... dans associations"*. An 18.5 s screen recording of `/posts` settles what "se bave"
means, and it is not a slow render:

| t | what the frame shows |
| --- | --- |
| 9.2 s | the whole content area **black**; the header and the bottom bar are intact |
| 13.2 s | the lower 60% empty under the last drawn card |
| 16.4 s | the upper 65% empty, the next card rising from the bottom edge |

The header and the tab bar never blink, and they are the two things OUTSIDE the scroller. So the
compositor is scrolling the layer and **the layer has not been rasterised** - unpainted tiles, which
is what WebKit shows when rasterisation is waiting behind a blocked main thread.

### What blocked it

**A non-passive `touchmove` listener takes its scroller off the compositor for as long as it is
bound.** The engine cannot know in advance that the handler will return without calling
`preventDefault`, so it marks the region non-fast-scrollable and routes every move through the main
thread BEFORE it is allowed to scroll. The same is true of `touchstart`, which decides whether a
scroll may start at all. Safari makes those two passive by default on `window`, `document` and
`document.body` - and on nothing else, so a listener on a `<div>` is non-passive unless it says
otherwise.

`routes/+layout.svelte` bound FOUR of them on the app shell, the parent of `.page-scroll-wrap`:
`touchmove` explicitly non-passive, and `ontouchstart` / `ontouchend` / `ontouchcancel` as element
handlers, which are non-passive like any other. All four were bound **unconditionally** - every
route, every platform, every viewport - for the swipe-between-tabs gesture, which
`SWIPE_NAV_EXCLUDED_PREFIXES` already refuses on `/associations`, `/profile`, `/forms`, `/events`,
`/admin` and five more - ten in all. On those screens the handler returned immediately and the scroller paid for
it anyway.

**And `/posts`, the page that was filmed, had a second one.** `pullToRefresh` binds its own
non-passive `touchmove`, and the feed binds that action to `.page-scroll-wrap` **itself** - the
app's main scroller. Its `onTouchStart` refuses anywhere but `scrollTop === 0`, correctly, and the
listener stayed bound for the whole of a long feed regardless. Two non-passive `touchmove`
listeners in one ancestor chain is the worst case in the app, and it is the one that was reported.

### The shape of the repair - arming is a different question from activating

`isSwipeNavActive` answers *may THIS gesture navigate*, and it depends on things that move under the
finger: a keyboard, an open conversation, an overlay on the history stack. It is read inside the
handlers, late, and that is right.

Whether a LISTENER EXISTS is a different question, and only a coarse one may answer it - what the
screen IS, not what the moment is. `isSwipeNavArmed(pathname, swipeViewport)` is that half: route
and viewport, both things a render can follow. The layout holds the viewport answer as state fed by
`onViewportChange(SWIPE_NAV_QUERY, ...)` - the shape `ChatArea` and `ChatComposer` already use -
and one `$effect` binds and unbinds all four listeners with it. `touchstart`, `touchend` and
`touchcancel` are now passive; only `touchmove` is not.

**Disarming mid-gesture never sees its `touchend`**, so the effect's teardown clears `swipeGesture`
and the wrapper's transform itself. Without that, a rotation - or a keyboard opening under the
finger - leaves the page parked at whatever `translate3d` the last move wrote, with no gesture left
to snap it back.

`pullToRefresh` takes the same treatment against its own question: the non-passive `touchmove` is
bound only where the gesture can BEGIN, and a passive `scroll` listener re-asks after every scroll.
`active` and `refreshing` hold the binding through a pull already under way - a claimed pull is
`preventDefault`ed, so no scroll event arrives to re-arm it.

**It claims only a DOWNWARD pull (2026-10-02).** A sideways drag that drifts a few px down belongs
to the tab swipe, and a move the engine has already given to a scroll (`cancelable` false) cannot be
cancelled. Both were being claimed, and the second logged "Ignored attempt to cancel a touchmove
event" on every swipe from the feed to the camera tab (REEL-1 on the Mi 9T). The pull now releases
when `dx > dy` or when the event is not cancelable (`pullToRefresh.test.ts`).

### REFUTED, ON HARDWARE: `touch-action: pan-y` was NOT what stopped the tab strips panning

The second half of the report - *"le tactile bug un peu aussi ... dans associations"* - had an
obvious-looking cause. `.page-scroll-wrap` carries `touch-action: pan-y pinch-zoom` unconditionally
for the gesture, the allowed pan directions are the INTERSECTION over the hit element and its
ancestors, and there are nineteen `overflow-x-auto` panes inside that wrapper: the association
page's own section tabs (`AssociationDetailView.svelte`), the admin nav, `PermissionGrid`,
`PriceGridEditor`, `FormSubmissionsTable`, a post's code block. The reading was that none of them
could be panned by finger, and that `shouldIgnoreSwipeTarget` - which already walks out of exactly
those regions and declines the gesture - proved the CSS half was a second, blunter copy of a
decision the JS had already taken.

**Measured on the Mi 9T, Chrome, real finger through `adb input swipe`, 2026-09-20 - and it is
wrong.** Two identical strips, one under an ancestor at `touch-action: pan-y pinch-zoom`, one under
an ancestor at `auto`, 410px of overflow each, the same 702px swipe:

| | `scrollLeft` after the swipe |
| --- | --- |
| under `pan-y pinch-zoom` (today) | **346** |
| under `auto` (the proposed change) | **348** |

**And the property IS being applied**, which is the control that makes the result mean something: a
third scroller carrying `touch-action: pan-x` ON ITSELF held `scrollTop` at **0** through a vertical
swipe wholly inside it. So `touch-action` works, and the restriction simply **does not reach a
descendant that is itself the scroll container** for the direction being asked for.

The gating was written, measured, and reverted in the same session. It bought nothing, and it had a
cost that only showed up once the benefit was gone: `pan-y pinch-zoom` excludes double-tap zoom, so
making it conditional hands double-tap zoom - and the tap delay behind it - back to the ten
swipe-excluded prefixes. **Do not re-open this without a WebKit measurement**: Chromium is what the
Mi 9T and the Android WebView run, and the report came from an iPhone. Nothing here says what
WebKit does, and nothing here may be quoted as if it did.

What remains as the explanation for the touch half of the report is the same blocked main thread as
the scroll half: a non-passive `touchstart` on the shell delays the engine's decision about every
tap and pan, which is felt as dropped and late touches. That is what the arming above removes.

### What was NOT changed, and why

**`will-change: transform` stays unconditional.** It is not a performance hint here: it makes
`.page-scroll-wrap` the containing block for every `position: fixed` inside a page, which section 15
measured at **210 px of window unreachable** without it. Gating it on the armed class would change
the layout of every non-armed page. It was also not the cause: a permanently composited layer is
only a problem when rasterisation cannot keep up, which is what the blocked main thread above was
doing.

`decoding="async"` was added to the three avatar components and to a post's image, which moves their
decode off the main thread during the same scroll. `loading="lazy"` was NOT added to the avatars:
they render behind an `imageLoaded` flag that a cached blob sets eagerly, so a lazy avatar entering
the viewport mid-fling would show an empty disc where the initials placeholder is today. That is a
memory question, not this one, and it is owed a measurement rather than a guess.

### What this does not prove

Everything above is read from the code and from the recording. **No before/after measurement exists
on the iPhone that reported it**, and nobody here has one - the standing hazard this project records
for iOS. The Android side of the same defect is measurable on the Mi 9T, and the `touch-action`
intersection rule is engine-independent.

## 29. The letterbox exists once, and three surfaces use it

**The mechanism is section 19's**, invented on 2026-09-10 for the feed: an image whose box is shaped
by something other than itself is drawn CONTAINED, and the remainder is painted with the same image
again, scaled past the edges, blurred hard and veiled with `--cn-surface`. It is deliberately not a
dominant-colour extraction - no canvas, no pixel read, no second fetch - and the bands still come
from the picture's own colours by construction.

**It lived inside `PostMedia` and nowhere else, so the two surfaces a poster is most often MET on
still cropped it.** An association posts an A4 poster (ratio 0.707); the event modal gave it a 13rem
box and the shared-link card a 10rem band, and `object-cover` absorbed the difference by cutting
from the bottom up - which is the band carrying the date, the place and the price. The same
complaint, twice, a fortnight apart: *"on manque de l'information"* (2026-09-10), then *"ce serait
bien de pouvoir voir l'affiche en entier (quitte a mettre des marges comme dans les posts) dans
l'agenda, ou dans un partage de publication"* (2026-09-20).

`LetterboxedImage.svelte` is that treatment as a component, and `PostMedia` now calls it rather than
holding it. **THE CALLER STILL OWNS THE BOX, AND THERE ARE EXACTLY TWO WAYS TO SIZE ONE**, which is
why the component takes classes rather than dimensions:

| the caller | what it knows | what it passes |
| --- | --- | --- |
| a feed post | the aspect it reserved before the bytes arrive | `imgClass="h-full"` - the picture fills the reserved shape |
| the event modal | nothing; it is a modal | `imgClass="max-h-(--media-max-height)"` - a CEILING (the same 60svh, held while a keyboard is up), and the contained picture sets its own height |
| the shared-link card | a band, chosen by the card | `imgClass="h-full"` inside `h-56 sm:h-64` |

The `<img>` stays in flow for the middle row alone: an absolutely positioned one collapses a box
that has no height of its own to nothing.

**The card's band went from 10rem to 14rem in the same change.** A contained portrait picture is
only as wide as its band is high, so the old height did show the whole poster - at a size nothing on
it could be read at, which answers the letter of the request and not the request.

## 30. The black line around a logo was the tile's own backdrop, one pixel of it

*"pourquoi il y a un trait noir autour du logo ?"* (user, 2026-09-20). The thumbnail of a link to
Canari (`CanariLinkPreviewMedia`) carried `bg-gradient-to-br from-cn-ink via-[#1e2848]
to-amber-700/70` on the box unconditionally, with the image `absolute inset-0` over it.

**`inset-0` resolves against the PADDING box, and the border is outside it.** A 1px border therefore
leaves exactly one pixel of the element's own background visible all the way round, under a border
drawn at 5% (light) or 10% (dark) opacity - so whatever the box's background is, that is the ring you
see. Here it is navy at one corner and burnt amber at the other, and an association logo on a white
ground turns it into a drawn frame.

**Measured before it was changed**, on the tile in isolation with the real logo file, five variants
in both themes: with the gradient, with only the border, with only the scrim, with neither. The
frame survives every variant that keeps the gradient and appears in none that drops it. Two earlier
hypotheses died the same way and are not to be reopened: the logo's own file (512x512, RGB, white to
the edge - it has no dark border and no alpha), and `object-cover` cropping a non-square image (it
is square).

The gradient is the FALLBACK's backdrop - it exists so the centred site favicon has something to sit
on - so it moved onto that branch. **The bottom scrim (`from-black/35`) went with it**: a scrim is
what makes white text legible over a photo, nothing is ever drawn over this tile, and all it did was
grey the lower third of whatever logo it was given.

**The rule, and it is general:** a decoration on a box that a child covers is invisible except where
the child does NOT reach - the border, the corner radius, the moment before the bytes arrive. Put it
on the branch that needs it, not on the box.

## 31. A hashtag named a colour, on a surface whose colour it could not know

*"Les # ne sont pas forcement visibles (jaune sur jaune)"* (user, 2026-09-20). Both places that
render a hashtag carried the same literal - `font-semibold text-amber-600/80 dark:text-amber-400/70` -
and the measurement says it was wrong on five surfaces out of six, not just the one that was
reported:

| surface | fill | hashtag as drawn | contrast |
| --- | --- | --- | --- |
| **outgoing bubble, light** | `#f6c232` | `#df860f` | **1.68** |
| **outgoing bubble, dark** | `#ffd45d` | `#fcc535` | **1.13** |
| incoming bubble, light | `#e4e6eb` | | **2.14** |
| incoming bubble, dark | `#2a2a2a` | | 4.97 |
| post body, light | `#ffffff` | | **2.51** |
| post body, dark | `#121212` | | 5.96 |

The floor for body text is 4.5:1. Only the two dark non-yellow surfaces cleared it, and the yellow
bubble - the most identity-carrying surface in the product, and the one whose fill was CHOSEN on
2026-09-08 - was at 1.13:1, which is a word you cannot see.

**THE RULE IS THE ONE `app.css` ALREADY STATES ABOUT `--color-bubble-out-text`**: what goes on a
filled surface is a property OF that surface, so it lives with it rather than being remembered at
each call site. A hashtag inside a bubble cannot know what the bubble is filled with, so it must
not name a colour - it takes `currentColor`, which is 10.35:1 and 12.10:1 on the yellow and the body
contrast everywhere else, by construction. It is told apart by weight and by the `#` glyph.

**NO TINT BEHIND IT.** `bg-current/8` was written first and measured out: Tailwind compiles it to a
`color-mix()` guarded by `@supports`, and the fallback is `currentColor` at FULL opacity - a solid
block in the text's own colour, behind text of that colour. On a WebView without `color-mix` that
hides the word completely, which is this defect made worse.

**A POST BODY IS DIFFERENT, AND MAY KEEP AN ACCENT**, because its surface is fixed. It moves to the
pair the mention chip a few lines above it has always used, `text-amber-700 dark:text-amber-400` -
5.02:1 and 11.22:1 - rather than staying a fainter cousin of it for no reason anyone recorded.

## 32. A card was excluded from the tab-swipe gesture for being exactly what a feed is made of

*"you can only swipe page on no elements... at the moment users have to look for an empty space to
swipe on when they want to swipe between pages"* (user, 2026-09-22). `shouldIgnoreSwipeTarget`
(section 28) excluded `BUTTON` and `A[href]` unconditionally, on the reasoning that a tap should
never be hijacked into a swipe. But a post card, a form row, an association row - the bulk of what
a feed IS - are each an `<a>`. On `/posts` that left only the gaps BETWEEN cards able to start the
gesture at all, which is what "look for an empty space" describes precisely.

**THE EXCLUSION WAS NEVER WHAT MADE A TAP SAFE.** `classifySwipeRelease` (section 28's own fix)
already tells a stationary tap from a real horizontal drag by DISPLACEMENT -
`GESTURE_LOCK_PX`/the travel-and-flick rules (section 38)/the dominance ratio - and `handleTouchMove` only calls
`preventDefault()` once the gesture is confirmed `'horizontal'`, never at `touchstart`. A touch that
starts on a card and stays still reaches `touchend` having never left `'pending'` phase, so
`classifySwipeRelease` returns `null`, `commitSwipeNav` never runs, and the card's own click - never
prevented - fires exactly as it always did. The element type was answering a question the
displacement math already answered correctly; removing it changes nothing about what a tap does.

**WHAT STAYS EXCLUDED, AND WHY EACH ONE IS A DIFFERENT QUESTION.** A text input or
`contentEditable` (dragging there means "place the cursor" or "select text", not "turn the page"); a
horizontally-scrollable strip (dragging there means "scroll the strip"); `data-swipe-reply` (a
message bubble's OWN competing horizontal gesture); and now `data-swipe-nav-ignore` on both app
headers (`Navbar.svelte`, `MobileHeader.svelte`) explicitly, added because the touch listeners are
bound on `appShell` - which contains the header, not just the page content - and a header holds
persistent actions (search, compose, the avatar menu) a reader must be able to press without ever
risking a page change underneath their thumb. That is a REGION excluded because of what it always
means, not an element type excluded because of what it happens to render as.

**`swipeBack.ts` (chat's edge-swipe-back gesture, [chat](modules/chat.md)) is NOT this same
predicate**, on purpose: it needs the opposite answer for its own back button, so it keeps a local,
narrower check instead of sharing this one. Two gestures that both ask "does a button count" is not
one question asked twice. **It does now exclude `data-swipe-reply` as well** - not by sharing this
predicate but by reaching the same conclusion about the same region, for the reason section 38
records: a bubble's reply swipe and an edge-swipe-back were the same stroke over the same pixels.

---

## 33. The shell had two answers to "where does the content start", and only one was measured

A second tab of the same account raises the "messagerie chiffree active dans un autre onglet"
banner. With it up, four things were wrong at once on the desktop shell, and every one of them was
the same defect wearing a different hat.

### What the shell is made of

The window is a flex column: a banner column, then a row. The row holds the navigation rail and the
content column, and the content column holds the brand bar. **The rail is not in that row.** It is
`position: fixed` against the WINDOW, and the content column reserves its 6rem gutter by hand
(`md:pl-[6rem]`); the brand bar then cancels that same inset (`margin-left: -6rem`) to run full
width. Four more cards do the same thing: the rail's hover scrim, the two right-hand drawers and a
side panel.

So the shell answers "where does the content start" twice. In the flex column the answer is
computed by layout, and a banner pushes everything below it down. For every fixed card the answer
was a hand-written sum:

```css
top: calc(env(safe-area-inset-top) + var(--app-top-bar-height) + 0.75rem);
```

Five copies of it. All five true exactly as long as nothing is ever rendered above the brand bar.

### Measured on the local estate, 2026-09-22, at a 958px viewport

| | As shipped | After |
| --- | --- | --- |
| banner, gap left / gap right | 108px / 12px | 12px / 12px |
| brand bar | y=50, subtitle clipped by the rail | y=66, whole |
| rail card | y=84 - 31px INSIDE the bar | y=150, clear of it |
| hover scrim top vs bar bottom | 51px SHORT of it | 1px past it |

The banner's 108px is `96 + 12`: it was rendered inside the content column, which reserves the
rail's gutter, under a comment claiming it was "pleine largeur ... jamais dans la rangee sidebar" -
the one thing that placement cannot give it. The rail overlap and the scrim's short top edge are the
same fact seen from two cards: the banner moved the bar and neither of them heard about it.

**THE SCRIM IS THE ONE A READER NOTICES** (user, 2026-09-22: *"l'ombre ne passe pas sur l'interface
en entier mais laisse un peu de blanc"*). It is `fixed inset-0` with that hand-written `top`, so it
began 22px BELOW the top of a bar that a banner had displaced: the bar's first 22px stayed bright
and the rest dimmed, which reads as a white strip under the banner.

`.app-top-bar` also carries `z-index: 25` against the scrim's 22, which looks like a second, working
statement of the same intent. It is inert: the content column is `relative z-10`, so it is a
stacking context and the bar's 25 is scoped inside it. The top edge is the only thing holding the
bar above the scrim, which is why it had to be right.

### The fix - one token, measured

`--app-content-top` in `app.css` is now the single expression, and all five sites read it:

```css
--app-banner-height: 0px; /* published from +layout.svelte by a ResizeObserver on the column */
--app-content-top: calc(
  env(safe-area-inset-top) + var(--app-banner-height) + var(--app-top-bar-height)
);
```

The height is MEASURED rather than counted, for the same reason `--chat-composer-height` is: it
depends on how many banners are up, how their text wrapped and how wide the window is, so a constant
per banner would be a sixth copy of a number that has already drifted five ways.

The two window-scale banners (`MaintenanceAdminBanner`, `MlsFatalErrorBanner`; `EnvironmentBanner` was the first until 2026-11-11, when the test-environment mark became a badge on the logo in `CanariBrand`;
`OfflineBanner` was the fourth until 2026-11-11, when the connection became a ring on the header avatar -
[offline-and-weak-network](offline-and-weak-network.md#the-connection-ring-owner-2026-11-11); `TabFollowerBanner` was the fifth until 2026-11-08, when a follower tab started handing
its commits to the leader and the banner had nothing left to say - [chat](modules/chat-outbox-leader.md))
all render in that one column, above the row - so they are
full width by construction, and `Banner.svelte` insets itself squarely at `m-2` (0.5rem on all four sides; it was `m-3`
until 2026-11-09, see the table below). It was `mx-3 mt-2`: three different
numbers on four sides (user: *"si il y a des marges elles doivent etre egales de tous les cotes"*).

### Banners are one line and one height (owner, 2026-11-09)

*"Les bandeaux sont tres fournis en texte, notamment celui qui dit que la connexion est impossible. Je
veux qu'il soit reduit au minimum."* `Banner.svelte` no longer wraps: `min-h-(--banner-height)` (2rem,
32px) with `text-xs`, or `--banner-height-thin` (1.5rem, 24px, `text-2xs`) for the deployment marker
(`thin`); the label truncates beside its actions. An action inside a strip is `.banner-action` (24px
drawn, 44px hit area through a pseudo-element). A sentence that explains goes to `title` and to a
screen-reader-only span, never to a second visible line; the offline sentence lives in
[offline-and-weak-network](offline-and-weak-network.md). WHEN a banner shows did not change. Heights
at a 390px phone, box / with the inset (before: computed from the classes, `text-sm`, `py-2`, `px-4`,
`m-3`, the 44px close button; after: the tokens):

| Banner | Before (fr) | Before | After (fr) | After |
| --- | --- | --- | --- | --- |
| Offline | "Hors connexion. Vous pouvez lire vos conversations. Vos messages partiront ..." (4 lines) | ~98 / ~122 | "Hors connexion" | 32 / 48 |
| Reconnecting | "Connexion retrouvee, synchronisation de vos messages..." | 38 / 62 | "Synchronisation..." | 32 / 48 |
| Test environment (dev builds) | "Environnement de test" + 44px close | 62 / 86 | "Environnement de test" + 24px close | 24 / 40 |
| Maintenance (admins) | "Mode maintenance actif - seuls les administrateurs ont acces." + message | 58 / 82 | "Maintenance : admins uniquement" | 32 / 48 |
| MLS fatal error | one sentence of 40 to 110 characters, action wrapped below | 60-100 / 84-124 | 2 to 6 words + action on the row | 32 / 48 |
| Post being sent | label, bar on a second row, Retry and Delete wrapped below | 46-76 / 70-100 | label, bar and controls on one row | 32 / 48 |

Left as they were, on purpose: the minimised-call bar (its mute and hang-up are 44px touch targets),
the chat's catch-up strip (`text-xs`, 29px, already one line) and `OpenInAppBanner` (deleted 2026-11-25 for the [in-app browser gate](leaving-in-app-browsers.md); a full card with
one button, decided 2026-10-08).

`appContentTop.test.ts` counts the readers of `var(--app-top-bar-height)` across the whole
stylesheet and expects exactly one - the definition of `--app-content-top`. A sixth card positioning
itself by hand reads as correct CSS in review and cannot be caught any other way.

### Verified on the user's own reproduction - two tabs of one account (2026-09-22)

Measured on W1 at 1920px, on the estate built from this branch, with the follower banner up (the
banner is gone since 2026-11-08; the measurement stands for any window-scale banner):

| | Before | After |
|---|---|---|
| Banner card | `x=108, w=1800` - 108px left, 12px right | `x=12, w=1896` - **12 / 12 / 12** |
| Brand bar | `y=50`, pushed down by an unmeasured banner | `y=66`, exactly the column's height |
| Nav rail | `y=84`, INSIDE the bar's `66..139` band | `y=150` |

**A HIDDEN TAB READS `--app-banner-height: 0px`, AND THAT IS CORRECT RATHER THAN BROKEN.** The
measurement above was nearly filed as a defect: the follower tab showed `0px` with the column
plainly 66px tall, and the rail back at 84. It is not a defect in the observer. `ResizeObserver`
delivery is a step of the *update the rendering* algorithm, which a browser does not run for a
backgrounded tab - an independent RO attached by hand to the same element, in the same tab, received
ZERO callbacks across two real width changes (1500 -> 1200 -> 1500). On `Page.bringToFront` both
observers fired and the token went to `66px` and the rail to `150` in the same step.

So the reading is wrong only while nothing is rendered, and the only consumers of the token are
`position: fixed` cards whose geometry nobody can see in that state; RO runs before paint, so the
frame in which the tab becomes visible is already correct. **A fallback constant here would be a
fallback path for a condition that cannot be observed** - and would then be the fourth hand-written
copy of the number this section exists to delete.

### The token was one pixel short of the bar it described (2026-09-22)

A token is only true if the thing it sums RENDERS the size it names, and this one did not. The bar
is a `<header>` carrying `border-b`; `h-(--app-top-bar-height)` sat on the flex row INSIDE it. With
`box-sizing: border-box` - Tailwind's preflight default - the row was 72px and the header 72 + its
own 1px hairline, so the bar occupied **73px against a token saying 72**. Measured on the local
estate: `.page-scroll-wrap` begins at `y=73`.

Every card hanging from `--app-content-top` was therefore one pixel high, and the fix is one
utility moved: the height goes on the element that carries the border, the row takes `h-full`. This
is the same class of defect the token exists to prevent - a distance stated in one place and
rendered in another - which is why `appContentTop.test.ts` now asserts that the two utilities are on
the SAME tag rather than merely present in the file.

Re-measured on the estate built from the fix: the bar's own rect is `top=0, height=72` and
`.page-scroll-wrap` begins at `y=72`.

### A card that sticks INSIDE the scrollport subtracts the same token (2026-09-22)

The feed's conversations panel is the one card in the shell that is not `position: fixed` against
the window: it is `sticky` inside the scrollport, so its ceiling is the viewport minus everything
above it. It read `max-h-[calc(100vh-8rem)]` - a sum written before the banner column existed.

Measured at 1920x945 with the panel at its ceiling:

| | |
|---|---|
| window | 945px |
| bar (as rendered, before the fix above) | 73px |
| scrollport | 872px |
| column offers, once `--page-column-top` is taken off top **and** bottom | 808px |
| the panel's own ceiling | **817px** |

So the panel overhangs its column by 9px and lifts by that much on the scroll that pins it -
latent until a reader has enough conversations to reach the ceiling, which is why it survived the
top-of-page half of the same defect (section 32). It now states the ceiling from the shell's own
tokens:

```
max-h-[calc(var(--app-viewport-height,100dvh)-var(--app-content-top)-2*var(--page-column-top))]
```

`--page-column-top` appears twice because the column pays it twice, and it carries its own
breakpoint step - which is the whole reason the number is not written here. `--app-viewport-height`
rather than `100dvh` for the same reason the rest of the shell reads it: a phone's dynamic toolbars
are already accounted for there, once.

Re-measured at the same 1920x945: the panel's computed `max-height` is **809px** - 945 - 72 - 2x32,
the column's offer to the pixel, against the 817 it carried before.

## 34. One unlayered rule was deleting every `transition-*` utility in the app

Found while looking at the rail for section 33: hovering it SNAPS the panel from 72px to 336px with
no animation, and the labels then fade in over their own 300ms - so for about 150ms a reader sees a
blank white sheet that afterwards fills with text.

The rail asks for `transition-all duration-300 ease-out`. Its computed value was
`background-color, color, border-color | 0.18s`.

### The rule

`app.css` gives the theme a crossfade on a list of bare element selectors, and it was written
OUTSIDE any layer:

```css
:root, body, .theme-transition,
nav, aside, header, button, a, input, textarea, select {
  transition: background-color 180ms ease, color 180ms ease, border-color 180ms ease;
}
```

**Unlayered CSS outranks everything in a layer whatever its specificity**, and Tailwind's utilities
live in `@layer utilities`. An element selector loses on specificity to a class and wins anyway.
This file already records that rule twice, used deliberately - here it was costing what it was not
aimed at.

### Measured on the local estate, 2026-09-22

`getComputedStyle().transitionProperty` on every element matching that selector list:

| Page | carry a `transition-*` class | of those, overridden |
| --- | --- | --- |
| `/posts` | 28 | **28** |
| `/chat` | 22 | **22** |

All of them, on both pages. The rail is only the one that shows, because its labels are `<span>` -
a tag the rule does not name - so they animate while the panel does not, which is what makes the
mismatch visible at all.

### The fix

The rule moves into `@layer base`. Verified in the live page by neutralising the unlayered copy and
re-declaring the identical block inside the layer: 28 overridden became **0**, the rail returned to
`all / 0.3s`, and 6 of the 9 elements that ask for no transition of their own still took the theme
crossfade. In `base` the rule is a default every element gets and any element can outrank - which is
the only ordering in which both of its jobs are true at once.

`appThemeTransition.test.ts` asserts the layer, and that no unlayered copy is left behind. Nothing
else in the build would notice it moving back out: it reads as ordinary CSS either way.

---

## 35. The side panel's heading sat inside the content below it, by a different amount per panel

`SidePanel`'s header has been `px-4` in both of the panel's forms since the shell existed. The five
bodies rendered into it each chose their own horizontal padding: `p-5 @md:p-6` (group), `p-5 @md:p-8`
(channel settings), `p-4 @md:p-5` (members), `p-3` (media), `p-4` (community settings). So the title
and the close button sat INSIDE the cards below them, by a different number per panel and per form.

Measured on the live estate, 2026-09-22, with the group panel open:

| Form | Panel width | Header | Body | Offset |
| --- | --- | --- | --- | --- |
| column (>= 1280px) | 320px | 16px | 20px | **4px** |
| drawer (< 1280px) | 448px | 16px | 24px | **8px** |
| after, both forms | 320 / 448 | 16px | 16px | **0** |

**THE `@md:` STEPS ONLY EVER WIDENED THE GAP.** They are container queries against the panel body,
and `@md` is 28rem - which is EXACTLY `.side-panel`'s `max-width`. So in the drawer the step fires or
not depending on whether a scrollbar is present, and in the 320px column it can never fire at all.
A horizontal padding decided by whether the content happens to overflow is not a design; the steps
are gone on that axis and kept on the vertical one, where they are a rhythm and nothing above them
has a competing value.

**ONE NUMBER, AND NO STEP.** `--side-panel-inset: 1rem` is declared once, on `.side-panel` in
`app.css`, and the header and all five bodies read it as `px-(--side-panel-inset)`. A second value
would be a second number to keep in sync with a header that has never had one.

**THE PADDING STAYED ON THE BODIES RATHER THAN MOVING TO THE SHELL**, which is the other way to have
one owner and the one the backlog proposed. Two of the bodies open with a full-bleed tab strip whose
bottom border must reach both edges of the panel; padding the shell's scroll wrapper would inset that
border by 16px and leave a notch at each end. A token every body reads gives one number without
taking the box away from a panel that needs its own edges.

`sidePanelInset.test.ts` asserts the single declaration, that the header and every body read it, and
that no panel REGION - a scroll body, a tab strip, the sticky footer - sets a horizontal padding by
hand. A region is separated from a card by not being rounded, which is what it means to span the
panel. Both halves were proven by regressing one panel and watching them fail.

---

## 36. A sticky aside pinned 16px above where its column starts

`PageContainer`'s row was `py-6 md:py-8`; the feed's conversations panel beside it was
`sticky top-4`. One distance, written twice, and the two disagreed by 16px.

Measured on the live estate, 2026-09-22, at 1920x945, with the panel at its full height and a
2882px feed. `panelY` is the panel's viewport y:

| `scrollTop` | 0 | 4 | 8 | 12 | 16 | 24 | 32 | 120 | 600 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| before | 105 | 101 | 97 | 93 | **89** | 89 | 89 | 89 | 89 |
| after | 105 | 105 | 105 | 105 | 105 | 105 | 105 | 105 | 105 |

The panel tracks its column exactly - gap 0 against the feed - until `scrollTop` reaches the sticky
offset, then locks. So it travelled `padding-top - top`, 32 - 16 = 16px, up its own column, once,
on every scroll from the top of the page. Nothing else on the page moves relative to anything,
which is why 16px reads as a defect rather than as motion; it is also why it needed enough content
to scroll before it could be seen at all.

**A STICKY OFFSET IS NOT FREE SPACING - IT IS THE PADDING ABOVE THE ELEMENT, OR THE ELEMENT MOVES
BY THE DIFFERENCE.** `--page-column-top` is now that one number, and it carries its own `md` step
rather than leaving a `md:` utility on the padding with none on the offset - which is the exact
shape the defect had. `postsPanelOffset.test.ts` refuses each half separately, because a fix
applied to one of them is how this comes back; both halves were proven by regressing them one at a
time and watching the right assertion fail.

WHAT THIS DID NOT TURN OUT TO BE, each refuted by measurement before the cause was found: sticky
geometry (`max-height` 817 + `top` 16 = 833, inside the 872px scrollport - the `100vh` cap is
always 55px smaller than the scrollport, so it can never overflow); horizontal drift (x held at
1530 to sub-pixel); content growth mid-scroll; and the scrollbar appearing (`clientWidth` 1818 in
both states, shift 0). The panel also declares `transition-all duration-300` whose computed value
is `background-color, color, border-color / 0.18s` - it is currently inert, eaten by an unlayered
`transition` rule that a separate branch moves into `base`, and it will come alive when that
lands - on a `sticky` element that resizes when its data arrives, so it is worth re-measuring then.

---

## 37. A quoted message is a second bubble, stacked flush above the reply

The quote was a strip INSIDE the bubble until 2026-09-22: a `border-l-4` bar over `bg-black/5`,
the author's name in bold above the preview, sharing the reply's background and padding box. The
user asked for the reference's treatment - *"Pour l'UI des reponses dans les conversations,
Messenger fait un truc joli. Tu peux regarder et imiter ?"* - and it is a different construction,
not a restyling.

Measured on Messenger 579.0.0.61.91, Mi 9T, 1080px wide at x2.75 density, reading the SAME thread in
both themes so the two columns differ only by the theme. The light reading was taken by switching
the phone with `adb shell cmd uimode night no`, which is what settled the one question a single
theme cannot answer: whether the quote recedes toward the page or simply darkens.

| | dark | light |
| --- | --- | --- |
| thread ground | `#000000` | `#ffffff` |
| reply bubble | `rgb(51,51,52)` | `rgb(242,244,247)` |
| quote bubble | `rgb(31,31,31)` | `rgb(247,248,250)` |
| **quote as a fraction of the bubble, over the ground** | **31/51 = 0.61** | **8/13 = 0.62** |
| quote text | `rgb(176,179,184)` | `rgb(101,104,108)` |
| reply text | `rgb(255,255,255)` | `rgb(0,0,0)` |
| quote text size vs body | same | same |
| rows of background between quote and reply | **0** | **0** |

**THE QUOTE FILL IS AN OPACITY, NOT A COLOUR.** One number - about 62% of the bubble over the thread
ground - explains both themes, although one recedes toward black and the other toward white. So it
needs no token and no hex: `bg-bubble-in/65` and `bg-bubble-out/65`. The 65 rather than the measured
60-62 is the single deliberate departure and this app's palette forces it: Canari's outgoing bubble
is `--cn-yellow` carrying DARK text where the reference's is blue carrying white, so receding a
saturated yellow toward black drags it toward the ink sitting on it. At 60% the dark-theme outgoing
pair measures 4.45:1, a hair under AA for body text, which this is; 65% is inside the measurement's
own spread and puts the worst of the four cases at 5.2:1, the other three at 4.6 or better.

**THE QUOTE TEXT WAS ALREADY IN THIS REPOSITORY.** The reference's two values are `rgb(176,179,184)`
and `rgb(101,104,108)`; `--text-muted` here is `#b0b3b8` and `#65686c` - the same pair exactly, both
measured from the same reference years apart. An incoming quote is therefore `text-text-muted` at
full strength, not a dimmed body colour.

**THE SEAM IS A SHARED EDGE, AND IT NEEDED NO NEW VOCABULARY.** The quote's bottom edge and the
reply's top edge share a pixel row, and the corner where they meet is square on both sides while the
three free corners stay at the full radius. That is exactly what this repository already spells as a
tail - `--radius-bubble-tail`, 4px, the corner that says "same speaker, still talking". So the quote
takes `getBubbleShapeClass('start', isOwn)` and the reply takes `stackedQuotePosition(groupPosition)`,
which demotes a lone bubble to an `end` and a group's opener to a `middle`: a quote is a bubble from
the same speaker, so nothing under it is ever the START of anything. Verified on the rendered page,
both sides: incoming quote `18px 18px 18px 4px` against bubble `4px 18px 18px`, outgoing the mirror,
and the gap between them 0 in both.

**THE NAME MOVED OUT OF THE QUOTE AND INTO A CAPTION ROW.** The reference does not repeat the author
inside the quote; it writes one small muted line above the pair - a reply-arrow glyph and "X vous a
repondu" - inset to the BUBBLE'S TEXT left edge rather than the bubble's own (measured: arrow at
x=165, quote text at x=160, quote bubble at x=129, so `px-3` matches the bubble's own padding). Four
phrasings cover it because the caption is the only thing that says who answered whom, and it must
not lie in the self-reply or third-party cases.

**THE DRAG MOVED WITH IT.** A reply-swipe used to translate the bubble; the quote is now a sibling
above it, so the transform sits on the wrapper holding both, along with `message-swipe-reply-active`.
Drag the bubble alone and a reply tears in half mid-gesture. The reply hint stays outside that
wrapper and still does not move, which is the whole point of section 35.

WHAT THIS DELIBERATELY DID NOT DO: media, link, GIF and poll messages still keep their bubble chrome
when they carry a quote, where the reference stacks the quote above a naked image. Those four
already have their own "render naked" paths with their own corner logic, and opening them was beyond
what was asked.

## 30. The app launcher - one control for the other student sites

The user asked on 2026-09-27 for an easy way from Canari to the gallery, Le Cercle's site and Sky,
with their logos, and then added Portail-etu. Three placements were put to them: a Google-style grid
launcher in the header, logos at the foot of the desktop rail with a section on the profile page for
phones, or the profile page alone. **They chose the launcher, links in a NEW TAB.**

- **One control, both widths.** `EcosystemLauncher.svelte` sits left of the avatar in the desktop
  `Navbar` and in the phone `MobileHeader`, on every route. It opens a portalled 2x2 grid of logos
  placed by `bindFixedPopover`, the same mechanism as `PostActionsMenu`.
- **A new tab, never the same one.** Leaving Canari in its own tab drops the socket and the MLS state.
  On the native shells the global link handler (`handleAppLinkClick`) already sends an external
  anchor to the system browser, so the component has no runtime branch.
- **The addresses are one list**, `ECOSYSTEM_SITES` in `frontend/src/lib/navigation/ecosystemSites.ts`,
  pinned by its test (bare https origin, bundled logo, a name in every locale). Each site moves to an
  `emse.fr` name when its certificate lands ([estate-migration](../infrastructure/estate-migration.md)),
  and that is one line there, changed only once the new name answers over TLS.
- **The logos are bundled** (`frontend/static/ecosystem/`, 96px webp): hotlinking them would tie the
  header to four origins that are being renamed. Le Cercle's icon is cut to its circle, because its
  source has a square beige ground. The Portail-etu lamp is trimmed of the transparent margin that
  made it half the height of the others.

**The fifth control cost the phone brand its name at 360px, and that is by design.** On `/posts` the
header already carried `+`, search and the bell. With the launcher and the avatar that makes five
44px controls, leaving the brand 100px against its measured 127px. The wordmark would have run
under the `+`. `CanariBrand`'s `fitContainer` draws the name only when its room (the brand link,
now `flex-1`) holds the bird, the gap and the name's MEASURED width, re-measured by a
`ResizeObserver`. It was a container query at 8rem until #1272 (2026-10-01), which kept answering "it fits"
once Android's 200 % system text had grown the name to 146px (the component's doc carries the
measurement). Measured on 2026-09-27: at 360px, bird only; at 390px, name drawn with 3px to spare;
on every non-feed tab, name drawn.

**A room of 0px takes no verdict (2026-10-12).** `MobileHeader` is `md:hidden` and is re-mounted every
time a conversation closes, so on a desktop each re-mount measured a `display: none` header and
logged `CanariBrand: name does not fit in 0px`. In the owner's export of an inert salon tap that line
sat beside every tap and read as a layout fault; it was only the witness of the selection being
dropped, which `[SELECT] ... selection dropped` now names (see
[chat](modules/chat.md)). The measure now returns while the room has no width, and the
`ResizeObserver` decides once the header is shown (`CanariBrand.svelte.test.ts`).

**Its hover painted the bar's own colour, and four other buttons did the same (user, 2026-09-29).**
The class said `hover:text-text hover:bg-cn-surface`. `text-text` names no token (the scale is
`text-text-main`), and `--cn-surface` is `#ffffff` in light, the colour of the bar it sits on, so
nothing moved under the pointer. The phone header's `+` and search, the notification bell and the
form-reminder button carried the same pair. All five now take `hover:bg-text-main/10`, the ink at
10%. That is section 3's measured overlay (`rgba(255,255,255,0.1)` over Messenger's dark surfaces)
in dark, and its mirror in light, from ONE class, because the ink flips with the theme. Read on the
computed style at 1440, light and dark: rest transparent, hover `oklab(0.115 / 0.1)` on white and
`oklab(0.925 / 0.1)` on `rgb(36,36,36)`, and the open state keeps it with the icon at `text-main`.
The open state is its own branch now: stacked after `text-text-muted`, `text-text-main` lost the
cascade and the icon went grey the moment the pointer left.

**It opens like the post menu.** The panel had a 120ms fade, too little to read as motion; it takes
`PostActionsMenu`'s `slide` of 150ms, the other button-anchored portalled menu (measured mid-run at
156 of 222px). The global reduced-motion rule in `app.css` shortens it to nothing.

**The desktop order is status, launcher, then the account pair**: logout beside the avatar it signs
out, the avatar last. The launcher used to sit between the two account controls.
---

## 38. The page a swipe was going to never appeared, and a tap's drift went to a different one

Two reports from the user's phone, 2026-09-29, and the same gesture answers both: *"le swipe pour
changer de page n'affichait pas la page suivante (swiper vers la gauche ne fait pas apparaitre la
page de droite)"*, and *"le swipe est un peu trop sensible, parfois un clic un peu baveux change de
page (ou ferme la discussion dans le cas ou je l'ai experimente)"*.

### The destination was never on screen at any point in the transition

`commitSwipeNav` used to slide the outgoing page fully off, `await` the full `swipeNavTransitionMs`,
**then** call `goto`, **then** play a 28% entrance on whatever arrived. Two animations end to end,
440ms, over an empty background - and the incoming page did not exist in the DOM for the first
220ms of it, so there was nothing it COULD have shown. The gesture was never wrong; the reader was
watching a page leave and, separately, a page arrive.

**Nothing about SvelteKit forbids the two being on screen together - only one of them has to be a
picture.** The router mounts exactly one route, so the page being left is captured as a snapshot by
a view transition (`onNavigate` in `+layout.svelte`), and the real, live page takes its place
underneath while the snapshot slides off. That is the whole mechanism, and it is why a persistent
pager holding all four tabs - the other way to get this - was not needed: **the outgoing page does
not have to be interactive to be visible, it only has to be visible.**

**THE TWO CAPTURES MUST NOT SHARE A `view-transition-name`.** Naming the wrapper once is the
obvious thing to write and it produces a cross-fade, not a slide: one name means one group, and the
browser morphs that group's box from the old position to the new (identical here) while fading its
contents. `+layout.svelte` therefore renames the same persistent element between the captures -
`swipe-nav-capture-out` before the update callback, `swipe-nav-capture-in` inside it - so the old is
an exit with no new, the new is an entry with no old, and each gets its own group to animate.

**The finger's position is carried into the animation as a magnitude.** `--swipe-nav-from` is
`swipeNavSlideOriginPx(...)`, unsigned, because the direction is already in the selector
(`html[data-swipe-nav='next'|'prev']`). The outgoing page travels the REMAINDER of a screen width
from where the release left it and the incoming one starts exactly one width behind it, so the pair
moves as one strip with no seam at the moment of release. A signed value would have made each
keyframe correct in one direction and mirror-imaged in the other - a defect a phone shows and a
test does not.

**`preloadData` on the horizontal lock is what makes the immediate `goto` honest.** Without it the
release waits on a cold navigation, and hiding that wait is exactly what the old 220ms exit
animation was doing. The preload follows the current sign of the drag, since the direction can still
flip under the finger.

**AND THE PAGE NEVER STOPS BETWEEN THE RELEASE AND THE SLIDE (2026-09-30).** The user, after
#1223: *"we can see the sudden stop at the middle when swiping fast"*. Between the release and
`onNavigate` the router is still getting the destination ready, and the page used to HOLD the
release position for that whole time - a still frame in the middle of a throw, longest on exactly
the fast swipe, which locks and releases inside ~100ms and so leaves the preload the least time.
Two changes, taken together without a measurement to split them (the user's choice):

- **The page keeps moving.** `commitSwipeNav` puts a `swipeNavTransitionMs` ease-out transition on
  the drag transform towards the edge, and `onNavigate` reads where it has GOT to
  (`transformTranslateXPx` of the computed transform - measured mid-transition in WebKit and
  Chromium, both report a `matrix()`), freezes it there, and starts the view transition from that
  point, so the snapshot and `--swipe-nav-from` agree and the strip never halts.
- **Both neighbours' CODE is fetched on arrival** (`preloadCode`), no longer at the lock. Their
  DATA stays on the lock: `/posts` lists the feed over the network, and SvelteKit keeps ONE preload,
  so preloading both neighbours at every touch would refetch on every tap and scroll.

**What is NOT covered:** the browser still freezes the screen on the snapshot while the new route
renders (`await navigation.complete` in the update callback) - inherent to a view transition, and
as long as the destination's first render. If a stall is still visible, THAT is what is left, and
it needs a measurement on the phone. The WebKit-before-18 path now clears the drag transform
before its entrance plays; nothing did, so a page arriving there kept the drag's offset once the
animation ended.

**`::view-transition-old(root)` is hidden outright rather than animated.** The header and bottom bar
are captured in `root`, and they must adopt the destination on the first frame: an active-tab
indicator that lagged the page it indexes by 220ms is the same defect in a smaller place.

**Where the API is absent (WebKit before 18) the navigation is ordinary and `afterNavigate` plays
the 28% entrance the app had before.** That is a capability branch, not a fallback: there is no
second implementation to keep correct, and the destination is reached by the same `goto` either way.

### A tap that drifts is not a swipe, and 60px could not tell them apart

The commit rule was one constant - `SWIPE_THRESHOLD_PX = 60`, any duration, any manner. On a 390px
phone that is 15% of the screen, which a thumb pressing a card and rolling as it lifts covers
easily. The gesture fired on touches nobody meant as a gesture, and the only defence was holding
perfectly still.

`classifySwipeRelease` now asks what a pager asks: **was this carried FAR, or was it THROWN?**

| | Rule | Why it is there |
| --- | --- | --- |
| Floor | `SWIPE_MIN_TRAVEL_PX` = 56 | A velocity alone lets a 20px twitch through on the strength of being brief |
| Distance | 25% of `innerWidth` | A deliberate drag commits at any speed. Proportional because 60px is a third of a thumb on a phone and a rounding error on a tablet |
| Flick | 0.5 px/ms | A thrown gesture commits at any length above the floor |

A drift is neither: it is short and slow, so it is refused and the page snaps back. The gesture
state carries `startedAt` for this, and nothing else reads it.

### Reply-swiping a received message closed the conversation

The other half of the same report, and it is not the tab gesture at all. `swipeBack.ts` arms inside
a 28px left-edge strip and commits at 90px. A received bubble sits against that edge, and a reply
swipe is a RIGHTWARD drag over those same pixels - so a finger that carried a bubble past
`REPLY_SWIPE_TRIGGER_PX` (56) and on to 90 armed **both**: the reply was staged and the thread was
dismissed underneath it. Neither gesture knew the other existed.

`swipeBack` now declines a touch that starts inside `[data-swipe-reply]`, which is the same marker
`shouldIgnoreSwipeTarget` (section 32) had already excluded for the same collision - reached
independently rather than by sharing the predicate, for the reason section 32 gives. **The bubble
wins because it is the more specific target**: an edge-swipe-back has the rest of the strip, a reply
swipe has nowhere else to happen.

### The page stayed shifted left after a sideways drag, on every route (2026-10-06)

Reported from an iPhone: Settings, content parked about 100px left, header cut, bottom bar and banner
unshifted, and it never came back. `/settings` is not a swipe route - the shift is the tab swipe's
DRAG TRANSFORM, stranded on `.page-scroll-wrap`, which outlives every route change.

**Cause:** `touchend` and `touchcancel` were listened for on the app shell, but a touch's events go to
the element it STARTED on. When a re-render removes that element mid-drag, the end never bubbles to any
ancestor, so `snapSwipeBack` never ran and `swipe-nav-dragging` (`touch-action: none`) stayed too.
**Measured on the Mi 9T (Chrome WebView, real `Input.dispatchTouchEvent` drag on `/communities`):**
node removed between drag and release left `translate3d(-120px, 0, 0)` and the class; a normal release
cleared both. After the fix the removed-node release clears them.

**Fix, at the cause:** `touchGestureEnd.ts` binds the end/cancel listeners to the touch's own start target
(`handleTouchStart`), so the end cannot be lost. No timer, no sweep. Not reproduced on the iPhone itself
(no WebKit inspector tooling on the workstation); the mechanism is standard DOM and not engine-specific.

**If a mounted pager is ever reopened, its price was audited 2026-09-29 and re-read 2026-10-01:** nothing knows which page is on screen. `MainChatPage` marks read and sends the read receipt on document focus alone (`isWindowFocused`/`isTabVisible`), handles every `canari-keyboard-media` GIF whatever is focused, consumes `canari_pending_contact` only at mount, and resets on a tab switch only through a remount (`lastActiveRouteMode`); `/chat` and `/communities` share one `globalConvs.selectedContact`, so two mounted instances draw one thread with duplicate `msg-<id>` ids (`ChatArea` jumps by `getElementById`) and one `--chat-composer-height`. The feed reads its `load` data (`data.feedParams`) and binds pull-to-refresh to the FIRST `.page-scroll-wrap` in the document, and `app.css` keys the chat layout on `.page-scroll-wrap:has(.app-layout)` - one wrapper for every page.\n

## 39. A community with many channels, and a channel with a long name - measured by injection (2026-09-14, 2026-09-22)

The estate has one channel per workspace, so the graphical pass (user, 2026-09-13: every page at
100 %) exercised both axes by INJECTION. **Width**: a 56-character name
(`annonces-generales-et-tres-importantes-de-la-rentree-2026`) written into the sidebar's twelve text
leaves clips with an ellipsis at 1280 and never widens anything - `scrollWidth - clientWidth` is 0
before and after, at 1280 and at 390. **Height**: `MainChatPage`'s channel column, its one real row
cloned into 41, keeps its own height (740px at 1280, 719 at 390), scrolls internally to the last row,
and leaves `document.body.scrollHeight` unchanged; the long name clips there at 390 too (233px shown
of 446). **Injection proves the layout holds, never that real data is shaped this way**, and all of
it is Chrome with a device-metrics override - real hardware is read with
`tools/cross-client-harness/sweep.mjs` over CDP.

## 39. A selection being dragged is not a swipe (iPhone 1.0.0, 2026-10-01)

Post text is selectable on a phone (`.post-markdown`, [posts](modules/posts.md#a-posts-text-could-not-be-copied-on-a-phone-because-nothing-marked-it-as-content-2026-09-29)),
and the stroke that moves a selection is a horizontal drag. Reported from the iPhone: while the
selection handles were dragged on a feed post, the whole page slid toward the neighbouring tab.

**Mechanism.** The tab swipe (`+layout.svelte`, `swipeNavigation.ts`) locks to `horizontal` after 12px
and calls `preventDefault` on `touchmove`. On iOS the long press that starts a selection hands its own
finger on to the selection, and the native handles keep delivering `touchmove` to the page. The
gesture had been created at `touchstart`, BEFORE any range existed, and nothing asked again, so the
selection drag was classified as a swipe. `touch-action` cannot help: it is a scroller hint and the
handles are not asked. The reply swipe on a message bubble and the edge swipe back had the same flaw.

**Fix, one predicate** (`utils/textSelection.ts`): `hasActiveTextSelection()` (a non-collapsed,
non-empty range) and `onTextSelectionActive()` (`selectionchange`). The tab swipe refuses to start
while a range is selected, abandons an engaged swipe on `touchmove` and on `selectionchange` (snap
back, gesture `ignored` so its release cannot navigate); `MessageBubble` and `swipeBack` ask the same
predicate at start and on every move. No timer and no distance heuristic. A swipe attempted while a
range still lingers is refused until a tap clears it - the intended trade.

**Not covered by any gate here:** WebKit's handles are native chrome, so the unit tests drive the
predicate and the two abort paths with a stubbed `getSelection`; whether the real handle drag stops
moving the page is read on hardware only. Image viewers, PDF and the colour picker carry no text
selection and are untouched.

## 40. The bar arrived after the page, and the camera showed Android's own glyph (Mi 9T, 2026-10-02)

Two defects of the same family - *the chrome around a swipe is decided by what the transition paints,
not by what the DOM holds* - read on SCREEN-RECORDED FRAMES (`adb shell screenrecord`, ffmpeg contact
sheets at 15 fps; the first frame of a changed screen is what a reader sees, so frames are the
measurement, not the logs).

**The bottom bar popped in ~270 ms after the feed** on camera -> feed. Named view-transition groups
(`swipe-nav-out` / `swipe-nav-in`, the page wrapper) stack ABOVE `root`, which is where the `fixed`
bar is drawn, and the wrapper's box runs under that bar: the incoming page's snapshot painted over the
bar until the transition finished and the live DOM took over. Fixed in ONE place (`app.css`): while
`data-swipe-nav` is set, `#bottom-nav` has its own name, `bottom-nav`, so it is a group painted AFTER
the pages (paint order); old capture hidden, group and new capture `animation: none`. So the bar is on
top from the first frame, never faded, never left behind, and leaving for the camera it is gone at
once. Only while a swipe is under way: a permanent name would make the bar a group of every
navigation. Pinned by `styles/swipeBottomBar.test.ts`. The native iOS bar is not in the page, so the
web group does not apply there.

**The camera's preview showed the engine's placeholder** between `phase === 'live'` (a track is in
hand) and the first decoded frame: Android's grey play glyph, scaled to the whole screen, for ~1
frame-burst at 1.27 s in the before recording. See [reels](modules/reels.md#the-tab-c5).

Before / after (frames at 15 fps, the same swipe from the feed, Mi 9T):

| | before | after |
| --- | --- | --- |
| Feed -> camera, the frames between the slide and the first preview frame | black "Ouverture de la camera" for 600 ms, then ONE frame of the grey glyph | Canari's navy stand-in throughout, cross-faded to the preview |
| Camera -> feed, the bar | absent on the 4 frames of the slide, present at +270 ms | present on the first frame of the slide |

## 41. The system back gesture takes the edge touch, and the swipe back stayed armed (Mi 9T, 2026-10-05)

**Reported by the user as a P1: open the keyboard in a conversation, close it with the Android back
swipe from the left edge, scroll up - and the conversation closes.** Reproduced on the Mi 9T, and the
cause read from the page's own history rather than guessed: a `history.back()` hook showed
`goBackToMenu` called from `swipeBack`'s `onBack` at the moment of the scroll.

`swipeBack` arms on any touch within 28px of the left edge. On Android the SYSTEM back gesture owns
that strip: it takes the touch, so the WebView gets `touchcancel` and never `touchend`. Nothing
listened to `touchcancel`, so `tracking` stayed true with `startX` at the edge, and the next stroke -
a vertical scroll at mid-screen - read as a 540px rightward drag from there and committed.

The rule: **a gesture that arms on `touchstart` must disarm on `touchcancel`, and a new `touchstart`
supersedes any unfinished touch.** `swipeBack` and `pullToRefresh` (same shape: a stale `active`
could fire a refresh at the end of an unrelated stroke) now do both; the other touch handlers
(`MessageBubble`, `ReelViewer`, `MediaLightbox`, `PdfViewerModal`) already handle `touchcancel`.
Tests: `swipeBack.test.ts` (a cancelled edge touch, then a mid-screen scroll).

**What was left after that fix: the NEXT scroll does not move the list (Mi 9T, 2026-10-05, measured
with adb-injected gestures, which may not behave as a finger).** The conversation no longer closes, but
the first scroll after an edge swipe is swallowed while the same scroll from mid-screen works. Nothing
in the page is known to hold it: `swipeBack` never calls `preventDefault`, its `touchmove` is passive,
and `reset()` clears the transform. The two live explanations are outside the page's code (Chromium
spending the first stroke after a cancelled touch sequence, or the injected gesture itself) and a
reading with a real finger separates them - **since 2026-10-09 `swipeBack` logs `[swipeBack] armed`,
`touch cancelled` and `released`** so that reading is one logcat/CDP read rather than a guess
([device-verification X](../device-checks-ui.md#check-x---the-scroll-after-an-edge-swipe)).
Not fixed on suspicion: a change made against a lifecycle fault nobody has observed is the class this
repository refuses.

## 42. The profile rendered, then broke: a late section threw on a repeated key (2026-10-06)

**Report (production, iPhone store build):** "Mon profil" showed, then a loading state, then the error screen.
Her associations (two Admin roles) were a red herring: memberships, role history, cotisations and the
notepad were all replayed against the local estate with that data and rendered.

**Cause, reproduced on the local estate (W1, 390 px, `/api/users/*/parrainage` answered by a fetch
override):** the sponsorship section only appears once `fetchUserParrainage` is in flight or has rows - it
is the one section that arrives LATE, hence "shows, loading, breaks". It threw in two ways, both ending in
`[Layout] page crash` and the generic error screen:

- `each_key_duplicate` - rows were keyed `sub ?? full name`. Two unlinked Sky placeholders with one name,
  or a person listed as parrain and as adoption, repeat the key. Svelte 5 THROWS on a duplicate key.
  `ProfileChips` carried the same pattern (`formation + promo`, `post`).
- `Cannot read properties of undefined (reading 'length')` - core-service relays Sky's body untouched, so
  a body without `parrains`/`fillots` (e.g. `{ "found": false }`) reached `parrainage?.parrains.length`.

**Fix:** read-only lists are keyed by position; `parseSkyEntourage` turns a missing list into an empty one
and REFUSES a non-object (the page logs it and shows no section). The three swallowed extras loaders now
log. Pinned by `ProfileParrainageSection.svelte.test.ts` (fails with `each_key_duplicate` before) and
`profile/api.test.ts`. No data repair is needed: the rows are Sky's and render as they are.

## A click belongs to the element its press began on (2026-10-08)

Reported on the Pixel 6a: tapping the `bureau` salon landed on a member's profile, and the salon opened with the read receipts of a bubble already showing. A press that changes the layout (opening a salon) can have its click dispatched at the NEW layout, so it hits whatever is now under the finger. `installPressedClickGuard` (`frontend/src/lib/utils/pressedClickGuard.ts`, installed in the root layout) refuses, in the capture phase, a click whose `pointerdown` began on an unrelated element; same element, ancestor/descendant, a label and its control, and `detail === 0` clicks (keyboard, `.click()`) pass. No timer: the press is state. The refusal logs `pressedClickGuard: click refused`. The exact browser mechanism was not isolated on that day - it was on 2026-10-13, below, and it had defeated this guard. The read-receipt popover also wraps now (`max-w` of 20rem or the screen, names break) instead of one `whitespace-nowrap` line.

### The mechanism: two clicks per tap on the salon list, and the first one disarmed the guard (2026-10-13)

Reported again after the guard shipped: a tap on a salon also opened the read receipts ("Lu par") of
the message the salon put under the finger - on a Pixel 6a store 1.2.6 about 1 s after the open,
which is the open's main-thread freeze plus the bubble's 250 ms tap window. **It happens only to
whoever may reorder the salons** (`viewerCanManageChannels`), which is why it read as "sometimes".

**Measured with the real library and the real guard** (a scratch page with the salon list's exact
`dndzone` options over a "message" under the same pixels), on the Mi 9T Chrome with an OS tap
(`adb shell input tap`) and in headless Chrome with a CDP tap; the two logs are identical:

| Sequence on one tap | shipped (reorderable list) | shipped, member who cannot reorder | after the fix |
| --- | --- | --- | --- |
| `pointerdown`/`touchstart`/`pointerup`/`touchend` | on the row | on the row | on the row |
| a click during `touchend`, `isTrusted=false`, a plain `Event` | **on the row: the salon opens** | - | - |
| the browser's `mousedown`/`mouseup`/`click` (`PointerEvent`, `detail 1`) | **on the message: it activates** | on the row | on the row: the salon opens |

The untrusted click is `svelte-dnd-action`'s `handleFalseAlarm`: on a touch that ends before the
drag starts it dispatches its own click, because a drag zone normally `preventDefault`s the
`touchstart` and the browser then sends none. With `delayTouchStart` (the salon list, 350 ms) the
library prevents nothing, so the browser's click comes too - a second click on the same tap. It hits
the new layout. With a 1.6 s open frozen in the handler, the browser's click arrives 1.6 s later
(measured: `5433ms click on message` after a `3824ms` tap), on the content the open painted.

**And the guard let it through because the first click consumed the press.** It cleared `pressed`
on every click, script ones included, so the browser's click found no press to be judged against.
Two fixes, each proven by reverting it:

- **The cause, in the library**: `frontend/patches/svelte-dnd-action@0.9.81.patch` (bun
  `patchedDependencies`) dispatches that click only when the library prevented the `touchstart`. The
  community rail (no delay) keeps it. `Sidebar.tapClickCount.svelte.test.ts` pins one tap = one
  activation against the REAL library (2 calls without the patch; 0 on the rail's avatar if a patch
  dropped the library's click everywhere). Upstream still has it in 0.9.81, the latest on 2026-12-05.
- **A version bump drops the patch WITHOUT A WORD**: bun keys the patch to `0.9.80`, applies nothing
  to any other version, removes the entry from `bun.lock` and `--frozen-lockfile` passes (measured
  with 0.9.79). `frontend/src/lib/patchedDependencies.test.ts` therefore asserts that every
  `patchedDependencies` key is the version installed, and its message says to re-create the patch
  or delete it. `ci.yml`'s frontend filter names `frontend/bun.lock` and `frontend/patches/`, so a
  lockfile-only bump runs it.
- **The guard**: only a pointer's click (`isPointerClick`: a `MouseEvent` with `detail >= 1`) is
  judged and consumes the press; a script click passes and leaves it. `pressedClickGuard.test.ts`
  replays the measured sequence.

**What else acts on a press rather than a click, audited 2026-10-13** - measured on the same page:
activating on `pointerdown`, `pointerup` or `touchend` and changing the layout sends the browser's
click to the new content (the guard refuses it); activating on `mousedown` sends it to the common
ancestor (`BODY`), which nothing handles. A press held past the 350 ms hold sends its click to the
library's dragged clone, and past the browser's long press (600 ms) no click at all.

| Surface | Acts on | Verdict |
| --- | --- | --- |
| Salon list (`Sidebar`, reorderable) | library click on `touchend` | **the defect** - fixed by the patch |
| Community rail (`Sidebar`) | `onclick`. A touch on the avatar (nearly all of the button) is prevented by the library, whose click is then the only one; a touch on the button itself is skipped by the library (`value` is set) and the browser clicks | one click either way |
| Conversation list, sidebar scrim, drawer close | `onclick` | one click |
| `MentionDropdown`, `UserAutocomplete`, `CoOwnerPicker` | `mousedown` (beats the input's blur) | click goes to the common ancestor |
| `ReactorsPanel` | closes on a window `pointerdown` outside it | the tapped element was visible; its click is its own |
| `reactorsTrigger`, `MessageBubble` long press | timer, the click after it swallowed / none after a long press | no click |
| `VoiceRecorder` release, `swipeBack`, `pullToRefresh`, `ReelViewer`, tab swipe | `pointerup`/`touchend` after a move or a hold | no click, or the guard |
| Media, PDF, video scrub, cropper, poster, colour picker, minesweeper | pointer drags on their own surface | the layout under the finger does not change |

What content appearing under a STILL-pressed finger does (a late mount, measured with the panel
swapped 100 ms after `pointerdown`, released at 300 ms): the touch's `pointerup` stays on the row
(implicit capture), the compatibility `mousedown`/`mouseup` and the click reach the new bubble, and
the guard refuses the click. No bubble handler listens to `mouse*`. A fresh tap on the new content is
a new press and acts normally.

## "Voir plus" is measured, never counted (2026-10-08)

A comment offered "Voir plus" past 280 characters but clamps at five LINES, so a ~300-character comment (four lines on a wide column) opened nothing. `reportLineClamp` (`actions/reportLineClamp.ts`) reports `scrollHeight > clientHeight` while the clamp is active and freezes its verdict once expanded. Same rule as `reportClipped` (a character count is an estimate of a width the browser knows). `PostContent` still measures inline with its own effect; fold it into the action when next touched.

## A native `title` never duplicates a panel the app already draws (2026-10-08)

The reaction pill carried `title=<every reactor's name>` beside `ReactorsPanel`, so hovering showed the browser's tooltip over the app's list (user report, desktop). Rule: where the app has its own display for a fact, the element carries NO `title` for it. A `title` stays only as the sole label of an icon-only control with no tooltip of its own.

## A popover's height comes from its content, never from a constant (2026-10-09)

`ReactorsPanel` passed `estimatedHeight: 200` to `bindFixedPopover`, which turns it into the frame's `max-height`; past ~7 names the rows overflowed the frame onto the comment below (user report, 11 reactors). The panel cannot scroll (any scroll closes it), so `ReactorsPanel` now passes the viewport as the only cap, measures how many rows the real `maxHeight` holds, and lays the names out in as many columns as fit (`layoutReactors`, 8rem minimum column); what still does not fit is one `+K` line. Measured in headless Chrome at 360x640, 390x844 and 1280x800 with 1, 3, 11, 40 and 200 reactors, at centre, bottom, right and top anchors and a very long name: 63 of 63 cases have `scrollHeight <= clientHeight`, every row inside the frame and the frame inside the viewport. The other `bindFixedPopover` callers scroll inside their own box (pickers, autocomplete, `FloatingSurface`) or hold fixed menus, so their constants only bound a scroller.

## A panel that points at something is never centred (2026-10-13)

User report, phone app: the "who reacted" list opened in the middle of the screen above the composer, not on the chip that was pressed. `computeFixedPopoverPosition` centred EVERY panel wider than its anchor and wider than half the viewport, a rule written for the 352 px reaction picker (durable-rules, "a panel that is a screen of its own is centred"). `ReactorsPanel` is up to 224 px (`max-w-56`, more with columns), so at 390 or 412 px it qualified against a 41 px chip. Measured on the real `MessageReactions` at 390x844 with a 205 px panel: chips at 60-101 and 297-338 both opened the list at 93-298. Centring is now opt-in (`centreWhenWide`) and only the two emoji pickers ask; after the fix the same chips open it at 60-284 and 158-382 (clamped, still spanning the chip), above a chip near the bottom and below one near the top, long press and mouse alike. Same rule removed from `PostActionsMenu` (224 px) and `EcosystemLauncher` (256 px), which were centred on every phone, and from `FloatingSurface`'s popover between 640 and ~700 px. `GlassMenuButton`'s `stayAnchored` is gone, being the default now. 1280 px is unchanged (the rule never fired there). iOS WebKit not run; the placement is arithmetic on `getBoundingClientRect`, with no engine branch.

## The reply swipe that "sometimes" did nothing: two classes, measured (Mi 9T, 2026-10-14)

User report, phone app: *the swipe-to-reply on a message sometimes does not work*. Reproduced on the
Mi 9T (`1.2.7-alpha.3`, dev, inspectable WebView) with `adb input touchscreen swipe` real touches
and a CDP capture listener on every pointer/touch event, 108 swipes: own and received messages, a
salon and a DM, keyboard open and closed, start at 10/50/95 % of the bubble, 80/250-300/700 ms,
vertical drift 0 to 70 px either way, right after a fling. Evidence and CSV:
`<harness-dir>/swipe-reply-r1014/`. Message kind did not enter: the handler sits
on the bubble element and no failing cell depended on content. Two classes failed, every time:

| Class | Cells | What the events show |
| --- | --- | --- |
| **A. A thumb arc** - 110 px across with 45 to 70 px of vertical drift, down or up (received and own, keyboard open or closed) | 0 of 14 replied | `pointerdown > pointermove x18 > pointerup`, no cancel, no scroll; the bubble slid its full 72 px and the ARMED icon and haptic fired - then the release did nothing |
| **B. The start inside Android's right system-gesture inset** - an OWN bubble touched at x >= 406.5 CSS px (1006 of 1080 physical, `EdgeBackGestureHandler mEdgeWidthRight=74`) | 0 of 11 replied | `pointerdown > touchstart > pointercancel > touchcancel` at once: the SYSTEM took the touch. Keyboard closed, the conversation closed (Back); keyboard open, only the keyboard closed |

Every other swipe that began on a bubble replied (83 of 83), drift up to 40 px and the
swipe right after a fling included.

**A was a second rule the bubble never showed.** `shouldTriggerReplySwipe` refused a release whose
vertical travel reached `0.75 * REPLY_SWIPE_TRIGGER_PX` (42 px), while the drag - which ignores the
vertical axis once the 10 px lock says horizontal - had already drawn the bubble armed. Now the
release IS `replySwipeArmed(replySwipeDragOffset(dx))`, the expression the bubble paints from, and
the vertical question is asked once, at the lock. A locked horizontal stroke does not scroll the
thread (0 scroll events in every class-A cell), so the old rule protected nothing. Tests:
`messageSwipeReply.test.ts` (release equals armed for every dx, both sides) and
`MessageBubble.swipeReply.svelte.test.ts` (the class-A event sequence, pointer + touch interleaved
as the WebView delivers them, red before the fix).

**B is not the page's to fix and is NOT fixed.** An own bubble ends 12 CSS px from the right edge
(`right: 424` of 436), so its last 17.5 px sit in the system inset - and the end of the bubble is
where a right thumb lands. A received bubble starts at 54 px, clear of the 30 px left inset. The
options are a design decision ([backlog](../backlog.md)): `setSystemGestureExclusionRects` on the
Android activity (capped at 200 dp of height per edge by the OS), a wider own-side gutter, or
nothing (Messenger has the same 12 px). Never an in-page workaround: the page receives only a
`pointercancel`.

## The reply swipe on WebKit: `touch-action: pan-y` does not claim a stroke (iPhone 12, 2026-11-15)

Read on the iPhone 12 (TestFlight `1.6.12-alpha.2`, WDA W3C touch strokes of 12 moves) on a RECEIVED bubble: 110 px across with 45 or 60 px of vertical drift, down or up, staged 0 replies in 5 and the thread scrolled about 35 px; a straight stroke and 20 px of drift each staged one, 30 px none. The Mi 9T (`adb input swipe`) replied 12 of 12 on the same strokes.

**Cause.** The bubble already sets `touch-action: pan-y` (`MessageBubble.svelte`, the `touch-pan-y` class), and the handler bound a non-passive `touchmove` - but it never CANCELLED one: it only called `stopPropagation`, and it waited for a 10 px lock on either axis before deciding. `pan-y` leaves the vertical axis to the engine, and WebKit applies a diagonal's vertical component to the scroller unless the page cancels the move; Chromium decides on the stroke's FIRST direction, so a horizontal-first stroke never scrolls there, which is the whole difference between the phones. A 12-step stroke moves about 9 px first, under the 10 px lock: `pending`, nothing claimed, the engine took the stroke, and the page saw a `pointercancel`. The tab swipe met the same shape on 2026-10-21 and settled on a lock under the slop ([class A above](#the-swipe-to-the-camera-that-sometimes-did-nothing-two-classes-measured-mi-9t-2026-10-21)).

**Fix, no timer.** `REPLY_SWIPE_LOCK_PX` 10 -> 8, and a touch stroke locked horizontal calls `claimTouchMove` on every move from the lock on (the same helper as the tab swipe), and stops after the first loss in a stroke (`replyStrokeLost`, reset at the next touch start). Vertical strokes are never claimed, so the thread still scrolls from a bubble. A move that is already uncancelable is logged once per stroke (`Log.w`) and the gesture continues as before. Android changes too, in two ways: the lock moves from 10 to 8 px and a horizontal touch stroke is now `preventDefault`-ed on Chromium as well (it was never cancelled before); its 12 of 12 is to be re-read on the Mi 9T. A claimed-before-the-lock stroke was refused on purpose: a vertical scroll starts with a move just as small. KNOWN LIMIT: a stroke whose first delivered move is under 8 px on both axes (2-4 px) stays `pending`, is not claimed, and under the test model WebKit takes it (a test pins it); whether the iPhone does is the reading owed. Tests (`MessageBubble.swipeReply.svelte.test.ts`): a model of WebKit (the first uncancelled move with vertical travel hands the stroke to the scroller, then `pointercancel`), 12-step strokes of 110 px with +-45 and +-60 px of drift, received and own, red before and green after; the first 9 px move is claimed; a vertical drag is not cancelled; an uncancelable stroke still replies.

**Not measured, said plainly.** Reviewer hypothesis, UNPROVEN: a right thumb swiping right (received) drifts more than one swiping left (own). The reading that settles it: arcs with OPPOSITE drift signs (+45 and -45) on each side, on the iPhone 12. Why an OWN bubble's 45 and 60 px arcs replied on the same build while the received one's did not: both are the same element with the same classes and the same handlers (the only differences in code are the sign of `replySwipeDragOffset` and the side), so it cannot be read from the source; the model above is the stricter engine and covers both. Owed: the same five arcs on a received bubble on the iPhone 12 and the Mi 9T class-A cells, on the next pre-release.

## The swipe to the camera that "sometimes" did nothing: two classes, measured (Mi 9T, 2026-10-21)

User report, phone app: *the swipe from the feed to the camera does not work every time*, and the
user could not say when. The camera is the tab swipe's `prev` from `/posts`
([reels](modules/reels.md#the-tab-c5)), so this is the TAB SWIPE (`+layout.svelte`,
`swipeNavigation.ts`) and every finding holds for every tab. Reproduced on the Mi 9T
(`v1.3.1-alpha.5`, dev, 436 CSS px wide, dpr 2.475, gesture navigation) with real touches
(`adb input swipe` and `input motionevent` for curved paths) and passive CDP listeners on `window`
recording every touch event's `cancelable` and `defaultPrevented`, 92 cells (then 30 with the fix
simulated): start x from 20 to
400 physical px, slope -0.3 to 0.6, 120 to 600 ms, 65 to 240 CSS px of travel, scroll top and
mid-feed, started on media, text and empty card space, 50 ms to 1.2 s after a vertical fling, 0 to
150 ms after coming back from the camera, curved starts. Evidence and the runner:
`<harness-dir>/a1-bench/camera-swipe-r1021/`. Two classes failed, every time:

| Class | Cells | What the events show |
| --- | --- | --- |
| **A. A slow start: the first `touchmove` lands under the 12 px lock** | 8 of 8 whose first move was < 12 CSS px (3 of them carried far enough to commit) | Chrome dispatches no `touchmove` inside its touch slop (8 dp = 8 CSS px in a WebView), so the first one arrives at 9-11 px. `updateSwipeNavGesture` is still `pending` below `GESTURE_LOCK_PX` (12), so nothing claims it, and Chrome starts its own gesture on that unclaimed move: EVERY later move is `cancelable=false` (move 1 at 12-21 px). At the lock, `claimTouchMove` reads that, logs `[touch] touchmove is not cancelable (a scroll is in progress) - not claimed`, and stands the swipe down. No scroll event fires (`pan-y` drops the horizontal pan) - the page just does not move |
| **B. The start inside Android's LEFT system-gesture inset** - x < 74 physical px (30 CSS px, `EdgeBackGestureHandler mEdgeWidthLeft=74`) | 8 of 8 | `touchstart > touchcancel` at once: the SYSTEM took the touch as Back. Depending on the WebView history it lands on the previous page (`/associations`, a stale `/login`) or closes the app |

**Everything else opened the camera, 64 of 64 that cleared the release rule**: every straight swipe
from x >= 80 physical px at any slope up to 0.6, scroll top or mid-feed, on media, text or empty
space; 4 of 4 straight after a fling; 6 of 6 within 150 ms of coming back from the camera. A fast
swipe passes class A only because its first `touchmove` already jumps past 12 px - which is why
REEL-1 and check V, both one 180-200 ms injected swipe, never saw it.

**A decides on the first delivered move, and ONLY the speed at the slop decides it.** Same travel
(113 CSS px), same line, same start: first move 11 px -> stayed; first move 13 px -> camera. Made
deterministic with `input motionevent` (one `MOVE` per step): a path whose first move is 10 px stayed
4 of 4, the same path with a 13 px first move opened the camera 4 of 4. A
deliberate thumb crosses the slop slowly, a flick does not - "not every time", with no visible
difference to the person swiping. Proved by SIMULATING the fix on the phone (no rebuild): a second
non-passive listener on `.app-shell` that `preventDefault`s the first horizontal-dominant move past
**8 px** made the same cells claimable every time - 12 of 12 that carried far enough opened the
camera, 0 `cancelable=false` in 20, and the deterministic 10 px path opened it 4 of 4 - and five vertical scrolls, with or without it, scrolled the
same (44-58 scroll events each). The `touchClaim.ts` comment attributes the `cancelable=false` it
found on 2026-10-02 to "a sideways swipe right after a vertical fling"; the fling cells here all
passed, and class A produces that exact line, so that observation was most likely class A.

**Refused BY DESIGN, not defects:** a short slow drag (65-89 CSS px under 0.5 px/ms, below a quarter
of the screen - [section 38](#a-tap-that-drifts-is-not-a-swipe-and-60px-could-not-tell-them-apart)),
8 of 10 curved starts whose first 12 px were more vertical than horizontal (`vertical`, a scroll),
a start on the header (`data-swipe-nav-ignore`), and any swipe while a modal is open (the
overlay-stack depth - a composer left open from an earlier session refused two cells here).

**iPhone 12, MEASURED 2026-11-15 (TestFlight `1.6.12-alpha.2`, WDA touch sequences on `/posts`):** class A does not occur. 15 of 15 slow starts (the first 6 px over 900 ms, the rest over 300 ms) from x = 20, 40, 60, 100 and 200 at y = 300, 520 and 700 reached the camera, and so did 9 of 9 plain sweeps of 230 px over 300, 1200 and 2500 ms from x = 20, 60 and 200; a vertical stroke on the same page, as the control, did not open it. The earlier "by code only" reading (WebKit has no slop suppression, the first `touchmove` arrives at 1-2 px) held. A WDA stroke is a synthetic touch, not a thumb: a human slow swipe by thumb stays on the owner's list.
Class B has no iOS twin on the left (the iOS back swipe is the app's own, `swipeBack`, and only in
a conversation).

**The fix for A** is the lock moving under the engine's slop - the move that decides who owns the
touch must be the one the gesture claims ([backlog](../plan.md#readings-owed)).
**B is not the page's to fix in-page**: the page only ever sees a `touchcancel`. The options are the
ones the right edge had - exclusion rects (`edgeGestureExclusion.ts`, 200 dp per edge) over the
feed, or nothing - and that is a user decision.

## Tooltips: one convention, audited 2026-10-08

Audit of every `title` in `frontend/src` (about 440 hits, 270 of them `title={m.x()}` on an element).
Four systems exist: the native `title`, the poll voters' bubble (`PostPolls`, `role="tooltip"`), the
click-opened `MessageInfoTooltip`, and the panels (`ReactorsPanel`, `SeenByHeads`'s sr-only list).

**The rule: a native `title` is the label of a control that has no visible text, and nothing else.**

- **Where the app draws its own display of a fact (panel, popover, visible label), the element carries
  NO `title` for it.** It would be the same list twice, and on a phone (no hover) it is the only one
  that exists. The reaction pill did this (reactors in a `title` over `ReactorsPanel`); the dashboard
  `reviewer_docs` card printed its label under an identical `title`.
- **An icon-only control has `title` AND `aria-label`, both from Paraglide, both the same string when
  the text is the same.** Where they differ on purpose (short hint vs a longer accessible name,
  "Rechercher" / "Rechercher dans la conversation") two keys are fine; two keys with identical text
  are not (four were merged on 2026-10-08, three more on 2026-10-18: unpin, record a voice
  message, manage communities and roles). **`tooltipOneKey.test.ts` asserts it**: it walks every
  `.svelte` file and refuses an element whose `title` and `aria-label` are two keys holding the same
  text in BOTH locales; the 29 pairs that differ on purpose pass, and a floor on that count keeps the
  scan from passing vacuously.
- **Three hover/tap systems, no shared `Tooltip` component** (the native `title`, the `PostPolls`
  voters bubble, the click-opened `MessageInfoTooltip`). Build a shared one only if a fourth appears.
- **Never a raw literal, never a stored key or an id.** A reaction type is the wire value
  (`Marteau`): its name is `reactionTypeToLabel()`. `Avatar`, `AssociationAvatar`, `Modal` and the
  admin project rename carried French literals; they are messages now.
- **A `title` carrying data a phone cannot hover (exact dates, full device id, long names) is
  harmless but is never the only place the fact exists** if the fact matters.

### The reel frame: a media surface rounds at `--radius-2xl` only when it does not fill the screen (2026-10-11)

`ReelFrame` draws the picture whole at the capture ratio. It is square-cornered and edge to edge when
the screen has its shape (within 2 %), else `rounded-2xl` (12 px, the larger card) centred over a
blurred canvas copy of the same picture. The scale has no step above 12 px that means "media surface";
`--radius-4xl` (24 px) is unscaled and was not used. See [reel-editor](modules/reel-editor.md#one-frame-for-capture-edit-and-publish-2026-10-11-replaces-the-cover-and-crop-of-1739).

## Motion: three durations, one easing, one reduced-motion rule (2026-10-23)

User, on 1.4.0: small animations, for instance when the comments section opens. The scale is in
`app.css` (`:root`), and every class built on it moves `transform` or `opacity` ONLY - no layout, no
blur, no shadow animation, which is what a Mi 9T cannot afford.

| Token | Value | Use |
| --- | --- | --- |
| `--motion-fast` | 120 ms | press feedback (`motion-press`: scale 0.9 while `:active`) |
| `--motion-base` | 200 ms | a fade (`motion-fade-in`), one arriving item (`motion-pop-in`: 8 px rise + fade) |
| `--motion-slow` | 250 ms | a bottom sheet rising from its edge (`motion-sheet-in`) |
| `--motion-ease-out` | `cubic-bezier(0.2, 0, 0, 1)` | all of them, and the sheet's drag release |

**Reduced motion has ONE mechanism**, the global rule at the end of `app.css` that takes every CSS
animation and transition to 0.01 ms. A class on this scale carries no media query of its own; use CSS
(not Svelte's `transition:` directive, which runs on the Web Animations API and that rule does not
reach). JS-driven moves (`ReelCommentsSheet.settle`) ask `matchMedia` and skip.

Where it is used: the reel comments sheet (slides up while the reel shrinks into a rounded card above it (scale 0.34 of the screen, `ReelViewer`, as Instagram's); the X, Escape
and a tap on the reel slide it out on the drag release snap, the reel growing back with it, before the history entry goes), a new
comment in `PostComments` (`commentArrivals`: one new id plays the entrance - never the first draw,
never a page of older comments, never the swap of the reader's local id for the server's row), and
the three buttons of the reel action rail (`motion-press`). There is no reaction drawer on `main`.

Two more (owner, 2026-10-31): the feed tab pill is ONE measured element moved by `transform` with `--motion-slow` (`FeedTabRow`; the first placement and a re-layout never slide), and the reel viewer grows out of the clapper button (`reels/expandFrom.ts`): a view transition named `reel-open` (button and `[data-reel-viewer]`, `::view-transition` is `pointer-events: none`), else `motion-expand-in` scaling from the button's centre; the fallback is logged at debug, and reduced motion starts neither.

## Avatar placeholders: eight gradient hues, picked from the entity's ID (user, 2026-10-30)

Every avatar without a photo or logo (a person, a group or community, an association) used to be yellow initials on the same navy disc. It is now ONE component, `AvatarPlaceholder.svelte`, used by `Avatar`, `GroupAvatar` and `AssociationAvatar` (the anonymous-post avatar stays an icon on navy on purpose: it is nobody).

- **The palette** is `--avatar-hue-0..7-from/to` in `app.css` (orange, pink, violet, blue, cyan, green, red, amber) drawn as a plain 135deg `linear-gradient` on the element. Theme-independent: white initials on every stop in both themes. No `background-clip` text trick (WebKit draws it badly). Every stop keeps white at >= 3:1 (WCAG AA large text); the amber is darkened for it, and `avatar.test.ts` recomputes the ratio from `app.css`.
- **The pick** is `avatarHueIndex(id)` (FNV-1a mod 8), seeded by the ID: user id, conversation / group / workspace id, association id. NEVER the display name, which changes. `GroupAvatar` and `AssociationAvatar` therefore take a required `id`. Known gap: a channel-invitation card carries no workspace id on the wire, so it seeds on the channel id.
- **Shapes** are unchanged: the caller passes `circle` or `squircle`. A real photo or logo is untouched.
- Not converted: the Carte poster canvas (`trombinoscope.ts`) still draws its own `generateAvatarColor` tiles.

## User-visible text shows outcomes, never internals (owner, 2026-10-31)

No key fingerprint or technical id on a normal screen: the waiting device's own notice (`chat_waiting_own_device`) no longer prints its key, and the devices list shows a device's name, browser and last use but not its id. The rule and the screens still listed are in [durable-rules](../durable-rules.md) (UI and i18n).

## The brand lockup is centred on its icon by trimming the line boxes (2026-10-31)

`CanariBrand` (the only place the lockup is drawn: `Navbar`, and `MobileHeader` without the tagline) sat 1.5-2 px low because each line box carries space above the cap height and below the baseline. Each line is now `leading-none` with `em` margins from the font's real metrics (Fredoka 700: cap top 0.166em, baseline 0.131em from the box edges; Nunito 500: 0.110em and 0.171em), and the block is `min-h-10` + `justify-between`, so the cap top of "Canari" and the baseline of the tagline sit on the icon's edges (measured: within 0.5 px, was +2.0 / +1.6 px). `em` and not `text-box: trim-both cap alphabetic`, which Firefox has not shipped. Re-measure these constants if the brand or body font changes.

## One accent, four tokens, and a guard that counts the amber scale (owner, 2026-11-09)

**Measured before the change** ([audit M2](../../../CHANGELOG.md)): 637 `amber-*` utilities beside 571 `cn-yellow` ones in `.svelte` files, doing the SAME jobs. The active bottom-tab glyph was Tailwind 4.3's amber-600 (`#e17100`, orange), the feed pill amber-500/20, the pinned badge amber-500, the follow chip brand yellow. Under protanopia and deuteranopia every one of them collapses into one olive-yellow family, so the two yellows read as inconsistency, never as two colours. Of ten benchmarked apps, seven use ONE accent hue for interaction, Instagram none, and none uses two shades of one family for one job. NN/g, Apple HIG and Material converge on one accent, with extra hues reserved for meaning.

**The decision: option B for the chrome, rule C for links and counters.** One accent for bars, tabs, buttons and selected states; text and glyphs that must read as yellow on a light surface use a darker shade of the SAME hue, because yellow cannot be text (the fill is 1.66:1 on white, and no lightness of the hue both passes and still looks yellow).

| Token (Tailwind name) | Light | Dark | Job | Measured |
|---|---|---|---|---|
| `--accent` (`accent`) | `#f6c232` | `#ffd45d` | The FILL: primary button, active-tab indicator, selected chip, own-bubble. Always carries `on-accent`. | n/a |
| `--on-accent` (`on-accent`) | `#151b2c` | `#151b2c` | Ink on the fill | 10.35 light, 12.10 dark |
| `--accent-text` (`accent-text`) | `#836300` | `#ffd45d` | A link, a mention, a counter, any coloured TEXT (rule C). **Inside your own bubble a mention takes `currentColor` instead**: the bubble is filled with the accent | 5.60 on white, 4.99 on the page grey `#f0f2f5`, 4.58 on its own 20 % tint over that grey; 13.2 on `#121212` |
| `--accent-icon` (`accent-icon`) | `#af8601` | `#ffd45d` | A glyph, a border, a focus ring, the native tab glyph | 3.37 on white, 3.00 on `#f0f2f5`; 13.2 on `#121212` dark |
| `--accent-hover` (`accent-hover`) | `#e4af1b` | `#ffe082` | Hover of the fill | n/a |

`--cn-yellow` survives ONLY as a CSS alias of `--accent` (so `var(--cn-yellow)` in a stylesheet still resolves and there is ONE value); the `cn-yellow` utility is gone from components. `accent-text` was first proposed at `#8b6a00` (5.05 / 4.50) and darkened to `#836300` because `#8b6a00` fails 4.5:1 on its own 20 % tint over the page grey (4.13).

**Rules for the next component**
- A fill is `bg-accent` with `text-on-accent` (or `text-cn-ink`, the same ink). Never white on yellow.
- Text that is yellow is `text-accent-text`; a glyph `text-accent-icon`; a border or ring `border-accent-icon` / `ring-accent-icon` (3:1 on a light surface), or `/N` of `accent` for a decorative tint.
- On an ALWAYS-DARK surface (`cn-scrim`, `cn-ink`, a video overlay) the fill colour itself is the text colour: `text-accent`. `accent-text` is dark gold in light theme and would sink there.
- Amber is a WARNING, never an accent: use `amber-warn` (flips with the theme) and ALWAYS an icon beside it, because under deuteranopia a dark warm text colour is indistinguishable from the accent text (dE 1.8 to 2.1) - WCAG 1.4.1, the cue cannot be hue alone. The dark `amber-warn` (`#fbbf24`) and the dark accent text are the same colour to a normal eye (OKLab distance 1.4 in the old pair); this is why the icon is mandatory. Warning TEXT is `text-amber-warn-text` (light `#92400e`, 4.5:1 on every surface and on its own 10/15/20 % tint; `amber-warn` itself reads 4.08:1 there and stays the glyph and border colour), and a solid `bg-accent` always carries `text-on-accent`, both asserted by `accentTokens.test.ts`.
- The raw scale (`amber-50` ... `amber-950`) and `*-cn-yellow` utilities are counted by `frontend/src/lib/styles/accentTokens.test.ts`, which also recomputes every ratio above from `app.css`. A justified exception goes in its `ALLOWED_RAW_AMBER` by file and count, with a reason; there are none.
- `banner-notice` (`#f59e0b`) is the one fixed strong warning strip and stays: it is a warning colour with ink text, not an accent.
- Dead tokens found by the sweep: `cn-accent` (text, border, bg) never existed in the theme, so those classes painted nothing; they now map to the accent tokens.

**The active place is an ink glyph on a yellow pill** (board variant B). The accent alone is 1.66:1 on the bar and `accent-icon` as a bare glyph only 3.37:1 on white, 3.06 on the page grey, so the cue is the pill plus the ink glyph (10.35:1). Web bottom nav: the icon box is a 56 x 32 px `rounded-full` span, `bg-accent text-on-accent` when active (the hit area stays the whole column, the pill is paint; `motion-safe:` transition). Feed tabs: the sliding pill is the solid `bg-accent` and the selected label `text-on-accent`. **Feed tab widths come from the labels (`flex-auto`) and a tab never shrinks nor breaks a word (`shrink-0 whitespace-nowrap`; Android emulator at 130 % text, 2026-12-12: "Organisa-tions", "Cam-pus" - this reverses the 1.8.1-alpha.2 rule that wrapped labels inside a word): when the row is crowded it drops ONE text step by measurement (`data-compact`, re-decided on every tab or row resize, never by viewport width), and then scrolls sideways under the `scrollFades` mask, the selected tab revealed whole with the fade width kept clear before its first letter; no scroll-snap, which would re-snap the programmatic reveal. **An OPAQUE indicator under a label states the order: the scroller `isolate`, the indicator `z-0`, every label `z-1`, and the indicator moves by a 2D `translateX`, never `translate3d`** (iPhone 12, `1.6.9-alpha.4`: the yellow pill was drawn OVER its own label, and only there, because the iPhone's larger text overflows the row, turning on the `scrollFades` mask; iOS WebKit then painted the permanently composited `translate3d` pill over the later, uncomposited labels. The same overpaint existed under the old 20 % tint and only tinted the labels, which is why the accent change surfaced it. Not reproduced in desktop WebKit, which does not composite overflow scrolling the iOS way; guarded by `FeedTabRow.svelte.test.ts`, the iPhone reading owed). **Native tab bar (iOS Liquid Glass / Android system bar): the selected pill is drawn by the system and is not ours to colour, so only the selected glyph bitmap is ours, `accent-icon` (`TAB_ICON_CLASSES.selected`); the ink-on-yellow pill exists on the web bars only.**

**Emoji on yellow.** Noto's face is `#fde030` to `#f4a223` with no outline, 1.0 to 1.3:1 against the fill, so a face dissolves on `bg-accent`. Chrome therefore never puts an emoji on the SOLID fill: a selected reaction is the 20 % tint (`bg-accent/20`), and an emoji-only message is already drawn naked, without its bubble. A text message with an emoji inside the own (yellow) bubble is unchanged and still has the problem; it is the bubble colour, a content decision outside this sweep.

## Notification rows, comment preview thumbnail, profile ring (design audit M4, M8, M9, M10, 2026-11-09)

- `DeviceNoticeRow`: title on its own line (semibold), body muted, then one row of pill buttons in one style (view, "not me", dismiss muted). Grouping of identical device notices is NOT built.
- `NotificationRow`: the type badge is `h-5 w-5` (glyph 11) with the surface ring; the 28 px disc hid half of the initials on a 56 px avatar.
- `CommentMedia compact` (the card's comment preview) is `max-w-24` (96 px), the sheet's stays full width.
- M10 (corrected): the first change here, `[@media(hover:hover)_and_(pointer:fine)]:hover:`, was a NO-OP - Tailwind 4's `hover:` already compiles to `@media (hover: hover)`, and an iPhone WebView reports `hover: none`, so the hover ring was never sticky. The profile button has `outline: none` and no `:focus` ring, so the ring seen after a tap is `ring-amber-warn`: since the corner badge went, the avatar ring IS the slow-link hint (`slowLink.active`, `connectivity.slow`), which a navigation on a slow link turns on and which looks like a focus ring. Fixed at the cause by naming each state apart: the hover ring is `hover:ring-cn-yellow` (token, no raw amber), keyboard focus is `focus-visible:ring-cn-yellow` (never after a tap), and the slow-link ring stays the only amber-warn one. Not read on a device: the cause is by elimination of the CSS, an iPhone reading with `[CONNECTIVITY] slow link` in the log is owed.
- `DeviceNoticeRow` pills: `min-h-11` (44 px hit area) on a `bg-cn-surface-alt` fill (a step in lightness; `cn-border` is 10 % alpha and read as no fill).

## Small labels are sentence case, with no letter-spacing (2026-11-09, audit item M3)

Section labels, badges, table headers and profile chips were set in capitals with `tracking-wide` to `tracking-widest` (132 `uppercase` and about 130 wide trackings across 76 components). Facebook and Messenger give such labels size, weight and colour and nothing else, so the sweep removed `uppercase` and `tracking-wide|wider|widest` from every one; `src/lib/styles/uppercaseTracking.test.ts` fails on a new use. Kept, by file and count in the test: the code-block language tag and the FR / EN locale switch (abbreviations read as codes). `first-letter:uppercase` (capitalising a French weekday) is not counted, `tracking-tight` on page titles belongs to the heading scale, and the PIN fields keep their arbitrary digit spacing. Locale strings were already written in sentence case, since CSS did the shouting.

## The profile header holds its name (2026-11-09)

Owner, on a ~1100 px desktop: the display name wrapped onto two lines and the action row was drawn over the second one. `ProfileHeader` (`lib/components/profile/ProfileHeader.svelte`) is now the header of `/profile/[id]` and `/profile` both: two siblings of a wrapping flex container, the identity (avatar, name, chips; `min-w-0`, basis 26 rem) and the action row (`shrink-0`). When both do not fit on one line the actions drop below at every width, and nothing in the header is positioned absolutely - the own profile's corner settings icon, which reserved `sm:pr-12` on the name, is now a "Parametres" button of the row. The row is 44 px targets: "Suivre"/"Abonne" (primary only while the reader does not follow, then "Message" is the one yellow button), the bell as an icon of its level (`AccountBell iconOnly`, the same Picker menu), and a "..." (`ProfileOverflowMenu`) holding report and block (block stays red). Chips are `whitespace-nowrap` and the row of chips wraps. Below `sm` the identity stays the centred column of 2026-09-14. Guards: `ProfileHeader.svelte.test.ts` (structure), `ProfileOverflowMenu.svelte.test.ts`, the icon-only case of `AccountBell.svelte.test.ts`.

## The PIN gate's banner takes the header's room (2026-11-13, roadmap D063)

On a 390x844 screen a refused PIN draws a three-line banner plus the recover link above the keypad,
and the `0` key fell below the fold of the scroll region (the unlock button is in the footer, outside
it). While a returning person's refusal is shown on the keypad, `PinModal` no longer draws the app mark
and the lead line (`data-pin-mark`, `data-pin-lead`; the title stays), so the banner's height is paid
by what the person no longer needs, and the keypad keeps its place. Under 700 px of height the keys
are 52 px (above the 44 px floor). Structure is pinned by `PinModal.exits.svelte.test.ts`; the drawn
position is owed an iPhone 12 reading with a refused PIN.

## The desktop top bar's right-hand controls share one box (2026-11-16)

Owner report: in the desktop `Navbar` the apps grid, the sign-out and the avatar sat at three heights and two sizes. Measured on the real classes at 1280px: the launcher and the sign-out were 38x38 `.ui-icon-button` boxes (glyphs 22 and 20px), but the avatar was a bare `tap-target` button around a 24px photo - an inline button wrapping an inline-flex span grows a line-box gap, so it measured 24x31 with its centre 3.5px above the row's (32 against 35.5).

All three are now `.ui-icon-button` (38px under a pointer, 44px on touch), the avatar is the 32px `md` step centred in its box (the same as `MobileHeader`'s), and the grid and the sign-out are both a 22px glyph at stroke 2.5. The connection ring stays a `box-shadow` on the photo's own span, so it cannot move the row. Measured after: three 38x38 boxes at 1280px and three 44x44 on touch, centres all 35.5, glyphs 22/22/32. `MobileHeader` already used this shape and has no sign-out. `headerControlRow.test.ts` holds the cause (shared box, one glyph size, no bare tap target on the avatar); a layout engine is not available to unit tests.

**A settings row pairing a long description with a control wider than a switch stacks on a phone (2026-11-16).** The Emojis row kept its text beside a fixed `w-44 shrink-0` two-segment control and the description wrapped to one to three words per line at 390 pt. Such a row is `flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4` with the control `w-full shrink-0 sm:w-<n>`, the Theme and video-autoplay rows' shape; a 48 px switch beside its text needs no stacking. Guard: `SettingsPreferencesSection.emojiStyle.svelte.test.ts`.

## A mention chip in the sender's own bubble took the bubble's fill as its text colour (2026-11-17)

Owner, Android dark mode: a mention in a message the user SENT read as a blank gap.
`MessageMentionChip` drew `text-accent-text`, the accent family for text on a NEUTRAL surface
(`#ffd45d` in dark), on the accent-filled own bubble: section 31 measured this family at 1.13:1 in
dark and 1.68:1 in light there. It is the hashtag defect of section 31 again, in the one inline
element that kept its own colour.

**THE FIX IS A VARIANT, NOT A GLOBAL CHANGE.** `isOwn` is threaded from `MessageBubble` through
`MessageTextBody` and `MessageMediaRenderer` (its `onAmber`: an own message whose bubble is
actually drawn) and `MessageInlineText` into the chip as `onOwnBubble`. Inside your own bubble the
chip names no colour and inherits `currentColor` (10.35:1 and 12.10:1), told apart by the `@` and
`font-semibold`, like a hashtag. On every other bubble it keeps `text-accent-text`.

**NO TINT, EITHER WAY.** `bg-accent/10` was written first and refused twice: it is invisible on the
accent-filled own bubble, and Tailwind emits a solid fallback (`bg-accent`) before the `color-mix()`
form under `@supports`, so on a WebView without `color-mix` an INCOMING dark bubble would show the
accent text on a solid accent pill, yellow on yellow again (about 1.13:1). Pinned by
`MessageMentionChip.svelte.test.ts` (own has no accent text class, incoming keeps it, neither has a
`bg-accent` class) and `MessageInlineText.svelte.test.ts` (the flag is forwarded).

## 15. The back arrow and the desktop grid (owner, 2026-12-08)

Decided after the owner reviewed every screen on web, Android and iOS
([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)).

### Back: one arrow, no text, the title beside it

- **A single arrow at the top left, no text, the page title beside it, everywhere** (web phone, web
  desktop, Android, iOS). Lucide `ArrowLeft` at 20px, in a ghost icon `Button` (40px, the row height,
  [controls](controls.md)), with an accessible label from Paraglide (`common_back`, or `common_back_to`
  naming the parent). The system back gesture or button does the same thing. On native the navigation
  bar is OPAQUE, not a floating pill.
- **ONE component draws the arrow: `layout/BackArrow.svelte`**, placed by `layout/PageHeader.svelte` (and by the search page, whose header is a field, not a title) (`backHref` is the explicit parent route the
  page passes). The arrow is a link carrying `data-back-link`: `navigation/backToOrigin.ts` makes it a
  history step only when the app itself navigated here from another section, and leaves it as the
  explicit parent link on a cold open, a shared link or a reload. Deterministic, never a guess.
- **A step back inside one surface is the same arrow**: `BackArrow` without `href` and with `onclick` (a
  `data-step-back` button), for the chat pane, the CanaReels sheets, the full-screen viewer, a wizard's
  detail step and the minesweeper panels; `variant="bare"` plus the caller's `class` for a control floating
  over media or native glass (the chat header's `nativeGlassPiece` attaches to it), `glyph` for a control
  that still behaves as the way back with another picture (the minesweeper's close `X`). `navigation/Breadcrumb.svelte`
  is the one path component (every crumb a link) and its arrow is a `BackArrow`.
- **A control that goes somewhere and is not a way BACK does not say `back`**: a terminal state's call to action
  ("Retour aux formulaires" after a payment) is `form_success_open_forms`, a dialog's previous step is
  `..._previous_step`. The message key is the declaration the guard reads.
- **Refused, absolutely (no list), by `lib/styles/backPatternGuard.test.ts`**: a "Retour aux ..." or "Retour" text
  link, a hand-drawn path, a hand-drawn left arrow beside a back label, a `data-back-link` written by hand. The only
  files exempt are `BackArrow`, `PageHeader` and `Breadcrumb`.

### The desktop grid

- **Navigation on the left and ONE centred content column of limited width**, Facebook-style, with ONE
  width rule per page type (`layout/pageWidth.ts`, drawn by `PageContainer`):
  `reading` 680px for prose pages (the feed, a post, settings, a profile), `tool` for forms and
  editors, `grid` for tables, the calendar and card grids.
- **A list and its detail side by side** where the page has both: `layout/MasterDetail.svelte`, over `PageContainer` width `grid`
  (a 20rem master, the detail at the reading measure, one or the other below `lg` chosen by the ROUTE, never by a width read in
  script). **Settings uses it** ([batch](../decisions/2026-12-17/ui-layout-batch.md)); the directory, forms and shop are left, [entry](../backlog.d/ui-layout-shell-empty-state-back-pattern-and-copy.md#p2---dark-mode-and-the-desktop-grid-the-readings-that-are-left).
- **The button corner stays 8px** (owner, 2026-12-08, confirming 2026-11-07): `rounded-lg`, the
  `--radius-lg` step. 999px is for chips, filters and badges only.

## 30. One-line text fades, it is never cut with an ellipsis

Owner, 2026-12-10 ([decision](../decisions/2026-12-10/one-line-text-fades-never-an-ellipsis.md)). A
line that does not fit on ONE line fades out over its last `2em`; **no `text-overflow: ellipsis`, no
`truncate`, in the main lists**. Multi-line clamps (`line-clamp-2`) stay as they are, and the
message search-hit rows are outside this change.

**The utility is `.text-fade` in `app.css`, one copy.** It sets `overflow: hidden`,
`white-space: nowrap` and a mask gradient. **The fade shows only when the text overflows**, with no
script: `overflow: hidden` makes the box a scroll container, a `scroll(self inline)` timeline is
INACTIVE while nothing overflows (so the animation carrying the mask does not apply) and becomes
active as soon as the content is wider (Chrome 115+, Safari 26). A short name therefore never
fades. Where scroll-driven animations are missing (Firefox today) the mask is always on: a text
ends well before the last `2em` unless it nearly fills the line, so only that rare case is softened,
and the failure is cosmetic, not a cut. `:dir(rtl)` flips the gradient. The box needs `min-w-0`
when it is a flex child.

**Search placeholders are short** (`chat_list_search_placeholder` is "Rechercher" / "Search", the
mail one "Rechercher un mail"): the cut the owner saw was on a DESKTOP, in the Discussions sidebar,
which is `md:w-80` = 320 px wide at every window width (1280 and 1920 alike), so the field is about
240 px, and about 190 px of text once the magnifier inset is taken (the same budget as a 360 px
phone). The field's type is `text-base` (16 px, the field's own, not the sidebar's 15 px body), left
as it is: the text was the problem, not the size. Shorten the text before shrinking the type; if a size must drop,
use a `--text-*` step. `textFade.test.ts` holds the utility, its users and the placeholder lengths.

**The last two ellipses (2026-12-11).** The revealed author line (`RevealedAuthorLine.svelte`) uses
`.text-fade`. The iOS conversation pill's title is drawn by the native button: `titleLineBreakMode`
is `.byClipping` and `CanariButton.layoutSubviews` (system-components patch, `ButtonComponent.swift`)
puts a `CAGradientLayer` mask on the title's label, over its last `2em`, only when the measured text
is wider than the label, mirrored for right-to-left. Every layout pass decides it from the measure,
so no timer. NOT YET READ ON A DEVICE: the label is found by walking the subviews, which the
configuration API does not expose. The "Ajouter un commentaire..." placeholder is not a name and stays.

## The mail composer follows Gmail Android's compose screen (owner, 2026-12-14)

Gmail is the design reference for the mail composer. What we copy: an icon-only top bar (close,
attach, send in the accent colour); the rows "De", "A", "Cc", "Cci" and "Objet" all `min-h-12`
(3rem, 48px) with a small muted label on the left, the value after it and ONE divider colour
(`border-cn-border`); a chevron at the right end of the "A" row that reveals Cc and Cci (no row of
its own); the recipient input shares the chips' line (chips are capped at `max-w-32`, the input at
least `min-w-20`) so a row holding one chip keeps the standard height. The format bar is ONE compact
row of icon buttons, the typeface being an icon (`Type`) that opens a menu. It stays always visible:
showing it only while the body is focused would blur the textarea on every tap. The font hint
("most mail clients do not load web fonts") is removed entirely, the owner wants a plain choice of
font and nothing else (`mail_compose_font_hint` deleted).

## Mail thread view (owner, 2026-12-14)

Reference: **Gmail Android's conversation view**. Every message of a thread, folded or open, sits on
ONE grid: the same outer inset (the reader's `px-4`), the same 40 px avatar at the same x, then the
name column. Messages are separated by thin `divide-y` dividers, never a card on one and a bare row
on the next. The open message's body and its "..." quote pill start at the INSET (under the avatar; in `theme` mode the text itself is at the inset, while the forced-light HTML panel has its EDGE there and its text 12 px further in, `mailHtml.ts` body `padding:12px`),
not under the name. `MailThread.svelte` draws the avatar from one `AVATAR_CLASS`; `mailPanelGutters.test.ts`
holds the contract. Before: the folded row was a card inset by `px-3` with a 32 px avatar, the open one
a bare 40 px row.
