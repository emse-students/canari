## Reading owed - D1 group call answer after an account switch (Mi 9T)

target: 1.10.3
reading-bucket: D
reading-when: next-alpha
reading-fixtures: Mi 9T and iPhone 12 on dev, two test accounts, `group_calls_mode = mesh`
reading-procedure: 1. Log out on the Mi 9T, then log in as another test account (same app process, no restart). 2. Ring a group call from the iPhone and answer it on the Mi 9T. 3. PASS = audio connects, no `CallServiceRetiredError` and no "serves another account" line in the app log. Repeat once with a 1:1 call.


Defect D1, found by the group-call readings of 2026-12-14 ([readings](../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev)): after a sign-out and a sign-in as another account in the same process, answering an incoming group call failed with `CallServiceRetiredError`, because the session still held the previous account's call service. Fixed: the session ensures its call service when a login goes live ([calls](../frontend/modules/calls.md#the-answer-joins-on-its-own-group-184-2026-11-28), test `callServiceAccountSwitch.test.ts`). Only the phone reading is owed; delete this entry when it passes.
