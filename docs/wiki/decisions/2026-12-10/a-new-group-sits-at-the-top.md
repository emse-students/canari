# A new group sits at the top of the list (owner, 2026-12-10: "Oui, il remonte en haut")

Refines the 2026-12-01 rule ([chat](../../frontend/modules/chat.md), "A row with no activity sorts after every row that has some"). Charter principle 1 (your messages are yours): the group you just made must be where you look.

- A group the account just CREATED, or this device was just ADMITTED to (Welcome), counts that instant as activity: it sits at the top like any messenger's, then orders by its messages.
- The fact is the one already recorded: the seed written at creation or admission (`lastMessageAt`, no notice ever advances it) while the server states nothing about the row, else `startedAt` (the server's creation time, the same on every device of the account). Nothing new is stored. `noticeOnlyCreation` in `utils/chat/conversations.ts`.
- Plain notices (rename, member added, device added) are still not activity, and such a row's key is its creation instant, never the server floor (which counts an invitation frame).
- A row with no creation instant at all (an unrestored stub with no seed) stays in the lower tier.

Also checked, not a defect: the chat list filter matches a group by the name the reader sees (the locally applied sealed name), the same resolver as the row; pinned by `search/discussionsSealedName.test.ts`.

## System lines are never message hits (owner, 2026-12-10)

The Discussions list search read "Jolan a ajoute un appareil" lines as hits: the index (`indexableText`) drops the `system` sender since #4702, the one source of message hits in the list and the universal search (there is no server message search); the index lives in memory only, so no stored copy needs a migration. The channel in-thread search (`useConversations`) now skips `isSystemRow` too. A hit's excerpt is clamped to one line with the date spaced under it (`SearchHitRow`).
