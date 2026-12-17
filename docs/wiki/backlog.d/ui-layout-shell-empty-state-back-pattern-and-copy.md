## P2 - UI homogeneity: desktop shell, empty state, back pattern, dark mode and the tu voice

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - A dedicated dark-mode pass: contrast, shadows, glass


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner decision 2026-12-09 ([decision](../decisions/2026-12-09/dark-mode-pass-in-1-10-0.md)): one
pass over dark mode in `1.10.0` covering contrast, shadows and glass, with before and after screenshots
shown to the owner. Measure contrast against the tokens of `app.css` first; any isolated dark-contrast
fix waits for and joins this pass.

Carried from the closed dark-mode contrast entry (owner items, to be part of this pass):

- the dashboard hub subtitles and the Mail compose and search fields are almost invisible in dark mode;
- add the contrast helper from [design-reference](../frontend/design-reference.md) and a test asserting AA 4.5:1 for text and 3:1 for a field edge against the dark tokens;
- check the other hubs (`SectionHub`) and `text-text-muted` on `cn-surface-alt`.

### P2 - One back pattern: migrate the remaining hand-made backs


The back arrow ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md), item 3) is built: `layout/PageHeader.svelte` draws a single arrow at
the top left, no text, with the title beside it, and `backPatternGuard.test.ts` refuses every other
way to go back, listing today's offenders in `backPatternRatchet.json` (the list only shrinks). The
foundation pull request migrated the settings and profile sub-pages, the principles page, the space
dashboard and the lesson page. What remains, run `bun x vitest run src/lib/styles/backPatternGuard.test.ts`
to see it: the `routes/` pages with a text back or a breadcrumb (the admin layout, the association and
list edit hubs, the space page and its edit page, the form page, the join pages, the live page, the
form success and cancel pages, the error page), then the components that draw their own arrow
(`LegalDocument`, the chat header and area, the reel sheets, the Minesweeper screens, the mail action
bar, the full-screen viewer, the carte editor), and `Breadcrumb.svelte` itself, deleted last.

_2026-12-17: the back texts left in the pages of the chat, association, live and join zones (`c/join`, `g/join`, `lives/[liveId]`, `RefundDialog`, `LiveViewer`, the forms success and cancel pages, `+error`) are the call to action of a terminal state ("back to the feed", "back to the form"), not a way back from a sub-page: whether the arrow replaces them or they stay as the one button of an `EmptyState` is the owner's choice, listed before any change._

Two cases need the owner's reading before they change: the chat header and the reels sheets (a full
screen with its own chrome, not a page: probably a variant of the header, not the page header), and the
breadcrumb path of the association hubs ([section-navigation](../frontend/section-navigation.md) decided
"every crumb a link" before this decision; the arrow now replaces the path text). Each pull request
lowers the ratchet with `CANARI_RATCHET_WRITE=1`. On native, the bar is OPAQUE, not a floating pill.
Done when the ratchet is empty: delete `backPatternRatchet.json` and make the guard absolute.

### P2 - One desktop grid: navigation on the left, a centred column of limited width


Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md), item 4), Facebook-style: navigation on
the left and a centred content column, ONE width rule per page type: about 680px for reading pages
(the feed, settings, a post), wider for tables and the calendar, and a list plus its detail side by
side where it fits (directory, settings, forms, shop). The three widths already exist
(`layout/pageWidth.ts`, `PageContainer.svelte`: reading, tool, grid; see
[design-reference](../frontend/design-reference.md#15-the-back-arrow-and-the-desktop-grid-owner-2026-12-08)); what is missing is
the master-detail shape and the proof that EVERY route uses one of them.

Build the master-detail shell (one component, over `PageContainer`), migrate the directory, settings,
forms and shop onto it, and add a guard (ratchet style, own file) refusing a route that draws its own
`max-w-*` page column instead of `PageContainer`. Read each route at 1280px and 1920px before and
after. Done when the guard's list is empty.

### P2 - One empty state, with its own icons for payment success and cancel


_2026-12-17: `shared/EmptyState.svelte` is the one component (tones `success`, `cancelled`, `error`, layouts `fill` and `inline`, an action slot, an optional status region) and `emptyStateGuard.test.ts` holds the ratchet (`emptyStateRatchet.json`). The 404 and error page, the payment success and cancel pages, the notification lists, the lists, institutions and associations pages and the one-line blocks of the chat, shop and association tabs use it; a cancelled payment no longer wears the red cross._

What remains is whatever `emptyStateRatchet.json` still lists (run `bun x vitest run src/lib/styles/emptyStateGuard.test.ts`): migrate each file with
`CANARI_RATCHET_WRITE=1` lowering the list. Done when the list is empty: delete the ratchet file and make the guard absolute.

### P2 - Native "Nouvelle discussion" opens in a real sheet, with a handle and swipe-down to close


Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)). On the native apps "Nouvelle
discussion" opens as a full page that cannot be dismissed like the other sheets. It must open in the
same sheet as the other bottom sheets (a handle, a swipe down to close, the overlay history entry so
the system back closes it first, [section-navigation](../frontend/section-navigation.md) lists the
overlay rule). Reuse the existing sheet component, do not draw a second; read it on the Mi 9T and the
iPhone, with the keyboard open. A test asserts the sheet closes on the handle gesture and on the
system back.

### P3 - the app says "tu" everywhere


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Canari's register is "tu", like the Mail screens, Sky, Le Cercle and MiConnect (lead decision,
2026-11-30, reversible; [mail-client-transport](../mail-client-transport.md#the-graphic-consistency-pass-2026-11-30-184)).
The Settings pages and the two dashboard summaries beside them are converted; about 550 older "vous"
strings remain (the profile page's own rows, the chat, the legal pages, the auth screens, the PIN
modal). Convert them with their tests, imperatives included ("Entrez" becomes "Entre"), and leave
the legal texts to a read by the owner if they are quoted anywhere.
