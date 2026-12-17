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
  Proof: `MasterDetail.svelte.test.ts`, `settingsShell.test.ts`.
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

434 strings of `messages/fr.json` converted (chat, calls, posts, profile, associations, bookings, shop, calendar, live,
moderation, guides, notifications, sidebar, offline notices). `styles/frenchVoice.test.ts` fails on a vous/votre/vos/veuillez in
any French value, except `legal_*` and `seo_legal*` (formal for good: legal texts, privacy policy, store texts, owner 2026-12-17)
and three families listed BY EXACT COUNT because their pull requests were in flight: `form_` (101), `mail_` (2), `admin_` (5).
Reciprocal sentences were reworded rather than left plural (a block between two people reads "ton compte et le sien"). **Left:**
the Android `strings.xml`, the iOS strings and `push_text.rs` (native, verified by compiling) still say vous.

## Back arrow: what moved, what waits

Moved onto `BackArrow`/`PageHeader`: the space page and its editor, the Minesweeper replay, the principes page. Not moved, and why
(each needs the owner, or belongs to a pull request in flight): the breadcrumb hubs, the terminal-state call-to-action texts, the
chat header and reel sheets (a full-screen chrome, not a page), wizard step buttons (`SpaceWizard`, `AddQuestionWizard`: a step
back, not a page back), the Minesweeper mode modal (a close and a leaderboard link carrying `data-back-link`), the full-screen
viewer (a close action, not a link), the admin, forms, mail and chat-area files.
