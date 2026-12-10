## P2 - One empty state, with its own icons for payment success and cancel

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md), item 5). Today every list draws its
own "nothing here" block, and the payment success and cancel pages reuse the 404 page's red cross, so
a successful payment looks like an error.

Build ONE `ui/EmptyState.svelte` (an icon, a title, one line, an optional action that is a `ui/Button`)
with the success and cancel variants carrying their own glyphs (a check on the green token, a
neutral "cancelled" glyph, never the red cross), Paraglide strings, tokens only, `@lucide/svelte`.
Then migrate every hand-made empty block and the 404 and error pages onto it, and add the guard in the
ratchet style of `controlsGuard.test.ts` (own ratchet file, the list only shrinks, the file deleted at
zero) refusing a hand-drawn empty block outside the component. Pages to start from:
`routes/+error.svelte`, `routes/forms/success`, `routes/forms/cancel`, and the empty branches of
the feed, the notification list, the directory and the shop. Done when the guard's list is empty.
