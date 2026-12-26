# Calls: answering without the app lock

Part of the [calls module](calls.md). Owner decision, 2026-12-05 ([decision
12](../../decisions/owner-decisions-of-2026-12-05.md)): an answer on Canari's call screen connects the call
without the fingerprint or the PIN, the messages staying locked until they are entered, and the PHONE's own
unlock is still required. **Option B is built, B' (answering from the phone's lock screen) is not.** Principle
1 (*vos messages sont a vous*) governs it.

## Why the lock is not cryptographic on a phone

Nothing the answer needs requires the user present: the access token is in memory, minted from the refresh
credential (a file inside the sandbox, [sessions](../../sessions.md#the-native-refresh-credential-could-live-in-the-platform-keychain-on-both-platforms-2026-08-27));
the at-rest key has an UNATTENDED copy (Android: the same alias with `setUserAuthenticationRequired(false)`;
iOS: the background item `mls_bg_key_<alias>`, `AfterFirstUnlockThisDeviceOnly`, which the push extension,
the quick reply and the native Decline already read on a locked phone, [auth](auth.md#where-the-key-lives));
the media keys are the call group's MLS `exportSecret` at its current epoch (1:1 per direction, group per
sender, [one key per sender](calls-group-mesh.md#one-key-per-sender)). The lock protects the messages as a
SCREEN in front of a key the app can read: the product decision of 2026-10-22 ("notifications stay complete
on a locked phone"). No option puts within reach a key that is out of reach today. Phones with "Rester
connecte" ticked and no biometrics already open with no prompt; with biometrics the sheet returns at every
launch or after 12 h ([cadence](auth.md#how-often-the-sheet-comes-back---the-biometric-cadence-2026-09-28)).

Rejected: **C, a narrower key for calls** (no narrower key protects anything since the key it narrows is
already unattended-readable; the exporter secret must be read at the group's CURRENT epoch at join time so a
cached one is stale after any commit; a caller-sealed call key is a new protocol every earlier client
ignores). WhatsApp and Signal both treat the app lock as a privacy screen over content, and a call as
something the person holding the phone may answer.

## How B is built

- **No switch since 2026-12-26.** `platform_config.call_answer_unlock_mode` (migration `041`) was `on` in
  production from 2026-12-14 and four stables later it was removed ([admin-platform-redesign](../admin-platform-redesign.md)):
  the flow below always runs on a phone, the admin row, the Paraglide keys, the `callAnswerUnlockHint` and the
  per-answer `/api/version` confirmation are gone, and so is `callAnswerUnlockModesAgree.test.ts`. The column is
  a dead column until its held drop ([backlog](../../backlog.d/drop-answer-unlock-checkpoint-skip-columns.md)).
  `/api/version` still publishes `callAnswerUnlock: { mode: 'on' }` as a constant for the clients that read it
  ([legacy-compatibility](../../legacy-compatibility.md#the-call-answer-and-checkpoint-skip-fields-of-apiversion-published-as-constants-2026-12-26)).
  A held answer therefore opens with no server round trip (nothing to confirm).
  An old key `canari.callAnswerUnlock.hint` may linger in a device's local storage; nothing reads it.
- **Who may open the call-only session** - `decideCallAnswerUnlock` (`stores/callAnswerUnlock.svelte.ts`),
  each refusal named in the log (`[CALL_UNLOCK]`): a FRESH answer from the native ring is held
  (`hasFreshNativeCallAnswer`: `pending_call_accept.json`, written only by the ring's private intent, never
  a link); the app runs on a phone; the switch is `on`; **the PHONE is unlocked and the app active, read
  natively at that moment** (`mobile/deviceLock.ts`: Android `!KeyguardManager.isDeviceLocked` with the
  activity resumed, `MainActivity.DeviceLockBridge`; iOS `applicationState == Active` and
  `isProtectedDataAvailable`, the `canariDeviceLock` reply handler; a missing or failing read is "locked";
  read TWICE, before the switch's probe and as the last await before the hold); the account's at-rest key
  is hardware-held (its unattended copy exists); and no other unlock is under way (`sessionIdle`: no PIN
  submit in flight, no foreign login, not logged in; read last and synchronously, so a PIN typed during the
  probe wins). Anything else is the ordinary gate.
- **The order** (`composables/session/callAnswerUnlockFlow.ts`): facts read, answer re-read after the
  switch's await, then the lock is HELD (`holdAppLockForCall`) BEFORE the login starts, so no frame of a page
  paints between the session coming up and the hold; the login is `callAnswerLoginImpl` -
  `loginImpl({ unattendedKeyRead: true })`, writing NO biometric proof and marking nothing unattended, so a
  call never renews the 12 h window; a failed or throwing login releases the hold. The keypad is raised
  BEFORE any await once the session is up. `startLoginFlow` drains the native answer first (single-flight; an
  undecided election in a phone's one webview counts as leader); an answer recorded while the keypad is up
  runs the same flow.
- **The iPhone drains the answer only once the app is active on an unlocked phone** (`drainOnce`,
  `stores/pendingCallAccept.ts`): a page PushKit launched in the background, or a CallKit answer still on
  the lock screen, leaves the file (drained then it would be spent on a `phone-locked` refusal and held in a
  memory a CallKit End cannot cancel). The handover tells the page; a drain asked while another runs is
  noted and one more pass runs after. The file stays single-use; its 2-minute bound runs from the native
  tap. Android drains at once (its intent IS the activation).
- **The boundary**: the root layout reads `appLockHeldForCall()` alone, no path. While it holds no page
  renders (`{@render children}` behind `!heldForCall` in every branch) and no sidebar, top bar, web tab bar,
  native tab bar, announcement or guided tour is mounted; a deep link or notification tap only navigates and
  lands on nothing but the keypad. `PinModal` is not dismissible (Back does not take it down);
  `callView.setLocked(showPinModal)` keeps the call a bar under the keypad (a tap on the bar never brings the
  full screen over it); nothing of the call reads or moves the hold, so the call's end leaves the keypad. The
  keypad offers no "forgot PIN" reset, no "stay signed in", no PIN recovery, no device restart and no way out
  (no `onClose`, so no "delete my account" link) over a live session.
- Surfaces mounted OUTSIDE the page render are each classified by a test: publish-queue rows and the admin
  maintenance banner are not mounted while held; the share host opens no picker and publishes no
  conversation name to the OS share sheet while held (the share stays pending); the fingerprint enrolment
  offer never runs on a held session (whoever holds the phone could enrol a finger and lift the hold); the
  fingerprint passes the held lock only for an account whose lock is the fingerprint. Route `load` functions
  still run on a navigation while held, harmlessly: they only redirect or read a route parameter, write
  nothing, mark nothing read, and their result reaches no mounted page.
- **The release is only a passed lock** (`passHeldLock`): a PIN the SERVER accepted
  (`verifyPinForHeldLockImpl`: the `pin-check` request, a revoked device wiped as at any PIN entry) or a
  fingerprint proven (`BiometricService.provePresence`, which then records the prompted unlock as any
  biometric unlock does); a refusal keeps the hold. A sign-out releases it, and so does the session's end
  (`endSessionImpl`).

## Open

The readings owed on the Mi 9T and the iPhone 12 with the switch `on` on dev (tracked in the backlog): a
killed app past the 12 h window, Answer, the call joins with the keypad up; hang-up, Back, a tap on the bar
and a notification tap each land on the keypad; the feed never paints before the unlock; an answer on the
locked iPhone opened 40 s later still joins.

## How to verify

`callAnswerUnlockFlow.test.ts` (the decision matrix, every refusal holds nothing, the hold is in place during
the login, a failed login releases it, only a passed lock releases), `callAnswerUnlock.boundary.test.ts`
(layout gates, who may hold and release, the shell's routing, the call bar under the keypad),
`pendingCallAccept.nativeEvent.test.ts`, the server's
`calls.service.spec.ts`, `CallService.p2p.test.ts`, `incomingCallScreen.test.ts`.
