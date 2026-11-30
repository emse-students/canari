## Reading owed - a leader-tab reload never replaces the conversation the reader picked after it

target: 1.8.4

Built 2026-11-28 (`fix/carried-selection-never-overrides-the-user`): a selection of the reader's own
drops the conversation a leader-tab reload carried, the carried one lands as soon as its row is
seeded rather than after the full history replay, and the mini panel's ask and the reload's restore
are two typed kinds ([chat](../frontend/modules/chat.md#a-carried-selection-never-overrides-the-readers-own-fixed-2026-11-28)).
The unit and composable tests pin the decisions; no test runs two real tabs.

The reading, on the web, in two tabs of one browser profile, on the first alpha carrying it, the
leading tab holding many conversations (a replay of tens of seconds): open a conversation A in the
leading tab, then close the other tab or make it take the lead, so the leading tab reloads. Within
the first seconds after the reload, before the conversation list stops updating, open a conversation
B and start typing. **Passes when** B stays open with its draft for at least two minutes, and the
exported in-app log holds, on the reloaded tab's `[tab ....]` lines, `[SELECT] B... from=tap` then
`[SELECT] carried restore of A... dropped - B... selected first (from=tap)`, and NO later
`[SELECT] A... from=reload-restore`. A second run without touching anything **passes when** A is
open again within seconds of the reload, logged `[SELECT] A... from=reload-restore` before the
`[RESTORE] unread census` line.
A third run, a web notification for a conversation B arriving in the leading tab: click it in the
first second after the reload, before the list is drawn. **Passes when** B opens and stays open, the
log holding `[SELECT] carried restore of A... dropped - B... landing published first
(from=notif-click)` and no `[SELECT] A... from=reload-restore`.

**Run 3 (a web-notification click in the first second after the reload): not taken from a browser driver.** The click is on an operating-system toast, which neither the debugger protocol nor the harness can press; a synthetic call into the page's own landing function would test the function, not the click. It stays owed to a hand on a desktop browser with notifications allowed.
