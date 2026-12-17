# Controls - one height, one edge, three components

**Why this page exists.** The owner, 2026-11-07: *"(Re)etablir certaines conventions graphiques: les
boutons ne sont pas alignes, ont des hauteurs differentes et des styles differents. Il faudrait
rendre toute l'application homogene et coherente."* The screenshot was an admin row (the
dependencies panel) holding a select with a light grey edge, a yellow filled "Enregistrer" and an
"Annuler" with a thick black edge: three controls, three heights, three styles. Nothing was wrong at
any one site; 285 files had each drawn their own. The convention below is what replaces that, and
`frontend/src/lib/styles/controlsGuard.test.ts` is what keeps it.

## The decisions (owner, 2026-11-07)

1. **One height for every control in a row: 40 px (`2.5rem`), desktop and phone.** A `compact` size
   (32 px, `2rem`) exists for a dense toolbar or grid only (a price grid, a criterion editor, a
   space list, a promo picker) - it is not the way to make a form fit, and a field `Picker` or
   `Input` in an ordinary form is never `density="compact"`: it would sit 32 px next to 40 px
   fields.
2. **The secondary button is the thin grey edge of a field, on a neutral fill.** The yellow fill is
   reserved for the primary action of a surface.
3. **Enforcement is mandatory components plus a test**, not a style guide: one Button, one text
   Field, one Select, and a test that fails CI when a screen draws one by hand.

## The tokens (`src/app.css`)

| Token | Value | Meaning |
| --- | --- | --- |
| `--control-height` | `2.5rem` | the row height |
| `--control-height-compact` | `2rem` | dense toolbars only |
| `--control-padding-x` / `-compact` | `1rem` / `0.75rem` | side padding |
| `--control-border-width` | `1px` | thin |
| `--control-border-color` | `var(--cn-border)` | the field edge, also the secondary button's |
| `--control-radius` | `var(--radius-lg)` | the existing 8px card/button step; no new corner |
| `--red-solid` | `#c42b2b` | the FILL of a danger button: white on it is 6:1 (`red-err` is a text/edge red, 3.9:1 under white and 2.8:1 in dark, under AA) |

The height is a **`min-height`**, never a fixed `height`: the Android WebView's text zoom scales
fonts and not lengths (`textZoom.ts`, `textZoomBoxes.test.ts`), so a fixed box clips a label at 200 %.
`Button` lets a label wrap (no `whitespace-nowrap`), which keeps a `w-full` French label inside a
modal at 411 px. A footer button that was taller before (the PIN modals, tight at the largest text
size on the iPhone 12) keeps its old height with a `min-h-*` utility.

An invalid field has a red halo, at rest and on focus, as well as the red edge: a 1 px red line alone
reads as decoration.

### No focus highlight on a text field (owner, 2026-12-09)

A focused text-entry field looks like the resting one: no yellow border, glow, ring or fill ("le regard
est deja la, pas besoin de le souligner"); the caret is the signal. It is done at the source:
`controlClass` (Input, Select) and `.ui-textarea` carry no focus style, `app.css` ends with one
transparent-outline rule for text inputs, and the hand-styled fields lost their `focus:` classes. The
invalid halo is the one exception and is the same at rest and on focus. `focus-visible` rings stay on
buttons, links, tabs and toggles. `contenteditable` editors (`MentionComposerInput`, behind
`MarkdownComposerField`) carry only `outline-none`, and a caller's `editorClass` is a field class too.

Guard: `ui/noFieldFocusHighlight.test.ts` reads Tailwind variants token by token (`focus:`,
`focus-visible:`, `focus-within:`, `group-focus:`, `peer-focus:`, `has-[:focus]:`, `[&:focus]:`,
`[&_input]:focus:` on a wrapper) on every `<input>`, `<textarea>`, `Input`, `Textarea`,
`contenteditable` and `editorClass`/`inputClass` tag (a literal `type` of checkbox, radio, range,
color, file, button, submit, reset or image is not a text field; a dynamic `type={}` is). It follows
a class constant or helper those tags use, in the same file or exported from another `.ts` or
`.svelte`, and reads every `<style>` block and stylesheet for a `:focus` rule that paints. The
helpers are self-tested on synthetic sources.

They are read by ONE class, `.ui-control` (with `--compact` and `--icon`), in the components layer
of `app.css`. It carries geometry only; colour and type belong to each component. A call-site
utility (`w-full`, `px-8`) still wins over it, but a call site should never spell a height, a
padding or a corner on a control: that is the drift this page exists to stop.

## The three components (`src/lib/components/ui/`)

- **`Button.svelte`** - variants `primary` (yellow, the surface's one action), `secondary` (grey
  edge, neutral fill: cancel, back, "Modifier"), `ghost` (no fill, no edge), `danger-outline` (red text and a thin red edge on the neutral fill: a
  destructive action on a list row or a panel - delete, leave, revoke, mute, reject - which reads as
  destructive without outshouting the primary) and `danger` (SOLID red, kept for the final confirm
  INSIDE a confirmation; one solid red per view at most); and two box-less ones: `link` (accent text
  inside a line) and `bare` (a whole surface that is one tap and has no address, the PDF row of an
  attachment card: no `.ui-control`, no colour, a focus ring, the call site giving only its layout -
  so no call site ever cancels the control box with overrides);
  sizes `default` and `compact`; `icon` (a square the height of the row, needs an `aria-label`);
  `loading` (spinner, inert) and `disabled`; `href` (renders an anchor in the same box). `bind:el` hands back the rendered element (also on `Input`), for a popover anchor or a focus call; a hand-written `use:` action on a control becomes `{@attach fromAction(action, () => params)}`. The old
  `outline` variant (a 2 px black edge, the one in the screenshot) is gone: its three users are
  `secondary`.
- **`Input.svelte`** - THE text field (there is no separate `Field`; a parallel one would be the
  drift again). `density="compact"` for the dense case, `quiet` for a flat line in a hairline-separated form (the mail composer).
  **An icon or a button INSIDE the field goes through its `leading` / `trailing` snippets, never an
  `absolute` sibling** (1.10.3-alpha.5: the share sheet's magnifier vanished, because `Input` wraps its
  `<input>` in its own `relative` div, which paints later than a positioned sibling and covers it).
  The slots live in that wrapper, centre their content 22 px from the left / right end whatever its
  width, reserve the padding (`pl-11` / `pr-11`), and `leading` takes no tap. `trailing` with `reveal` is refused (the
  slot is not drawn, a warning is logged). `inputSiblingGuard.test.ts` fails on any element wearing `absolute` beside a `<Input`;
  converted in the sweep: `PostShareSheet`, `ConversationPickList`, `directory/+page`, `SearchRow`.
- **`Select.svelte`** - a labelled `Picker` (the app's own sheet/popover, never the system's
  native select on Android). `Picker variant="field"` is the same box when no label is wanted.
  `Picker`'s field density now defaults to `default` (it used to default to compact, a 38 px box
  beside a 50 px input).

`controlClasses.ts` (`controlClass()`) is the class string `Input` and `Picker` wear and the few
call sites that still draw a raw `<input>` wear until they are migrated; it now builds on
`.ui-control`, so the field edge went from 2 px to 1 px everywhere in one edit.

## The guard (`controlsGuard.test.ts`, `rawControls.ts`)

It counts `<button>`, `<select>` and text-like `<input>` (no type, a dynamic type, or text / email /
password / search / tel / url / number) in every `.svelte` file outside `src/lib/components/ui/`.
Checkboxes, radios, files, ranges, colours and the date family are never counted.

`rawControlsRatchet.json` is a **ratchet**: per file, how many of each kind it may still contain.

- A file not in the list can never gain one; a new screen uses the components or CI fails. Adding a
  file to the list is refused by the regeneration command.
- A listed file may not exceed its numbers, and may not be BELOW them without the list being
  lowered, so progress is recorded and cannot be undone silently.
- What it counts besides `<button>`: `<input type="submit|button|reset|image">`,
  `<svelte:element this="button">`, and a `<button` written inside a string of a `.ts` / `.js`
  file.
  Widening the scan re-measured the baseline once: `ChatArea.svelte` 11 to 13 (two buttons the old
  scan could not see), nothing else moved.
- **Compared with the base.** The test cannot see `main`, so `.github/scripts/ratchet-not-raised.mjs`
  does: it fails when any count in the JSON is higher than on the base commit, or an entry is new.
  CI runs it in the `test-ci-scripts` job against `HEAD^1`; locally
  `bun .github/scripts/ratchet-not-raised.mjs` compares with `git merge-base HEAD origin/main`.
  Its logic is tested by `.github/scripts/tests/ratchet-not-raised.test.mjs` (`make test-ci-scripts`).
  No new workflow. A diff touching the JSON must still only lower numbers.
- Lowering: `CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` (from
  `frontend/`). It refuses a number that went up and an entry that is new.

It runs inside `bun run test` / `make test-frontend`. No workflow was added for it.

## One empty state (`shared/EmptyState.svelte`, `emptyStateGuard.test.ts`)

A list or a page with nothing to show is ONE component: an icon, a title, one line and an optional action (a
`ui/Button` passed as the children). `tone` picks the disc behind the glyph: `default` (the faint large icon of a
blank pane), `success` (a check on the green token), `cancelled` (a neutral ban) and `error` (the red cross),
so a cancelled payment never wears the 404's cross. `layout="fill"` centres in the room given, `inline` is the block
inside a card or a list; `titleLevel="p"` is the one-line block, `announce` makes the text a polite status region
for an answer that replaces a spinner (the payment return pages). `emptyBlock.ts` counts a hand-drawn block (a
centred padded tag showing an empty-ish message, or a centred dashed card) and `emptyStateRatchet.json` lists what
is left; lower it with `CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/emptyStateGuard.test.ts`.

## The inventory the day it began (2026-11-07, `main` at `1.6.7-alpha.1`)

| | Before this change | After the foundation PR |
| --- | --- | --- |
| Files with at least one raw control | 285 | 276 |
| `<button>` | 926 | 907 |
| `<select>` | 7 | 7 |
| text `<input>` | 105 | 104 |
| **All** | **1038** | **1018** |

Batch 2 (24 files, a codemod for the text buttons: yellow fill, red fill, bordered or neutral-fill,
plain text; not a list row, a tab or a chip): 276 files / 1020 controls (after the wider scan)
became 271 files / 877. The codemod DID convert four vertical icon-over-label tiles
(`MessageMobileActions`) into horizontal buttons, which was wrong and was reverted: **a tile is not
a text button either**, it stays raw until it has a component of its own. It also flattened red
buttons to `secondary`; they are `danger-outline` now, and a yellow Validate / Approve repeated on
list rows, like twin export buttons, is `secondary` (one primary per view). The current number is
always the sum of `rawControlsRatchet.json`.

Of the 926 buttons, by their classes (heuristic, one bucket each): 132 are `ui-icon-button` (the
44 px / 38 px square of the headers and overlays - these keep working and are migrated to
`Button icon` last, since the owner's 40 px replaces both sizes), 84 a hand-drawn yellow fill, 57 a
bordered text button, 55 padded in some other way, 27 red, 74 icon-only without that class and 497
"other" (list rows, tabs, chips, links that happen to be buttons - these need a human decision per
file, not a codemod). Before this change `Button` had 21 call sites in 14 files, four variants of
which `outline` carried a 2 px black edge.

Existing components, found before writing any: `ui/Button`, `ui/Input`, `ui/Select`, `ui/Picker`,
`ui/Textarea`, `ui/Toggle`, `ui/SegmentedControl`, `ui/DateTimeField`, `ui/CheckboxGroup`,
`ui/MenuList`, and the `.ui-icon-button` class in `app.css`. Nothing new was built in parallel.

## Migrating a file

1. A text button becomes `<Button variant="...">`: yellow fill is `primary` (one per view),
   a red button on a row or a panel is `danger-outline`, solid red `danger` only for the confirm
   inside a confirmation, a border or a neutral fill is `secondary`, text only is `ghost`. Drop every height, padding, font
   and corner utility; keep layout (`w-full`, `shrink-0`, margins).
2. A list row, a tab, a chip or a vertical icon-over-label tile is not a button in this sense: leave it, and it stays counted until a
   later change gives it a component of its own.
3. A raw text field becomes `Input` (its `class` lands on the wrapper, everything else on the
   `<input>`); a raw select becomes `Select`.
4. Lower the ratchet (command above), and look at the screen at 411 px: a row that relied on a
   smaller hand-made button may wrap now.

## What is deliberately not here

- Textareas keep their own component; they have no row height.
- The `.ui-icon-button` header chrome keeps its 44 / 38 px until its migration; touch targets are
  governed by `touchTargets.test.ts`, which this page does not replace.
- Switches and checkboxes are not controls in the sense of the three decisions.

## The stock is drained to zero for 1.10.2 (owner, 2026-12-08, retargeted 2026-12-12)

The ratchet above stops growth and nothing else: between 2026-11-07 and 2026-12-08 it moved from 263
files and 833 raw controls to 251 and 787, because no one had planned to empty it. The owner confirmed
the three decisions of 2026-11-07 (and the 8px corner) and chose to **drain the stock to ZERO
before 1.10.0** (it shipped without it; now 1.10.2), one pull request per zone, ending with the deletion of `rawControlsRatchet.json` so the guard
becomes absolute ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)). The zones,
with their files and counts:

1. [posts and channels](../backlog.d/ui-raw-controls-drain-to-zero.md)
2. associations, institutions, shop (drained 2026-12-17)
3. chat and sidebar (drained 2026-12-17)
4. messages, live, notifications (drained 2026-12-17)
5. [forms and pricing](../backlog.d/ui-raw-controls-drain-to-zero.md#p2---controls-drain-58-forms-and-pricing-100-raw-controls-19-files)
6. [bookings and reels](../backlog.d/ui-raw-controls-drain-to-zero.md#p2---controls-drain-68-bookings-and-reels-95-raw-controls-35-files)
7. [administration, settings, moderation](../backlog.d/ui-raw-controls-drain-to-zero.md#p2---controls-drain-78-administration-settings-moderation-98-raw-controls-30-files)
8. [shared, profile, calendar, auth and the long tail](../backlog.d/ui-raw-controls-drain-to-zero.md#p2---controls-drain-88-shared-profile-calendar-auth-and-the-long-tail-123-raw-controls-50-files)
9. [the ratchet reaches zero](../backlog.d/ui-raw-controls-drain-to-zero.md#p2---the-raw-controls-ratchet-reaches-zero-and-its-file-is-deleted-the-guard-becoming-absolute)

Pills (999px) are for chips, filters and badges only, never for a button. The same mechanism (a
mandatory component, a test, its own ratchet, its own drain entries) now covers the back arrow
(`layout/PageHeader.svelte`, `backPatternGuard.test.ts`), then the empty state, the desktop page layout
and the legal-page shell.

## The quiet field's contrast (2026-12-08)

The quiet `Input` has no box, so its placeholder and the hairline under it are the whole field. Measured
from the real tokens of `app.css` (WCAG relative luminance, on `--cn-surface`; asserted by
`components/ui/quietContrast.test.ts`, which reads both themes from the file):

| What | Before | After | Bar |
| --- | --- | --- | --- |
| Typed text (`--text-main`) | 20.38 light, 15.00 dark | unchanged | 4.5 |
| Placeholder | `--text-muted` at 60%: 2.49 light, 3.94 dark (both FAIL) | `--text-muted` alone: 5.60 light, 8.91 dark | 4.5 |
| Field hairline | `--cn-border` (10%): 1.25 light, 1.31 dark (FAIL) | new `--cn-border-field`: 3.36 light (45% black), 3.21 dark (35% white) | 3 (1.4.11) |

`--cn-border` stays for cards and dividers (it feeds hundreds of sites and must stay discreet);
`border-cn-border-field` is for a line that is a field's only affordance. The quiet control is used by
the mail composer and its recipient field only (the other `quiet` props in the tree belong to the video
sound button, a different component), so no other screen changes. Not yet taken: dark screenshots of the
composer at 390 and 1280 px, before and after (no mailbox is reachable from the worktree); owed as a reading.
