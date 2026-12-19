# Content-free push: WP-W4 as built (envelope wakes, wakeVersion 2)

Part of [content-free-push](content-free-push.md). Split out to keep the page under the budget.

The Android client of the envelope wake. **Switch untouched, nothing server-side changed**: the server
already answered `GET /mls/push/wake?envelopeId=`; this is the declaration and the receiver.

- **The declaration.** `PUSH_WAKE_DECLARED` is now a version per platform (`android: 2`, `ios: 0`).
  The registration sends `wakeVersion` and, beside it, `wake: true` for a server that predates
  versions. The token's `wakeVersion` becomes 2 only once a build carrying this registers.
- **One identity, two sources** (`WakeAnswer.refOf`, `WakeAnswer.Source`). A wake names exactly one of
  `queuedMessageId` (an MLS row, answered `frame`) and `envelopeId` (answered `push`); neither, or
  both, is a server defect logged at ERROR with nothing fetched. The request names the id parameter of
  its source (`WakeAnswer.query`; the server refuses both together), and each source refuses the other's
  answer status.
- **How each envelope type is routed.** The answer is the full push's data map, so it enters
  `dispatchPush` and `routePush` takes it by `type`, in the wake's `WakeOrder` turn: `welcome_request_pending`
  -> `runSerializedWithWakeLock("welcome_bg")` -> `processWelcomeRequestBackground` (the full background
  admission, in arrival order with every other push); `social` and `form_reminder` -> the simple
  notification branch (reactions and join asks are `social`); `channel` -> `handleChannelMessage` on the
  lane; `channel_read` -> the cancellation on `WS_NOTIF_LANE`. `WakeAnswer.ENVELOPE_TYPES` lists exactly
  these; a type outside it is refused at classification (`push-unknown-type`, ERROR) because it would
  fall through `routePush` into the MLS decrypt ladder. `pushWakeCompiled.test.ts` asserts every entry has
  a `routePush` branch. `call_ring` and `call_ring_end` never travel as envelopes.
- **In front the envelope is still fetched**: a wake names no kind, and a post, a form reminder and a
  salon read act in front (`ForegroundGuard`), which only the fetched type can tell; `routePush`'s guard
  then drops what must not act. A queued row keeps its early return (the WebSocket drains it).
- **The account is bound at arrival and asked at dispatch** (`WakeAnswer.sameAccount`): a switch in
  between drops the map at WARN `[PUSH_WAKE] account-switched`, so a welcome request is never admitted
  against the other account's state. A held envelope is checked the same way at replay.
- **A held envelope is replayed** like a queued wake (a server that never answered, or a window that
  closed): the same store, job, pass and `WakeOrder` ticket; `HeldFrames.WakeStep.Dispatch` runs the
  replayed answer through `dispatchPush` instead of an MLS decrypt, and a visible one's "could not be
  loaded" line is withdrawn as a drawn one's.
- **What it does NOT change in the measure (G6).** The device report (`X-Canari-Wake-Report`) counts the
  visible MLS wakes only: an envelope wake bumps none of `received`, `foreground`, `held`, `failed`,
  `recovered`. The server counts an envelope under its own code (`envelope` in `push_wake_daily`,
  already the case since WP-W3), so `message/visible` and `message/silent` read as before. An owed
  report still rides an envelope fetch (the server counts it on that route too), which only delivers
  counts of earlier MLS wakes sooner.
- **A drawing envelope is dispatched once, by its id; the admission is not ledgered** (reviews of
  #4963). The ledger sits in the DRAWING branches of `routePush`, never in `dispatchEnvelope`, because
  only the branch knows when the work ended: `WakeAnswer.ledgered(type)` is `social` (a reaction
  included), `form_reminder`, `channel`. The claim is taken INSIDE the work's own thread or lane task
  (one that never starts leaves none) and settled exactly once on every exit, in a `finally`:
  recorded when the work ENDED, given back when it threw. Social ends when the banner was posted or
  notifications are off for the app (a final decision; a throw is not). A channel push returns a
  `ChannelEnd`: `ENDED` (a banner, or a deliberate non-draw: foreground, read elsewhere, already
  alerted), `NOT_ENDED` (claim given back), or `HANDED_ON` when it re-queued itself behind a Welcome
  and the LANE TOOK the re-queue (the requeued run owns the claim; a refused submit returns
  `NOT_ENDED`, so nothing stays BUSY). A generic banner posted while the seed is late is a draw: the
  held frame redraws it in place (`supersedes = stamp`), so a refused redelivery adds no second banner.
  The claim is never a "done": a process that dies mid-work leaves a claim another run re-takes.
- **`welcome_request_pending` and `channel_read` are NOT ledgered, so a redelivery and a replay always
  run them.** The admission is idempotent by construction: the Add is staged in `mls.bin`, one Redis
  add-lock serializes it, and the server accepts one commit per epoch, so a second run finds the member
  already staged or already added and does nothing; the full push had no ledger either and already ran it
  once per delivery. A salon read is a pure cancellation.
- **An admission that could not run is KEPT, and its lane owns its end** (2026-12-19). The dispatch of a
  welcome request settles no held copy (`EnvelopeRun.HANDED_TO_LANE`, `Replay.ON_LANE`); the run settles it when
  done and holds it, as a silent envelope wake replayed by an event with no job, when the process was warm or the
  server never reached ([admission hold](../services/chat-delivery-mls-background-welcome.md#a-request-that-could-not-run-is-kept-never-dropped-2026-12-19)).
- **One table of types** (`WakeAnswer.ROUTES`): `ENVELOPE_TYPES`, `ledgered` and `dispatchVerdict` all
  read it. `routePush` (a chain of `msgType ==` tests) cannot, so `pushWakeCompiled.test.ts` asserts its
  branches name exactly the table's keys.
- **Envelope ids have their own book** (`DrawnWakes.Book.ENVELOPES`, `envelope_draws.json`, capped at
  200) beside the message book (`wake_draws.json`, 500): a burst of envelopes can never evict a message
  id, and both caps are asserted in `HeldFramesTest`. A live success settles a held copy of the same
  envelope (`supersedeHeldWake`), so "copy A held, redelivery B succeeded, A's replay" cannot draw
  twice. The notification tag = `envelopeId` of the plan is not built: the ledger is what dedupes.
- **A held VISIBLE envelope is cleared by a PROVEN foreground session, never by a resume** (second
  review of #4963). A resume proves nothing: the app may open offline, or stop at the PIN gate, and a
  settled wake would be a notice lost for good. The proof is a registration the server ANSWERED (it
  sweeps the server's envelopes) in the SAME foreground session: the page asks `canariWakes.begin()`
  before sending (a counter bumped at every `onResume`), and calls `canariWakes.proven(begun)` only when
  the answer came with a row written (`PushNotificationService`, `wakeSession.ts`; a skipped, failed or
  superseded registration proves nothing, and a registration needs the unlocked session, so the PIN gate
  never proves). Native accepts it only if `HeldFrames.sessionProven` holds (same session, in front,
  phone unlocked), then `HeldFrameWorker.sessionProven` settles the held envelopes that would draw
  (`clearedBySyncedSession`). The SILENT admission is never cleared. `takenOverByApp` (the resume)
  cancels the jobs and settles nothing; the "could not be loaded" line is withdrawn there only while no
  envelope wake is held (`retireWakeLine`), else with the proof. No timer, no heuristic. A registration
  skipped because nothing changed (a WARM resume) sends nothing and proves nothing: the wake then
  replays when the app leaves the front, at worst one banner for content the app already showed. No
  safe second proof exists today: the one authoritative read the page makes in that session, the
  notification bell's list (`postNotifStore.load`), has no row for every social push (a live start, a
  join request have none) and none for a salon message, so clearing on it could lose a notice. Left
  documented, not guessed.
- **What the proof settles, and what keeps the line** (third review of #4963): only the wakes held
  BEFORE the session's `begin()`, by a durable hold sequence (`HeldFrame.seq`, bumped at every hold,
  recorded by `canariWakes.begin()`, compared as `seq <= beforeSeq`; a redelivery takes the newer
  number), never a clock. The "could not be loaded" line stays only while a held VISIBLE envelope
  wake is (`HeldFrames.visibleEnvelopeWakesHeld`): a held silent admission draws nothing, so it never
  keeps the line up.
- **The failure line of an envelope** (`WakeAnswer.failureLine`, decided at failure time). In front: none
  (the full push was dropped silently by the foreground guard, and the open app has the content), but a
  network failure still HOLDS the wake - in code since 2026-12-19: `HeldFrames.admission` refuses only a
  queued MLS frame in front (the app's drain reads those rows, never an envelope), and an envelope wake is
  held WITHOUT a job (`HELD_FOR_HANDBACK`), replayed by `handBack` when the app leaves the front or settled
  by `sessionProven`; before, the hold was refused and the push was lost ([reading](../device-readings-wp-w4-2026-12-19.md), step 6). In the background: drawn on the SILENT channel (ANY failed background envelope line is quiet, unmuted conversations included), because an
  envelope wake carries no `notifLevel` (it names no kind, so the server cannot say whether the
  conversation is muted or mentions-only) - a muted conversation never rings. No level was added to the
  wake, so what Google sees is unchanged. A queued row keeps its level.
- **A replay reports what happened** (`HeldFrames.Replay`): `UPGRADED` (a notification was drawn),
  `HANDLED` (dispatched, nothing drawn: an admission, a salon read, a silent push), `GONE` (drawn by an
  earlier copy, or signed out), `DRAWING` (another copy is dispatching it), `FOREGROUND` (the app is in
  front and the type does not act there, `ForegroundGuard`: kept for the hand-back). The "could not be
  loaded" line is withdrawn for every verdict that made it false.

### Who writes `push_context.json`, and when (2026-11-07)

Every background reader - `MlsContextLoader.readPushContext` (Android), the NSE and `canari_push.mm`
(iOS) - needs `userId`, `deviceId` and `baseUrl`; the device key is in the keystore, not the file.

| Event | Writer | What the file holds after it |
|---|---|---|
| Every sign-in, PIN **and biometric**, once `mls.bin` is saved | `store_push_context` (`TauriMlsService` init) | the whole session: `userId`, `deviceId`, `baseUrl`, `pushToken`, `locale`. A PIN sign-in also writes the key to the keystore; a biometric one passes `deviceKeyB64: null` and leaves the entry it read alone |
| A device-key change | `store_push_context` (`changeDeviceKeyImpl`) | the same, with the new key |
| A device id minted or restored | `store_device_identity` | patches `userId`, `deviceId` only |
| A language change | `set_push_context_locale` | patches `locale` only |
| A sign-out | `end_push_registration` (`keep_device_context_only`) | `userId`, `deviceId`, `locale` - **no `baseUrl`, so every reader finds no session** |
| An account deletion | `remove_user_push_files` | nothing |

**The defect this table closes (owner's Android report, `1.6.6`, production).** Until 2026-11-07 the
init skipped `store_push_context` whole when it had no key in hand - the biometric path - so the only
sign-in that rewrote the file was a PIN one. A sign-out strips the file (above, since #2302,
`v1.4.1`); a phone that signed out and came back by fingerprint kept the stripped file, and every
push since was the generic "Nouveau message de ..." banner: no decrypt, the worker enqueued for
nothing. The owner's log shows two sign-outs and only biometric sign-ins after them, and its last
background-decrypted message injected from the FCM cache sits BEFORE the first sign-out. iOS took
the same path with Face ID: the NSE requires `baseUrl` too.

**A refusal now says which.** The Android readers logged `push_context.json absent or invalid` for
two different defects; `PushContextVerdict` (`fr.emse.canari.push`, unit-tested in `android-tests`)
classifies at the read: `absent`, `unreadable (<exception class>)`, or `invalid: <fields> missing`,
with `(the shape a sign-out leaves - no sign-in rewrote it)` when only `baseUrl` is gone. The iOS
readers say the same words: `pushContextRefusal` in the NSE, `CanariPushContextRefusal` in
`canari_push.mm`, both read only on the failure path, and neither changes what the reader does.

**The write is fenced on the sign-out generation.** `TauriMlsService.storeSessionPushContext` is the
one JS call site of `store_push_context`. The write is chained on the `mls.bin` save and on a token,
so a sign-out can land between the request and the write. It would then put `baseUrl` and the bearer
back for the account that left, after `end_push_registration` stripped them. Only the FCM service
honours the signed-out mark: the workers, the boot receiver and the notification actions would act
for that account again. An account switch in the same window would pair A's ids with B's token.
So init captures `signOutGeneration()` (`auth.ts`) at ENTRY, and the write is dropped, with a line,
if the generation has moved by then. On the native side, `deviceKeyB64: null` is the ONLY "no key"
case: an empty or blank key is refused at ERROR (`session_key_of`, `push.rs`) rather than taken for a
biometric sign-in.
