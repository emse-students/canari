## P3 - A banner of a conversation gone before the app could watch it stays until swiped away

target: 1.12.2


A banner goes with its conversation through the page's watcher (`endedConversations.ts`), which only sees a conversation that was in the list and then ended while the app ran. Two cases keep their banner until swiped (a stale notice is the safer error, principle 2): a conversation already `removed` or absent at boot, and a first DM from a new correspondent deleted before it was ever stored.

**Checked 2026-12-17:** `GET mls/users/:userId/groups` returns live groups only, so no positive signal exists today; it is a new server read ([decision](../decisions/2026-12-17/one-1to1-per-person-locked-out-pair-needs-a-measure.md)).

**What would lift it:** a positive server signal at the catch-up (the deleted or excluded groups since the last session, not the absence of a row in a list incomplete at boot), consumed once per catch-up. Test: a closed-app deletion followed by a boot that takes the banner down, and a Welcome re-admission that does not.

Split from [DM pairs](conversations-dm-pairs-unread-sync-and-banners.md) on 2026-12-20: the server feed is the whole of the work.
