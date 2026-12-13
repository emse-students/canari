## P2 - iOS: a held wake's replay alerts again after the notice alerted

target: 1.10.2

_2026-12-12: the Android half is closed (the replay hands its queue row to the draw, which posts silently; [mobile](../frontend/mobile.md)). Only iOS remains._

_Opened 2026-12-07._

The NSE's refused fetch draws a notice that alerts; the page's claim is keyed `conv:sender:at`, which the
wake does not know, so a message whose notice alerted can alert again when its replay or the page draws it.
The page already sends the queue row id and the Swift ledger ignores it. It is not a symmetric edit.

**What closes it.** The Swift ledger records the wake notice by queue row and the later draw asks for it,
posting silently when the notice alerted, then forgets the row. Test: a Swift unit test on that ledger
decision, failing without the lookup. No device reading is owed by this entry.
