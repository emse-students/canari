## Reading owed - a leader-tab reload never replaces the conversation the reader picked after it

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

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

**Read on dev, `1.8.4-alpha.6`, web (2026-11-30, Chrome, two windows of one profile, an account holding 40 conversations): runs 1 and 2 PASS, run 3 not taken.** The leading tab was closed so the other was promoted and reloaded (`Leader promoted - reloading`, `Open conversation A kept across the reload`). Run 2 (nothing touched): `[SELECT] A... from=reload-restore` came 0.7 s BEFORE `[RESTORE] unread census`, and A was open again. Run 1: B was tapped 0.5 s after the restore landed and stayed open with its draft intact for 100 s (not the full two minutes); the log held `[SELECT] B... from=tap` and no later `from=reload-restore`. The `carried restore ... dropped - B selected first` line did NOT appear, since the carried A landed before any reader's tap could precede it (the replay of 40 conversations took 1.1 s here, not tens of seconds): that branch needs a leading tab with a replay of tens of seconds. **Left:** run 3 (a web-notification click in the first second) and the long-replay case.

**Run 3 (a web-notification click in the first second after the reload): not taken from a browser driver.** The click is on an operating-system toast, which neither the debugger protocol nor the harness can press; a synthetic call into the page's own landing function would test the function, not the click. It stays owed to a hand on a desktop browser with notifications allowed.
