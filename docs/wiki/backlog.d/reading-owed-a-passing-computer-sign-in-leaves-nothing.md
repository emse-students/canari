## Reading owed - a passing-computer sign-in leaves no device and no local copy

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: 2 dev accounts (one in the Mi's groups), the CDP rig
reading-procedure: (a) passing sign-in, unlock, send and receive; PASS = GET /api/auth/sessions shows visitor:true and the PIN gate has no stay-signed-in box. (b) sign out; PASS = [VISITOR_END] logged, the Mi 9T's next roster pass removes the leaf, no IndexedDB store for the user. (c) 12 h deadline; PASS = "[VISITOR] ... reached their deadline" + [VISITOR_END]. (d) an open tab gets no refresh past 12 h. (e) after a passing sign-in, MiConnect sign-out; PASS = the CAS session is gone.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Built for `1.8.7` ([visitor-sign-in](../visitor-sign-in.md)). Reading on dev, in a desktop browser with a
test account, once the pre-release carrying it is deployed:

1. Tick « Ordinateur de passage », sign in, unlock: the PIN gate shows no « Rester connecté »; a message
   sent and received; the session listed with `visitor: true` in `GET /api/auth/sessions`.
2. Sign out: chat-delivery logs `[VISITOR_END]` for the device; the bench phone's next roster pass removes
   its leaf; the browser's IndexedDB holds no `CanariDB*_<user>` store.
3. With a SECOND, ordinary account kept in the same browser profile: a passing sign-in and sign-out of
   the test account leave the ordinary account's stores and session intact; a passing sign-in of the
   ordinary account itself is refused with the « garde déjà votre compte » message.
4. Again, then CLOSE the browser instead: reopen the site - the refresh is refused and the console logs
   `[VISITOR] The passing-computer session ... has ended - erasing`; twelve hours later (or the sweep
   after an `expiresAt` moved back on dev) `[VISITOR] ... reached their deadline` and `[VISITOR_END]`.
5. A tab left open: no refresh carries the session past twelve hours from the sign-in.

### Read on dev, `1.8.7-alpha.1`, desktop Chrome, 2026-12-04 - FAILED on one point, the rest passed

Two dev test accounts, a fresh browser profile and the rig's profile that keeps the second account
durably; every network line read over CDP, the session rows read-only.

- **Passed - the sign-in.** The callback's `Set-Cookie` is `canari_refresh=...; Path=/api/auth; HttpOnly;
  Secure; SameSite=None`, no `Max-Age`, no `Expires` (CDP: `session: true`); an ordinary sign-in of the
  same account answers `Max-Age=604800`. The callback and both refresh answers carry `visitor: true`.
  The PIN gate offers no « Rester connecté »; the binding (`PUT /api/auth/sessions/current/device`, 200)
  runs before anything is published. The row: `visitor = t`, `expiresAt - createdAt = 11:59:59.763`,
  `expiresAt` in whole seconds, UNCHANGED after two refreshes (the second token's `exp` is that same
  instant, `vis: true`).
- **Passed - the sign-out ends the device.** core `[PUSH_SESSION_END] queued ... cause=logout
  retireDevice=visitor`, then `[VISITOR] device retired ... status=device_retired`; chat-delivery
  `[VISITOR_END] ... reason=retired groupsCleaned=63 keyPackagesDeleted=1 oneTimeKeyPackagesDeleted=50
  ... signalled=true`; `revoked_device` row `reason = retired`, 0 memberships left. The outbox row stayed
  for its final pass, one access-token lifetime later, as designed, and that pass consumed it
  (`[VISITOR] device retired ... status=device_retired` again, then `[PUSH_SESSION_END] ended ...
  attempts=0`, the row gone; the same for the replay's row). IndexedDB, `localStorage` and the
  Cache Storage are empty afterwards. An ordinary sign-out of the other account wrote `retireDevice = f`.
- **Passed - two accounts.** The passing sign-in of the account the profile keeps durably is refused
  (`[VISITOR] passing sign-in refused ...`, the session just opened ended by `POST /api/auth/logout`
  200, the page shows `auth_visitor_refused_durable`, nothing erased). A passing sign-in and sign-out
  of the OTHER account there wipes that account alone (`[RESET] wiping the revoked account ... only -
  another account stays`): every store and `localStorage` key of the durable account is still there
  (all 5 stores and 54 `localStorage` keys; its form-drafts store had gone with its own ordinary
  sign-out just before). What went during the passing visit is the tab-scoped device-key vault in
  `sessionStorage` (`canari_device_key_vault:v2:<user>` and the shared `canari_device_key_vault_key`),
  which a signed-out account's next sign-in asks the PIN for anyway; the cause was not traced. The
  durable account signed back in on its own device afterwards, same device id, nothing re-enrolled.
- **Passed - the closed browser.** Closed with `Browser.close` and reopened: the boot refresh answers
  401, `[VISITOR] The passing-computer session of ... has ended - erasing this browser's copy.`, the
  whole store wiped; the next account's passing sign-in in that browser finds none of the first one's
  stores.
- **Passed - a replay ends the device too.** The previous refresh token presented with `receipt=1`
  70 s after a rotation whose token was used: `replay detected ... presented=previous protocol=receipt
  rotatedAgo=70s currentReceivedAgo=70s - session revoked`, then `cause=replay retireDevice=visitor`,
  `[VISITOR_END]`, and the browser wiped itself.
- **FAILED - the MiConnect session outlives a passing sign-out**
  ([fixed](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)): reproduced twice.
- **Not taken:** step 1's message, step 2's bench-phone roster pass, the twelve-hour deadline of the
  closed browser's session (its row expires at 02:55:55 UTC on 2026-12-05; the sweep's `[VISITOR] ...
  reached their deadline` is owed), step 5.
- **Seen on the way:** the reopened browser DRAWS the passing account's saved community list before the
  refused refresh (`[WORKSPACE-SNAPSHOT] drew 34 community(ies) and 68 salon(s) saved by the last
  listing`) - the readable-metadata gap already planned
  ([entry](p2-a-passing-computer-keeps-no-readable-metadata-after-a-close.md)).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev, desktop browser (CDP), test accounts: step 1 message: sign in passing, unlock, send and receive one message; PASS `GET /api/auth/sessions` shows `visitor: true` and the PIN gate has no "Rester connecte".
2. Step 2: sign out; PASS `[VISITOR_END]` logged and the Mi 9T's next roster pass removes the leaf (logcat), IndexedDB holds no store of the user.
3. The 12-hour deadline: close the browser, move the session's `expiresAt` back on dev, wait the sweep. PASS `[VISITOR] ... reached their deadline` and `[VISITOR_END]`.
4. Step 5: a tab left open, with `expiresAt` moved back; PASS no refresh carries the session past it. Also re-read the MiConnect sign-out after a passing sign-out (the P1 fix): PASS the CAS session is gone.
