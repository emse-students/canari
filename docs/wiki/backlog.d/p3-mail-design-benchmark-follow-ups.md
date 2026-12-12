## P3 - Mail design: the benchmark improvements that need more than styling

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner feedback 2026-12-08 (flat fields, scrollable suggestions, one header) shipped; the benchmark against Gmail, Apple Mail, Outlook mobile, Spark and Material 3 left these, each beyond a styling edit ([mail-client](../mail-client.md#the-design-pass-2026-12-08)):

1. **Search IN the header** (Gmail): the folder title bar becomes a search field on tap, replacing the permanent field row under it. Needs a header state (title / searching) and the guided-help anchor kept.
2. **Profile avatar and app launcher in the mail header**: the Canari bar is gone on this tab, so the ecosystem launcher and profile shortcut are reachable only from other tabs; Gmail puts the account avatar at the right of the bar.
3. **Snippet lines as a density setting** (Apple Mail 1-5 lines, Outlook "compact"): a per-member preference, needs a settings row and a stored value.
4. **Sender-grouped swipe configuration** (Spark, Apple Mail): swipe actions the member chooses (archive, trash, read/unread, flag, snooze); today they are fixed.
5. **Date column as the day-group header** (Material 3, Outlook "Today / Yesterday"): sticky group headings instead of a date per row.
6. **Reader**: collapse quoted text and a signature behind "..." (Gmail) - the COMPOSER does it since 2026-12-09, the reader does not yet - and a sender header with a tap-to-expand recipient list.
7. **Compose**: an attachment strip as thumbnails with size, and send-undo for 5 s (Gmail "Annuler"), which needs the outbox to hold a send for the window.
8. **Snooze and "unsubscribe" affordance** for list mail (Spark, Gmail): server side work.

Pick the first two together with the reading of the design pass on the Mi 9T.
