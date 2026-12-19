## P1 - Reading owed - WP-W4 steps 6, 6d(3) and 8 (an envelope wake held in front, a held admission, the daily measure)

target: 1.12.0
reading-bucket: D
reading-when: next-alpha
reading-fixtures: Mi 9T on the first alpha holding the held-in-front fix, the test accounts alpha and beta, dev with `push_mode = wake` for the sitting only
reading-procedure: step 6 - app OPEN, airplane mode on, a comment arrives on the account's post, expect `fetch FAILED ... stage=transport` then `hold: an envelope wake failed while the app is in front -> held`, no banner; airplane mode off, app to the background, expect `replay ... HANDLED` or `UPGRADED` in a pass line and at most one banner; PASS is no `not held` line and the push not lost

The [2026-12-19 reading](../device-readings-wp-w4-2026-12-19.md) of the WP-W4 build failed step 6: the hold was refused in front and the push was lost. The fix is `HeldFrames.admission` ([as built](../protocols/content-free-push-wp-w4.md)). What remains, from the procedure of [the WP-W4 entry](push-payloads-1-10-4-internal-pushes-and-android-wakes.md#p1---push-payloads-wp-w4-android-envelope-wakes-wakeversion-2):

1. **Step 6**, as above, on the build carrying the fix.
2. **Step 6d(3), a held ADMISSION is not dropped.** A join request on a private salon the account owns, network cut so the admission wake is held; open the app offline, then online and registered (`sessionProven`): the admission stays held (a silent admission is never cleared) and runs at the next replay.
3. **Step 8, the measure.** `push_wake_daily` still carries the `message/visible` and `message/silent` rows as before; the envelope rows sit under `envelope`.

The lead takes it the day the alpha is installed.

**Closed when** the three steps read PASS, or a defect is an entry of its own.
