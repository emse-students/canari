## P2 - An iPhone on 1.10.0 still sends a refresh with no credential to production

target: 1.10.2

Found 2026-12-11 by the production reading of the signed-out iPhone fix (`recoverSessionWithoutSavedUser`,
[sessions](../sessions.md#the-credential-a-client-carries-itself), read in
[the readings](../device-readings-1-10-1-prod.md)). Over the ~34 h the production core-service log
retains, 28 of the 92 `Refresh refused for the NATIVE app ... x-canari-refresh=absent` lines came
from an iPhone: 23 native lines from builds older than the fix (`1.8.6` to `1.9.2`, expected until they update), 2 from Safari on the web
and **3 from `client=1.10.0 origin=tauri://localhost`**, which carries the fix. Each of the three
fell in the small hours (about 03:00 to 03:35, container clock) on two different nights, which looks
like a background or resume refresh by a session whose carried credential is gone, NOT a cold start
with no saved user (the one case the fix covers). That reading is a guess to confirm, not a finding.

**To do.** Name the caller of those three: which client path sends a refresh at resume or in the
background without checking that a credential is held (compare `recoverSessionWithoutSavedUser` with
the resume and the push-wake paths), prove it with a unit test that fails without the guard, and
re-count the line on the first production window after the fix. 92 lines in 34 h is also the
baseline to beat: the other 64 are web tabs and Android builds where a cookie can exist.
