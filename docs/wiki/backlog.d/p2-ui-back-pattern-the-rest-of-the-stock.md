## P2 - One back pattern: migrate the remaining hand-made backs

target: 1.10.0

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

Two cases need the owner's reading before they change: the chat header and the reels sheets (a full
screen with its own chrome, not a page: probably a variant of the header, not the page header), and the
breadcrumb path of the association hubs ([section-navigation](../frontend/section-navigation.md) decided
"every crumb a link" before this decision; the arrow now replaces the path text). Each pull request
lowers the ratchet with `CANARI_RATCHET_WRITE=1`. On native, the bar is OPAQUE, not a floating pill.
Done when the ratchet is empty: delete `backPatternRatchet.json` and make the guard absolute.
