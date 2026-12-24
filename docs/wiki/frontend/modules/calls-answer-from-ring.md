# Calls: an answer or a decline given on the native ring

Part of the [calls module](calls.md). The ring itself is in [the native ring](calls-native-ring.md);
the wait for the call's group after the tap is in [the answer joins on its own
group](calls-answer-group-current.md); answering past the app lock is in [answering without the app
lock](calls-answer-without-app-lock.md).

## The answer is the whole answer

The caller's MLS `call_invite` is a TRANSPORT frame, handed only to a device online when it is sent
(`TRANSPORT_SKIPPED_OFFLINE`: no row, no push). A phone the native ring reached was closed by
construction, so it never gets the invite: the answer must not wait for it. So:

- The conversation, the call, video and the caller come with the server's `call_ring` and ride the
  answer. Every rule the invite's admission applies in the app (`calls_mode`, the conversation's
  permission, blocks) the server applied before it rang. The room token `acceptCall` asks for first
  applies them AGAIN and is the authority on lateness: a closed window, or a ring the server recorded as
  ended (`call:room:<id>:ring_ended`), is its `410`; a block set since is its refusal.
- **The native answer is carried by a private intent, never a public URL.** The ring's facts are recorded
  natively when it rang and reach the web view through ONE door, `pending_call_accept.json`, drained by
  `read_and_clear_pending_call_accept` (same command on both platforms: at mount, on a signed-in resume,
  on a visible resume still at the PIN gate, and on iOS when the native handover says an answer waits,
  `canari:call-accept`).
  - **Android** (`CallRingAnswer.kt`): the ring records its facts (group, call, caller, video, the
    instant it rang) under a per-ring nonce in app-private preferences; the Answer intent carries only
    the call id and that nonce as extras. `MainActivity` (`onCreate`, `onNewIntent`) checks the nonce,
    forgets the record and writes the file from the RECORDED facts with the instant of the tap,
    atomically. A dismissed or ended ring forgets its record.
  - **iOS**: CallKit's answer writes the file natively; the link it opens is navigation only.
  - **A link navigates and never answers**: `hooks.client.ts` reads no answer from a URL (a parameter
    that looks like one is logged and ignored).
- `pendingCallAccept.ts` hands the intent to the session AT ONCE (as soon as it is held and
  `CallService` has registered) and the call screen shows, connecting. The file carries the native
  instant of the tap (`acceptedAt`); an entry without one is no answer, so a replayed intent is never
  stamped fresh on drain. The pending gate holds ONE answer: one of another call is refused while the
  first is fresh, and a sign-out drops it (`clearPendingCallAccept` in `forgetAccount`).
- `CallService.answerFromSystemSurface` joins: the same call already past `incoming` (a duplicate) -
  nothing, debug log; already ringing the same call - accept it; the ENDED summary - cleared first; in
  another call - dropped, WARN (only the user may drop a live call); otherwise the facts are set, the state
  is `incoming`, `acceptCall` runs. An invite arriving afterwards meets the call it already is
  (`yieldToOrAnswerBusy`: same callId, ignored).
- **One clock, deciding nothing the server decides**: `MAX_PENDING_AGE_MS` (2 min from the native tap)
  bounds how long a drained tap waits for a session to register. A sibling device answering after this
  one gets the `410`: the answering device asks for its token BEFORE it ends the ring as `answered`.
- **The answer reaches the server at the tap** (so a late open does not lose the call):
  `POST /api/mls/push/call-answered` (PushSecret, off the main thread; Android's
  `CallRingAnswer.takeAnswer`, iOS's `performAnswerCallAction`) for the user the PushSecret PROVED, never
  the body's. `CallsService.noteAnswerOnRing` records it in `call:room:<id>:answered_on_ring`
  (`userId -> joinBy`, `HSETNX` + `PEXPIRE` in one transaction: the first tap stands, the hash dies with
  the room's binding), refused like `room-token` by the SAME `refuseJoinOf` (blocks, review cohort, and for
  a group call the device's registered `push_tokens.groupCallVersion`), plus the caller itself and a tap
  after the window or an ended ring (410). `room-token` then honours that user until `joinBy`
  (`CALL_ANSWER_JOIN_SEC` = 90 s after the tap). The CALLER, when its window closes with nobody in the
  room, asks `GET /api/calls/answered-on-ring` and re-arms its ring for exactly the `waitMs` answered;
  a failed read is no answer, the call ends missed, said as a warning.
- **Rejected**: asking the still-ringing caller to resend the invite (a new frame, a round trip, and
  earlier builds never answer it); the server keeping the invite for the devices it rang (it cannot
  classify a ciphertext as an invite, and a stored invite outlives its call).

## A decline on the ring reaches the caller

The native Decline (`CanariNotificationActionReceiver.handleCallDecline`, which `IncomingCallActivity`
fires too, and CallKit's `performEndCallAction`) sends the frame the in-app Decline sends: `CallMsg {
hangup, end_reason = DECLINED }` (`build_call_hangup_app_message`, `proto_fields.rs`), encrypted by the
background MLS path and posted ONCE (`sendTransportFrameNow` / `CanariSendCallDecline`): silent, not
durable, never through the outbox mirror (a hangup replayed after its call ended means nothing). A
failure is logged and the caller rings out.

- It is the quick-reply send path: `encryptQueuedMessages` -> `send_messages_background_with_key` under
  the MLS state lock, state saved BEFORE any ciphertext leaves, a group with an unsettled staged commit
  held (`commit-pending`). Both consequences are a DROP, never a queue: a held group, or a save refused
  because the foreground guard is live (`background_write_mls_bin_compare_and_swap` refuses while the
  foreground heartbeat is fresh, the whole batch discarded), sends no decline - logged, the caller rings
  out. A queued hangup could outlive its call.
- **A server-side cleartext typed decline was weighed and not taken**: the hangup CAN be sealed without
  the PIN (the background key is in the Keychain, `AfterFirstUnlockThisDeviceOnly`), so a second path
  would be a fallback beside a primary that works, and one more fact handed to the server in clear.
- **On iOS an End after Answer ends the call for real**: CallKit's End on an answered call removes
  `pending_call_accept.json` if it names that call (`CanariCancelPendingCallAccept`) and sends the same
  hangup. No in-memory intent can exist to cancel: the page is told only at the handover.
- The callee's OTHER devices ringing natively keep ringing to the window (`ring-end` needs a session
  token a receiver does not hold); an in-app sibling stops on the hangup and a sibling's later answer is
  refused by the room token (`410`).

## The iPhone: PushKit launches in the background, WKWebView stays "visible"

PushKit launches a killed app in the background and WKWebView loads its page `visible` and keeps it so
(`view visibility state changed 0 -> 1` at launch, no change back until the app, having been active,
leaves). Two consequences, each fixed at its cause:

- **No drain after the Answer**: no `visibilitychange` fires when the app comes to the front, so the
  resume drains never run. The Answer's link is navigation-only (no `acceptCall`), so the native side TELLS
  the page at the handover: the `didBecomeActive` observer that ends every answered CallKit call
  `AnsweredElsewhere` then queues, on the same main queue, `CanariTellPageOfPendingCallAccept` (if the
  file exists, the page gets `canari:call-accept` and drains it, `listenForNativeCallAccept`; a page not
  loaded drains at mount). NOT at the Answer: until the app is active a CallKit End may still cancel the
  answer. Android tells a live page the same way when `MainActivity.onNewIntent` takes an answer
  (`pushCallAccept`).
- **The decline's write refused**: at the PIN gate the page's 10 s foreground heartbeat held the guard, so
  the hangup's ratchet save was refused and the batch handed out nothing. **The heartbeat holds the guard
  only over a loaded manager** (`heartbeat_foreground_guard`, `concurrency.rs`; the fact is
  `live_manager_flag`, this process's, not `visibilityState`, the WebView's opinion). The MLS state is
  NOT sealed behind the PIN (the background key copy is in the Keychain), as the extension and the quick
  reply use. Any `ok=false` names Rust's reason in the native line.
- **CallKit shows the answered call as connected while the caller still rings: accepted.**
  `CXAnswerCallAction` is fulfilled at once; the join waits on Face ID, the open and the PIN (an
  unbounded human step), and an unfulfilled action is failed by CallKit on its own deadline, which would
  end the call under the user. The handover ends the CallKit call the moment the app is in front.
- **Named limitations.** A page that MOUNTS between the Answer and the activation drains the file at
  mount, so an End in that window removes the file but not the held answer. A launch that signs in by
  itself (biometrics with no prompt due, or "stay signed in" on a hardware-held key) loads a manager in
  the background and still refuses the native Decline
  ([backlog](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p2---a-callkit-decline-is-still-refused-for-a-user-whose-launch-signs-in-by-itself-review-of-2782-2026-10-31));
  an old-PIN recovery's blind install can erase a background write made during its PIN check
  ([backlog](../../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---an-old-pin-recovery-installs-bytes-it-read-before-the-pin-check-with-no-compare-under-the-lock-review-of-2782)).

## An open app at the PIN gate rings on CallKit

"The app is in front" is not "the page rings". The page rings from the caller's MLS `call_invite`, which
the server hands only to a device whose gateway socket is open; at the PIN gate the socket is not open
yet, so no invite and no in-app ring. The native ring must therefore stand back only when the PAGE rings.

- **The fact carried: whether the page holds the gateway socket** (`page_ring.rs`). The page states it at
  the one seam holding its socket (the setter of `TauriMlsService.ws`) with the synchronous command
  `set_page_gateway_socket`; a change is reported, a repeat is not. Each `TauriMlsService` states under its
  own holder id and the page rings while ANY holder holds a socket (an account switch cannot erase a
  statement). A document that starts loading voids every statement; on iOS a dead web content process
  clears them too. The native ring reads it next to the platform's: `foregroundPageRings()` (Kotlin,
  `isInForeground && nativePageRingsInApp()`) and `CanariForegroundPageRings()` (Objective-C). The
  foreground guard of `onMessageReceived` lets `call_ring` through (a ring touches no `mls.bin`).
  - a signed-in page in front holds the socket: the native ring stands back, the overlay rings from the
    invite, one ring;
  - a page at the PIN gate holds none: Android posts the CallStyle ring, the iPhone reports to CallKit and
    leaves it ringing; Answer goes through the private answer above;
  - an app in the background rings natively.
- **Not taken**: a loaded MLS manager as the fact (it outlives its page: a full document load over a warm
  manager drew the PIN gate with the manager still loaded and no socket); an in-app ring at the gate with the
  answer held until the unlock (the page has nothing to ring from).
- **The iPhone answers from an active app**: a CallKit answer while Canari is already active is followed
  by no `didBecomeActive`, so the handover (`CanariHandOverCallsToPage`) runs from
  `performAnswerCallAction` itself, after the file is written.
- **The handover never ends an unanswered ring the page cannot ring.** The second fact, stated from where
  it is known: the call the page's `CallService` is `incoming` on (`set_page_ringing_call`), re-judged on
  every move of `callState` AND every write of `currentCallId`, per-instance holder, withdrawn by
  `retireFromPageRing` (`CallService.retire`). The handover ends an unanswered ring only when
  `canari_ios_page_rings_call(callId)` says the page rings THAT call (a Control Center pull or an
  expanded banner swiped back must not end a CallKit ring that is the call's only one). The socket fact
  still decides whether the native ring stands back when a push arrives.
- **A ring the active page takes over ends its CallKit twin**: when `set_page_ringing_call` records a
  call the page STARTS ringing, Rust calls the listener `CanariPageStartedRinging`, which on the main
  queue with the app active ends that call's UNANSWERED CallKit ring `AnsweredElsewhere`. An answered call
  is the handover's; an inactive app is judged at its activation. The listener is REGISTERED by
  `CanariCallKitSetup` (`canari_ios_set_page_ringing_listener`), never linked: the Rust library is also in
  the notification extension, where `canari_push.mm` is not.
- **A statement from a previous document is ignored.** The page MINTS its generation: its first native
  call as its module loads (`page_ring_document`) moves the generation on, clears every statement and
  returns the new value (a dead web content process too). Every statement names it and waits behind the
  ones before; one naming another generation is logged and ignored; a failed ask is asked again at the next
  statement. (Moving it on at the page-load event was wrong: on Android `onPageStarted` can run after the
  new page's first JavaBridge call.)
- **A record never outlives its call**: `CanariAnsweredUntilTold` keeps an answered call's facts past the
  ringing entry only until the tell, so an End between the handover's end and the tell still cancels the
  answer; every other end drops it.
- **An answered call is never ended `Unanswered`**: past the ring's deadline (the server's `ringUntil`, or a
  LOCAL 60 s on the FCM ring, `kCallRingTimeoutSec`) a call answered on CallKit but not taken over by the
  page is ended `Failed` (`CanariEndCallKitCallAtRingDeadline`); its join would be refused (`room-token`
  410). Its pending accept is kept so the page, once opened, joins if the server still lets it.
- **Named limitations.** A socket counted as held that rings nothing (a connection that died without a
  `Close` counts as held until the heartbeat kills it, up to ~30 s; an invite at an epoch the page cannot
  decrypt yet reaches the page and rings nothing). Narrow double-ring windows (a socket opening between the
  push and the invite): either surface's answer joins the same call and its ring-end stops the other.
  A page at the gate over a warm manager still refuses the native Decline (the heartbeat holds the guard).

## How to verify

`page_ring.rs` (statement, page load voiding it, holder sets, ringing call, stale document, generation
wrap, listener told once), `pageGatewaySocket.test.ts`, `CallService.pageRing.test.ts`,
`CallService.p2p.test.ts` ("an answer on the native ring, no invite ever delivered"; a `410` toasts and
starts nothing; a duplicate starts nothing), `CallService.answerFromRing.test.ts`,
`pendingCallAccept.test.ts` (no instant, no answer; a link never answers),
`calls.service.spec.ts` (the `410`, the sibling, an answer given on the native ring), and the text pins of
`incomingCallScreen.test.ts` (nonce, private file, no answer in a link, the guard, the active-app
handover). On the bench: Mi 9T in front on the keypad rings (heads-up) and signed in rings ONE overlay;
iPhone at the gate rings CallKit, a Control Center pull keeps the ring, Decline ends the caller's ring
(`decline call=... sent=1`, record `declined`).
