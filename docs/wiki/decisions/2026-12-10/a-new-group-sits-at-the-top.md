# A new group sits at the top of the list (owner, 2026-12-10: "Oui, il remonte en haut")

Refines the 2026-12-01 rule ([chat](../../frontend/modules/chat.md), "A row with no activity sorts after every row that has some"). Charter principle 1 (your messages are yours): the group you just made must be where you look.

- A group the account just CREATED, or this device was just ADMITTED to (Welcome), counts that instant as activity: it sits at the top like any messenger's, then orders by its messages.
- The fact is the one already recorded: the seed written at creation or admission (`lastMessageAt`, no notice ever advances it) while the server states nothing about the row, else `startedAt` (the server's creation time, the same on every device of the account). Nothing new is stored. `noticeOnlyCreation` in `utils/chat/conversations.ts`.
- Plain notices (rename, member added, device added) are still not activity, and such a row's key is its creation instant, never the server floor (which counts an invitation frame).
- A row with no creation instant at all (an unrestored stub with no seed) stays in the lower tier.

Also checked, not a defect: the chat list filter matches a group by the name the reader sees (the locally applied sealed name), the same resolver as the row; pinned by `search/discussionsSealedName.test.ts`.

## System lines are never message hits (owner, 2026-12-10)

The Discussions list search read "Jolan a ajoute un appareil" lines as hits: the index (`indexableText`) drops the `system` sender since #4702, the one source of message hits in the list and the universal search (there is no server message search); the index lives in memory only, so no stored copy needs a migration. The channel in-thread search (`useConversations`) now skips `isSystemRow` too. A hit's excerpt is clamped to one line with the date spaced under it (`SearchHitRow`).

## Review fix: the admission instant is its own durable fact

A first version keyed a Welcome-admitted row on the seed alone. The next connection's group sweep
(`recordGroupStart`) then wrote `startedAt` (the server's creation time, weeks ago for an old empty
group) and `serverLastMessageAt` in one write, the key switched to `startedAt` and the row sank.
Now the Welcome path writes `admittedAt` (SQLite column `admitted_at`, added on every open like
`has_real_message`; IndexedDB meta field; the server time of the Welcome) ONCE, and the sweep never
touches it. The key of a message-less row is `max(startedAt, admittedAt)`. A row created here has no
`admittedAt` and keeps the seed rule; when the server spoke but `startedAt` is not written yet, the
seed is the fallback instead of dropping the row a tier. The in-channel search loop moved to
`threadSearch.ts` so its system-line skip has a real test; the rule covers groups too ([chat](../../frontend/modules/chat.md#in-thread-search-never-returns-a-system-line-2026-12-10)).

## A rejoin rises again; a downgrade loses the field

`admittedAt` is write-once for a row that stayed a member: a repair re-Welcome keeps it. A Welcome that finds the row NOT `active` (removed or kicked, i.e. `deletedRemotely`, or still pending) is a new admission and takes the new server time, so a rejoined group rises again. The test is durable lifecycle state, never a clock; a Welcome with no server time never erases the value a row holds. An older app version does not name `admitted_at` in its `INSERT OR REPLACE`, so a downgrade writes NULL there: the field is absent and the row falls back to `startedAt`/the seed until the next Welcome, which is acceptable (no migration step reads it).
