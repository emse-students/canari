## P3 - A badge already stranded by an undated push preview needs a repair

target: 1.9.1

The fix of [the undated push preview](../frontend/modules/chat.md#an-undated-push-preview-held-a-badge-through-every-open-2026-12-07)
dates a preview from the frame that upgrades it, so no NEW row is stranded. A row already stored
undated on an iPhone (every iOS banner-then-open before this build) keeps its badge: nothing dates
it, and `serverMarkCeiling` bounds the read mark below it until a DATED row newer than it exists
(the peer's next message, or the reader's own next send in that conversation).

Owed: a repair that dates a stored undated non-preview foreign row from a fact the device already
holds, never from a clock. Candidates to measure first: the history reconcile's server-dated copy of
the same id, or `serverLastMessageAt` of the conversation when the undated row is its newest. The
test that would lift it: a conversation holding one undated foreign row, opened, derives 0 at the
next boot. Check the `badged:` ids of the boot census in a log from a build with this fix to count
how many rows are really stranded before building it.
