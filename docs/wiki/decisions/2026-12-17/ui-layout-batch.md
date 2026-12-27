# UI layout batch: settings master-detail, muted text never faded, the tu voice held (lead, 2026-12-17)

Charter: principle 6 (kindness: the app speaks to a person as "tu") and 7 (simplicity: one shell, one arrow, one voice).
All three choices are reversible; each is held by a test, so a reversal is a visible edit.

## The desktop shell: `layout/MasterDetail.svelte`

- **One component over `PageContainer`** (width `grid`): a master of 20rem at the left, the detail at the reading measure
  (`PAGE_WIDTHS.reading`, never a number written in the shell) beside it, the pair centred, the master pinned at
  `--page-column-top`. **Below `lg` it is the phone's page-by-page navigation, unchanged**: the master OR the detail, chosen by
  the ROUTE (`detailOpen`), never by a width read in script (no `matchMedia`, so a resize cannot desynchronise two trees) -
  [section-navigation](../../frontend/section-navigation.md) is untouched.
- **Settings is the first user**: the layout draws `SettingsHub` (the former index page) as the master beside every section and
  `principes`; `/settings` itself shows only a "pick a section" `EmptyState` on the detail side, which a phone never sees.
  Accessibility: one h1 at desktop width (the hub's heading is announced as a level 2 beside an open section, `PageHeader` `headingLevel`), `aria-current="page"` on the open row (`SectionHub`), focus moved to the detail's heading when a pick changes the open section (never on a first render), and no second landmark (the master is a plain block, the list inside carries the name). Proof: `MasterDetail.svelte.test.ts`, `settingsShell.test.ts`, `SectionNavigation.svelte.test.ts`.
- **Directory, forms and shop are not migrated in this batch** (settings was the shape that needed no new route: it already
  has a hub and one route per section). The directory opens a contact card rather than a route; forms and shop were not
  examined for a route-driven detail. Left in the backlog entry.
- The guard refusing a hand-drawn page column already exists (`layout/pageColumn.test.ts`, absolute, no list).

## Muted text is never faded further

`text-text-muted/50` on a TEXT element takes the faintest text token to about 2.3:1 (light) and 4.2:1 (dark): the "almost
invisible" subtitles and ids. `styles/mutedTextOpacity.test.ts` refuses it on a lowercase HTML tag, with an allowlist by file and
count (files of the forms, admin and mail pull requests, a decorative icon tile, the composer placeholder). `placeholder:` and
icon components are not matched. `styles/darkContrast.test.ts` (helpers in `styles/contrast.ts`, shared with `accentTokens.test.ts`)
holds the tokens in both themes: text 4.5:1 on every surface, a field edge 3:1, and in dark a 60% placeholder 3:1.
Two tokens were a hair under and moved: light `--text-muted` `#65686c` -> `#63666a` (4.48 -> 4.5+ on the input fill), dark
`--cn-border-field` alpha `.35` -> `.36` (2.998 -> 3.0 on true black). **Left, a design call:** every placeholder in the app fades
to 50-60%, which is 2.4:1 in LIGHT; the test skips light until the owner picks a placeholder strength.

## The tu voice

**Exception (owner, 2026-12-18):** the public forms an outside guest fills and the VSS reporting pages say **vous**. They are matched by key
family in `frenchVoice.test.ts` (`vss_*`, `form_guest_*`, and an explicit list in the test: the anonymous-form notice and #5025's file keys; organiser keys that merely mention a guest stay tu), so a new guest string
(file uploads included) is exempt and a member string is not. The sweep must never rewrite them: keep main's value on a merge.

**Shared components.** The fill components are shared with the member page, so the guest page calls `provideGuestVoice()`
(`lib/forms/guestVoice.ts`, a Svelte context) and each shared component picks its `form_guest_*` twin through `inGuestVoice()`;
the mappers (`formCodeMessage`, `formSubmitRefusalMessage`, `providerRefusalMessage`, `describeApiRefusal`,
`productGridRefusalMessage`, `missingAnswerMessage`, `navigateToPayerPage`) take a `guest` flag. A new string a guest can read needs
its `form_guest_<name>` twin; `guestVoice.svelte.test.ts` fails on a member key with a twin named in `routes/f/**`, on a tu in a key
those routes read, and on a tu in any `form_guest_*` key. The context itself is `utils/guestVoiceContext.ts` (so `ui/` reads it without importing `forms/`); the guest file hint has its twin
`form_guest_file_hint_fill`, and #5025's own `form_file_*_guest` keys are in the voice exemption's explicit list. **Left:** refusals a guest cannot reach (cotisation, shop, admin), which stay in tu.

Every French string of `messages/fr.json` outside `legal_*` and `seo_legal*` (the legal texts, the privacy policy and the store
texts keep their own formal voice for good, owner 2026-12-17) says tu: the pronouns, AND the second person plural verbs and
imperatives that carry no pronoun ("Réessayez", "choisissez-en"), plural variants included. `styles/frenchVoice.test.ts` walks every
string of a value (a plural variant hides in an array) and fails on a pronoun or on any -ez word, faites, dites, êtes, except an
explicit non-verb list (chez, assez, nez...) and a participle after ont / sont / sauvegardes. **No count-based exemption**: a family
left for later breaks when another pull request merges into the same file. Reciprocal sentences were reworded rather than left
plural. The conversion was done by a re-runnable script (rule table plus per-key overrides, read key by key), so a fresh merge of
main is converted by running it again. The native strings (Android `strings.xml`, the iOS and extension `fr.lproj` files, `push_text.rs`) were converted 2026-12-24 and are held by the same test (their own mention "Toi" replaces "Vous" as the self sender).

## Back arrow: what moved, what waits

Moved onto `BackArrow`/`PageHeader`: the space page and its editor, the Minesweeper replay, the principes page. Not moved, and why
(each needs the owner, or belongs to a pull request in flight): the breadcrumb hubs, the terminal-state call-to-action texts, the
chat header and reel sheets (a full-screen chrome, not a page), wizard step buttons (`SpaceWizard`, `AddQuestionWizard`: a step
back, not a page back), the Minesweeper mode modal (a close and a leaderboard link carrying `data-back-link`), the full-screen
viewer (a close action, not a link), the admin, forms, mail and chat-area files.

## 2026-12-24: the placeholder strength, and the desktop grid settled (lead, reversible)

- **One placeholder token.** `--text-placeholder` (`app.css`) is muted at 80%: 3.18:1 on the faintest field fill in light (it was
  2.3-2.4:1 at the 50-60% every field used), 5.2:1 in dark. `placeholder:text-text-placeholder` and the `::placeholder` rules read it;
  `darkContrast.test.ts` holds 3:1 in BOTH themes (the light skip is gone) and refuses a `placeholder:text-text-muted/NN` or a
  percentage mix in a `::placeholder` rule. A different strength is one number in one line. The faded-element allowlist of
  `mutedTextOpacity.test.ts` holds only the forms files of #5266 and one decorative case; the admin and mail files are already clean.
- **Directory, forms and shop stay as they are on the desktop (a decision, so the row closes).** The directory's contact card is a
  76-line modal with no address of its own: a route per person would be a new public page for no gain (the profile page already is
  that route), and a modal reads well at 1280 and 1920 px. The forms list opens a responses table (`tool` width, nothing to put in a
  detail pane) and the respondent page is a form, not a detail. The shop is a product grid, not a list with a detail. `MasterDetail`
  is for a list whose pick is a route, as in settings; the next list of that shape takes it. The 1280 and 1920 px reading of the
  placeholder change is the lead's, on the web build.
- **Charter** ([principes](../../../principes.md), 7 "Simple, leger, agreable"): one token and one guard instead of a strength per file; the borderless fields (`Input quiet`, the mail body) keep full muted, 4.5:1, pinned by `quietContrast.test.ts`. The danger-zone field uses `red-err` at full strength (3:1 or better).

## 2026-12-25: three more forms became phone pages (lead, reversible)

The owner's rule of 2026-12-24 (a form is full screen on a phone, never a card with visible edges) is carried by ONE component,
`Modal variant="form"` ([durable rules](../../durable-rules-ui-components-and-text.md)). A sweep of the 59 `Modal` call sites and the
`ModalOverlay` ones found three forms still drawn as a dialog or a hand-built sheet: the community poll composer (question, options,
deadline; it was a `ModalOverlay` with its own header and footer), the recurring-event occurrence editor (title, description, two
dates) and the republish dialog (a searchable list). They now pass `variant="form"` and put their buttons in the `footer` snippet;
the shape, the back arrow, Escape and the one history entry come from the shared component, nothing per call site.
`Modal.formCallSites.svelte.test.ts` pins the overlay class of the two that mount cheaply. Left as dialogs on purpose: a single
reason field (suspension, refusal, mute, report), a choice (avatar, share) and the people-list bottom sheets. The document manager's
three small `ModalOverlay` sheets (a file name, a password, a rename) are one-field flush bottom sheets and stay.

## 2026-12-25: the composer hint joined the token (lead, reversible)

The contenteditable composer cannot use `::placeholder`, so its hint is a span; it was the last text element faded by its own
`text-text-muted/60`. It now carries `text-text-placeholder` (the one 80% token), and its entry left the allowlist of
`mutedTextOpacity.test.ts`, which holds one decorative case. `MentionComposerInput.placeholder.svelte.test.ts` pins the class.
