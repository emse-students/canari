## P2 - Reading owed - the checkpoint-skip switch: both phones read on dev, then the production flip

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: Mi 9T + iPhone 12 accounts, one web peer seat, dev switch on
reading-procedure: Precondition: dev /api/version shows checkpointSkip on and the log shows "[MLS] Checkpoint skip ON" after a relaunch. A web seat sends ~120 numbered messages into the phone's DM, force-stop the app mid-drain; PASS = every number present once, in order, no [MLS] decrypt ERROR, a send from the phone reaches the peer. Any gap, duplicate or ERROR keeps the switch off and reopens a P1. On PASS the lead flips production.

_2026-12-12: Mi 9T drain case (120 numbered messages, app force-stopped mid-drain) counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): the precondition line "[MLS] Checkpoint skip ON" is a console line the release build does not write to logcat, so the run would be a control, not a reading. Left: the iPhone drain case, then the flip._

_2026-12-12: owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the hours-away case (phone locked and backgrounded for hours) is dropped as a suspension nobody can provoke on demand; the drain case stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: new entry (lead, owner: a takeable reading is done, never deleted). The switch is `on` on dev and `off` on production._

The server switch `platform_config.checkpoint_skip_mode` (K = 100 unsaved receive generations,
[decision](../open-questions.md#decided-2026-11-07-lead-owners-delegation-build-with-k100-behind-checkpoint_skip_mode-off-flip-after-the-dev-readings-below),
sitting [CKS](../device-verification.md)) stays `off` in production until the two cases the Mi 9T
measurement did not cover pass on BOTH phones. The lead takes them on the bench; the flip is the lead's.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Precondition, asserted line by line: dev serves a build whose `GET /api/version` answers `checkpointSkip` with `"mode":"on"`; the Mi 9T and the iPhone 12 run a pre-release carrying the switch and their in-app log shows `[MLS] Checkpoint skip ON` after a relaunch (without that line the run is a control, not a reading).
2. Kill during a drain over K = 100: from the harness web seat send about 120 NUMBERED messages (`live-1` ...) into a DM with the phone's bench account while the app is open; force-stop the app (`adb shell am force-stop` on the Mi 9T, kill on the iPhone) in the middle, relaunch. PASS: the conversation holds every number once, in order, no gap and no duplicate, no `[MLS]` decrypt ERROR; a further message sent from the phone is read by the peer.
3. Phone away for hours: leave each phone locked with the app backgrounded for several hours while the peer sends numbered messages, then open it. PASS: same as step 2 (every number once, the peer reads the phone's next send), and no session or restore failure.
4. Both phones, both cases. Any gap, duplicate or decrypt ERROR keeps the switch off and reopens the entry as a P1. On PASS the lead flips production at `/admin/platform` and deletes the section of open-questions and the CKS sitting.
