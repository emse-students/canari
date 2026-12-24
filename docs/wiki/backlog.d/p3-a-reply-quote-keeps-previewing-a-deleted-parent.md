## P3 - A reply quote keeps previewing the parent after it was deleted

target: 1.12.4

A reply carries a snapshot of its parent's preview (`MessageReplyQuote`, `shortenReplyPreview`). Nothing in
`frontend/src/lib` rewrites that snapshot when the parent is deleted, so the quote still shows the deleted
text and jumping to it lands on the tombstone (read 2026-12-24, moved from the condensed
[cross-client-campaign](../cross-client-campaign.md) page, where it was a row expected to fail).

**Done when:** a reply whose parent is deleted shows the "deleted message" wording instead of the old text
(on every device that holds the reply, including after a restart), a test proves it with a mutation, and the
cross-client row that captures it passes.

The sibling gap, `recordCallMissed` called with the local user id (CALL-18), is fixed: the call outcome text is
built per side by `buildCallOutcomeText(outcome, isCaller, ...)` in `frontend/src/lib/envelope.ts`.
