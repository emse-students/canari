## P2 - UI homogeneity: desktop shell and the dark-mode placeholder strength (what is left)

target: 1.12.4

_Consolidated by chantier (owner decision, 14 December 2026). The settings master-detail, the muted-text, contrast and tu guards, the one back arrow, the one empty state, the native "tu" strings and the forms files' muted text are shipped (2026-12-24: the allowlist of faded elements is down to two decorative ones). What follows is only what is left; the decisions are in
[the batch page](../decisions/2026-12-17/ui-layout-batch.md)._

### P2 - One desktop grid: navigation on the left, a centred column of limited width

`layout/MasterDetail.svelte` exists and the settings use it. Left: the directory, forms and shop onto it (each needs a decision
on a route-driven detail, the directory opening a contact card today), read at 1280 and 1920 px before and after. The guard
refusing a hand-drawn page column is `layout/pageColumn.test.ts` (absolute).

### P2 - Dark mode: the placeholder strength

Every placeholder in LIGHT is 2.4:1 (all fade to 50-60%): the owner picks a strength, then `darkContrast.test.ts` stops skipping
light. The owner's before and after screenshots of the dashboard hubs and the Mail compose and search fields are also owed.
