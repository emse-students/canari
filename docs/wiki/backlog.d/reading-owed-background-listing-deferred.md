## P2 - Reading owed - background listing deferred to the screen edge (#5035)

target: 1.11.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: Mi 9T on the first alpha holding #5035, the test account, dev
reading-procedure: put the app in the background, let the socket drop and reconnect (a few minutes, or airplane mode on then off); PASS is no `[API] ... one retry` warning on `distribution-group` or `members` while away, a `[WORKSPACE-LOAD] ... while the app is off screen - the listing waits for the return` line, and exactly one listing (`back on screen - listing owed`) at the return

The lead takes it the day the alpha is installed. The mechanism is `listOwedOnReturn` ([offline-and-weak-network](../frontend/offline-and-weak-network.md)).

**Closed when** the reading is PASS, or its defect is an entry of its own.
