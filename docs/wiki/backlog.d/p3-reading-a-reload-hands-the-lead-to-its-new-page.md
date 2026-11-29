## P3 - Reading owed - the tab leader and its socket stay through a cancelled unload, and a reload hands the lead to its new page

target: 1.8.4

Shipped 2026-11-29: the leader releases its Web Lock, and the socket says `disconnect`, at the
departure `utils/pageUnload.ts` decides (the `pagehide` after a `beforeunload`), never at
`beforeunload` alone; a reload's page waits for its own predecessor's lock
([chat](../frontend/modules/chat.md#the-lead-is-released-when-the-page-leaves-never-at-beforeunload-2026-11-29)).
On dev, in Chrome AND Firefox, one tab signed in:

1. Open a form with unsaved changes (or the map editor), press F5, answer "Stay". Send a message: it
   goes out at once, and the console shows no `[TAB] Page left while leading`.
2. Click a `mailto:` link, close the mail client, send a message: it goes out.
3. Reload: the new page's log shows `[TAB] Leadership acquired` (or `Reloaded while the page it
   replaces still holds the lead` then the lead), and NO `Promoted to leader` followed by a reload.

With a second tab open, step 1 must leave the second tab a follower (no `Promoted to leader` in it).
Delete this entry when read.
