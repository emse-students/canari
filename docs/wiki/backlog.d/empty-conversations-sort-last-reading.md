## Reading owed - empty and invitation-only conversations sort last, on a new device (2026-12-01)

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: fresh web device id; iPhone after a fresh sign-in on a test account with empty and invitation-only conversations
reading-procedure: Web item 3 PASSED 2026-12-12 ([verdicts](../device-readings-1-10-1-web-alpha6.md)). Left, on the web: a fresh web device id (item 1 full, item 2 mid-restore) and the home panel ordering; PASS = every conversation with a real message sits above every empty or invitation-only one on sidebar and home panel, and a not-yet-restored one is not at the bottom after the sweep.

_2026-12-12: item 1 PASS on a fresh web device (a new device id after the restore and the sweep), item 2 PASS after the sweep, see [verdicts](../device-readings-1-10-1-web-final.md). Left: the home panel ordering only (the panel did not mount on dev at 1600 px)._

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone fresh sign-in half is dropped (the same Svelte sort on both phones)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-12-01 ([chat](../frontend/modules/chat.md), `conversationHasActivity`). Unit tests prove the order on fixtures; the reading is the real list.

**What to read**: add a new device (or use the bench phone after a fresh sign-in) holding at least one empty conversation and one that holds only a community invitation.

1. After the restore, every conversation with a real message is above every empty or invitation-only one, on the sidebar and on the home panel.
2. A conversation with real history that has not restored yet is NOT at the bottom once the connection sweep has run.
3. A group you create (or are admitted to by a Welcome) sits at the TOP at once, then orders by its messages (owner, 2026-12-10, [decision](../decisions/2026-12-10/a-new-group-sits-at-the-top.md)); the old item 3 is replaced.

**What closes it**: items 1 to 3 pass on a phone and on the web. A failure names the item.

**2026-12-01, `1.8.5-alpha.1`, a fresh web device (W3): item 1 PASS on the sidebar** (every row with a real last message above the 12 membership-notice-only rows, [sitting](../device-verification.md)). **Still owed:** the home panel, items 2 and 3, and a phone.

**2026-12-01, `1.8.5-alpha.3`, the Mi 9T (an existing device, not a new one): item 1 PASS on a small list** - of three rows, the two with a message (4 h and 1 day ago) are above the notes conversation, which holds none. Still owed: the home panel, items 2 and 3, a new device, the iPhone.

**2026-12-02, `1.8.5-alpha.3`, web ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)): item 3 PASS, item 2 PARTIAL, the home panel not read.** Item 3: a group made in the sidebar, empty, sat in the tier below every conversation that holds a real message (with the old membership-notice-only rows), and rose to the top the moment its first message was sent. Item 2: on a second fresh device (a new device id, after the restore and the connection sweep), the conversations with a real last message were all above the notice-only ones through the first sixty rows; the moment between the restore and the sweep was not captured. **Still owed:** the home panel, item 2's mid-restore moment, and the iPhone.
