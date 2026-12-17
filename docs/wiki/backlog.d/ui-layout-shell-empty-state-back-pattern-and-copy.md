## P2 - UI homogeneity: desktop shell, back pattern, dark mode and the tu voice (what is left)

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026). 2026-12-17: a batch built the settings master-detail, the
muted-text and contrast guards, the tu guard and the first back migrations; the one empty state is built too (guard
`emptyStateGuard.test.ts`). What follows is only what is left; the decisions are in
[the batch page](../decisions/2026-12-17/ui-layout-batch.md)._

### P2 - A dedicated dark-mode pass: contrast, shadows, glass

The tokens are held in both themes (`darkContrast.test.ts`) and a faded muted text element is refused
(`mutedTextOpacity.test.ts`). Left: the 15 allowlisted faded elements in the forms, admin and mail files of the pull requests in
flight (delete each line of the allowlist as its file is migrated); every placeholder in LIGHT is 2.4:1 (all fade to 50-60%:
the owner picks a strength, then `darkContrast.test.ts` stops skipping light); the owner's before and after screenshots of the
dashboard hubs and the Mail compose and search fields (the Mail fields are in the mail pull request).

### P2 - One back pattern: migrate the remaining hand-made backs

Run `bun x vitest run src/lib/styles/backPatternGuard.test.ts`; `backPatternRatchet.json` lists the rest. Each is waiting on an
owner reading or on a pull request in flight: the breadcrumb hubs (association and list edit pages, `AssociationDetailView`,
`Breadcrumb.svelte` itself: "every crumb a link" against "a single arrow"); the call-to-action texts of terminal states
(`c/join`, `g/join`, `lives/[liveId]`, `RefundDialog`, `LiveViewer`, the forms success and cancel pages, `+error`, the space
page's "unavailable" button): the arrow, or the one button of an `EmptyState`; the chat header and the reel sheets (a full screen
with its own chrome: probably a header variant); the wizard step buttons (`SpaceWizard`, `AddQuestionWizard`) that the guard
takes for page backs (a step back is not one: either teach the scanner or move them to `Button`); the Minesweeper mode modal and
lesson runner; `FullScreenViewer`; the admin pages (#5001), the mail action bar (#5006), the chat area (#5007) and the form page
(#5002). Done when the ratchet is empty: delete `backPatternRatchet.json` and make the guard absolute.

### P2 - One desktop grid: navigation on the left, a centred column of limited width

`layout/MasterDetail.svelte` exists and the settings use it. Left: the directory, forms and shop onto it (each needs a decision
on a route-driven detail, the directory opening a contact card today), read at 1280 and 1920 px before and after. The guard
refusing a hand-drawn page column is `layout/pageColumn.test.ts` (absolute).

### P2 - One empty state, with its own icons for payment success and cancel

Whatever `emptyStateRatchet.json` still lists (`bun x vitest run src/lib/styles/emptyStateGuard.test.ts`): migrate each file with
`CANARI_RATCHET_WRITE=1` lowering the list. Done when the list is empty: delete the ratchet file and make the guard absolute.

### P2 - Native "Nouvelle discussion" opens in a real sheet, with a handle and swipe-down to close

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)). On the
native apps "Nouvelle discussion" opens as a full page that cannot be dismissed like the other sheets. It must open in the same
sheet as the other bottom sheets (a handle, a swipe down to close, the overlay history entry so the system back closes it first,
[section-navigation](../frontend/section-navigation.md) lists the overlay rule). Reuse the existing sheet component, do not draw a
second; read it on the Mi 9T and the iPhone, with the keyboard open. A test asserts the sheet closes on the handle gesture and on
the system back.

### P3 - the app says "tu" everywhere

`frenchVoice.test.ts` holds the conversion and lists what is left, by exact count: `form_` (101 strings, with the forms
pull request #5002), `mail_` (2, #5006), `admin_` (5, #5001). Left outside the guard: the native strings (Android `strings.xml`,
the iOS strings, `push_text.rs`) still say "vous" and are verified by compiling. The legal texts, the privacy policy and the
store texts keep their own voice for good (owner, 2026-12-17).
