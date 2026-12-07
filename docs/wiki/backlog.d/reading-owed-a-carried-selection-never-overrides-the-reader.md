## Reading owed - a leader-tab reload never replaces the conversation the reader picked after it

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-11-28 ([chat](../frontend/modules/chat.md#a-carried-selection-never-overrides-the-readers-own-fixed-2026-11-28)):
a selection of the reader's own drops the conversation a leader-tab reload carried. **Read on dev,
`1.8.4-alpha.6`, web (2026-11-30): runs 1 and 2 PASS.** Left, run 3: a web notification for a
conversation B arriving in the leading tab, clicked in the first second after a reload, before the
list is drawn. It **passes when** B opens and stays open, the log holding `[SELECT] carried restore of
A... dropped - B... landing published first (from=notif-click)` and no `[SELECT] A...
from=reload-restore`. The click is on an operating-system toast that neither the debugger protocol nor
the harness can press, so it needs a hand on a desktop browser with notifications allowed.

Run 3 also keeps the unread `carried restore ... dropped - B selected first` branch, which needs a long replay
(tens of seconds) to be reached.
