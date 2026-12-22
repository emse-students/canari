# Chat: Mes notes is decided from the MLS tree

Purpose: the rule that a group is the account's own conversation ("Mes notes") only when its MLS tree says so, and every place that applies it. It is a detail of [chat-new-conversations.md](chat-new-conversations.md), which holds the rest of Mes notes (creation, the loss notice, the migration of the old notepad).

What this is: the front-end check, in `frontend/src/lib/utils/chat/selfThreadTree.ts` and `selfRowGuard.ts`.

## The rule

**A group is the account's own only when its MLS tree says so**: every leaf is this account's (`treeIsOnlyUser`, `selfTreeIsMine` in `utils/chat/selfThreadTree.ts`), checked where a self row is installed from a Welcome, where a held row is opened (`openSelfConversation`), at creation (a held group, the already-exists answer and a fresh group: `selfTreeState`), at discovery of a listed group (`ensureConversationForServerGroup` never re-types a known row, nor makes a placeholder, unless the tree is mine; an unheld group is `not_held`, silent, and is "arriving") and before any self-only frame is sent (the Calendrier's personal layer, [timetable](../../timetable.md#the-personal-layer-2026-12-19)). A group typed self whose tree holds anyone else is not used as Mes notes (logged).

## See also

[chat-new-conversations.md](chat-new-conversations.md), [timetable](../../timetable.md#the-personal-layer-2026-12-19).
