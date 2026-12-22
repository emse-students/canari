## P2 - UI homogeneity: desktop shell, back pattern, dark mode and the tu voice (what is left)

target: 1.12.2

_Consolidated by chantier (owner decision, 14 December 2026). 2026-12-17: a batch built the settings master-detail, the
muted-text and contrast guards, the tu guard and the first back migrations; 2026-12-22: the one back arrow (`BackArrow`, link or step button) and the one empty state are
migrated everywhere and their guards are absolute, no ratchet (`backPatternGuard.test.ts`, `emptyStateGuard.test.ts`). What follows is only what is left; the decisions are in
[the batch page](../decisions/2026-12-17/ui-layout-batch.md)._

### P2 - A dedicated dark-mode pass: contrast, shadows, glass

The tokens are held in both themes (`darkContrast.test.ts`) and a faded muted text element is refused
(`mutedTextOpacity.test.ts`). Left: the 14 allowlisted faded elements in the forms, admin and mail files of the pull requests in
flight (delete each line of the allowlist as its file is migrated); every placeholder in LIGHT is 2.4:1 (all fade to 50-60%:
the owner picks a strength, then `darkContrast.test.ts` stops skipping light); the owner's before and after screenshots of the
dashboard hubs and the Mail compose and search fields (the Mail fields are in the mail pull request).

### P2 - One desktop grid: navigation on the left, a centred column of limited width

`layout/MasterDetail.svelte` exists and the settings use it. Left: the directory, forms and shop onto it (each needs a decision
on a route-driven detail, the directory opening a contact card today), read at 1280 and 1920 px before and after. The guard
refusing a hand-drawn page column is `layout/pageColumn.test.ts` (absolute).

### P3 - the app says "tu" everywhere

The French file is converted and guarded (`frenchVoice.test.ts`, no count exemption). Left: the native strings (Android
`strings.xml`, the iOS strings, `push_text.rs`) still say "vous" and are verified by compiling. The legal texts, the privacy
policy and the store texts keep their own voice for good (owner, 2026-12-17).
