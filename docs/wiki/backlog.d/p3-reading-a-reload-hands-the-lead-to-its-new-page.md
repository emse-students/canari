## P3 - Reading owed - The tab leader and its socket stay through a cancelled unload, and a reload hands the lead to its new page

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: dev web seat, Chrome (Firefox if installed)
reading-procedure: Left: (2) click a mailto: link, close the mail client, send a message; (a) Firefox; (b) a prompt from the real unsaved-changes guard (the map editor). PASS = the message goes out at once, the log has no "[TAB] Page left while leading", the new page logs "[TAB] Leadership acquired", no "Promoted to leader" followed by a reload. If mailto cannot be driven headless or Firefox is absent, record it.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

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

**Read on dev, `1.8.4-alpha.6`, Chrome only (2026-11-30, two windows of one profile): steps 1 and 3 PASS, step 2 and Firefox not taken.** Step 1: the form editor autosaves and registers no `beforeunload`, so a page-level handler was installed to make F5 prompt; the prompt was answered "Stay" (`Page.javascriptDialogOpening`, `beforeunload`), a message then went out at once, and neither window logged `[TAB] Page left while leading` or `Promoted to leader` (the second window stayed a follower). Step 3: a plain reload of the lead logged `[TAB] Leadership acquired (Web Locks)` on the new page and no `Promoted to leader` followed by a reload; with a second window open that window is promoted and reloads once when the lead really leaves (`Reloaded after a promotion, but another tab serves the lead - this page follows it`), which the entry's text does not mention. **Left:** the `mailto:` link, Firefox, and a prompt from the real unsaved-changes guard (the map editor).
