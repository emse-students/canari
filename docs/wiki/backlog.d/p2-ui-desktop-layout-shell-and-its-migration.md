## P2 - One desktop grid: navigation on the left, a centred column of limited width

target: 1.10.0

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
