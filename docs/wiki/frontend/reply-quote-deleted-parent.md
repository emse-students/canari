# A reply's quote follows its parent's current state

Charter [principle 1](../../principes.md) (your messages are yours): a message deleted for everyone must
not linger in a quote. A reply stores a snapshot of its parent's preview; the snapshot is NEVER rewritten.
The display asks "is the parent deleted now?" instead, and shows a neutral placeholder
(`msg_quote_deleted`, "Message deleted") in place of the text, the GIF or the thumbnail.

## Where the answer comes from

`utils/chat/deletedQuoteParents.svelte.ts` (`isQuoteParentDeleted`), in order:

1. the parent row, when the thread holds it (`isDeleted`): live, and after a reload of a loaded parent;
2. a reactive set keyed by conversation and PARENT ID (`markQuoteParentDeleted`), fed by every deletion
   that reaches this device - `applyDeletion` in `systemMessageHandler.ts` (a remote deletion, whether
   the row is shown or only stored) and the local delete in `useMessaging`. Being keyed by id, it works
   for a parent the thread never paged to;
3. the store, for an unheld parent on reload: `ChatMessageGroups` collects the quoted ids it does not
   hold and calls `resolveDeletedQuoteParents` once per parent; the chat page registers the lookup
   (`setDeletedParentLookup`, `getMessagesByIds`, tombstone = `isDeleted`). This also covers a deletion
   learned late through a bundle or the archive, which writes the tombstone into the stored row.

The flag travels `ChatMessageGroups` -> `MessageBubble` (`replyToDeleted`) -> `MessageReplyQuote`
(`parentDeleted`). A deleted quote is always drawn as a text quote (no picture treatment).

## Decisions

- A reply to a reply: deleting B changes only the quotes OF B; B's own quote of A is untouched.
- A deletion kept as a pending mutation because its target is neither held nor stored is not marked: it
  is not yet authorised against the author. It marks when the body arrives and the deletion settles
  (the stored row then reads as a tombstone for the lookup).
- Tapping a deleted quote still jumps to the parent's tombstone when it is loaded.

## Tests

`deletedQuoteParents.svelte.test.ts`, `ChatMessageGroups.deletedQuote.svelte.test.ts` (live, parent not
loaded, reload, reply to a reply), `MessageReplyQuote.svelte.test.ts`,
`systemMessageHandler.deletionReach.test.ts`.
