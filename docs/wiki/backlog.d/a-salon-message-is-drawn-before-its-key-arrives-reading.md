## Reading owed - a live salon message whose seed is still in its key group's queue is drawn on arrival, never refused

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: 2 web seats sharing a dev community, CDP CPU throttle 40x on W2
reading-procedure: W1 makes a fresh salon, W2 throttled, W1 sends 1 message (x3, delete the salons after); PASS = W2 console shows "has no seed yet - read again after key group ... drains" then the bubble drawn, and none of "unreadable and is not rendered - no seed", "[UNREAD] ... could not be opened here", "arrived with this device's own backlog".

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Built: `openSalonFrameAfterItsKeys` (`frontend/src/lib/utils/graine/salonReadGate.ts`) makes the
live salon path wait for the key group's drain before calling a seed missing
([channel-encryption](../protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud)).

The reading, on dev with the first pre-release carrying it, web seats only: W1 creates a fresh salon
in a community it shares with W2 (no seed session yet), W2's CPU throttled 40x over CDP, W1 sends one
message. Passes when W2's console shows `live message ... has no seed yet - read again after key
group ... drains`, then the bubble drawn, and NO `is unreadable and is not rendered - no seed` line,
no `[UNREAD] ... could not be opened here`, and no `arrived with this device's own backlog` for that
salon. Repeat three times; delete the salons afterwards. Without the fix this reproduced on the
second try (2026-12-03).
