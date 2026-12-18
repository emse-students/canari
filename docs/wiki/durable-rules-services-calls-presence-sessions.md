# Rules: calls, presence and sessions

Calls use WebRTC through the SFU (`call-service`, Rust) with end-to-end encrypted media frames; presence says which devices are connected to the chat gateway; sessions are the refresh-token logins of every app. Newcomers should know that "is it connected", "is it encrypted" and "is it logged in" each have a durable fact behind them, and that most defects came from reading a nearby proxy for that fact.

## Where the code is

- `frontend/src/lib/services/CallService.ts`, `frontend/src/lib/utils/callVideo.ts`, `callNoiseSuppression.ts`, `callStats.ts` - the client call stack; `apps/call-service/src/main.rs` and `apps/call-service/e2e/` - the SFU and its rig.
- `apps/chat-gateway/src/state.rs` (`remove_session`), `handlers.rs` (`classify_socket_error`, `SocketEnd`).
- `apps/core-service/src/auth/` (`auth-sessions.service.ts`, `auth.controller.ts`); `frontend/src/lib/services/authSessions.ts`; `frontend/src/lib/composables/session/endExpiredSession.ts`; `frontend/src/lib/stores/auth` (`signOutGeneration`).

## Rules

### Sessions

- **A cookie whose content is the identity it claims is not a credential, it is a form field.**
- **A replayed rotating token is two holders of one cookie: revoke the session, with a grace, settled in one conditional `UPDATE`.** The grace ends on a fact, never a clock: the previous token is answered until the current one is proven received (the first use of the access token minted beside it, which the client publishes only once its refresh token is durable). A fixed clock signs out phones suspended mid-rotation; "until the current token is presented" collapses into "one generation behind is always fine" and lets two holders run in lockstep. See [sessions](sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02).
- **A server-side fix gated on a client declaration reaches no client already installed.** Ask whether the wider rule gives an undeclared client anything a declaring one (or a thief) cannot already get; if not, apply it to all and keep the declaration as a log label. See [sessions](sessions.md#one-rule-for-every-client-the-declaration-is-a-label-2026-12-06).
- **Ask both "can this engine keep a cookie" and "can this deployment issue one it would keep".** `SameSite=None` needs `Secure`, which needs TLS, so a plain-HTTP stack can issue only `Lax`, and a `Lax` cookie cannot be set in a third-party context; a native shell's page is third-party to its API by construction. When a client logs in and then logs itself out, compare its page origin with its API origin and what the API's scheme lets the server issue. See [sessions](sessions.md#the-credential-a-client-carries-itself).
- **The access token names the user; only the refresh credential names the login, so every request answered from the session carries it the way the platform does.** On a native shell that cannot keep the cookie it travels in a header, on every session endpoint of `authSessions.ts`, because the server's cookie fallback reads a value the client stopped maintaining. `bindCurrentSessionDevice` is the only writer of `auth_sessions."deviceId"` and `revokeOtherAuthSessions` hands the server the id to keep, so an unresolved session breaks both. The access token's `sid` is a label binding push registration to a session; it authorises nothing. Enumerate by what the server reads, never by which call felt session-shaped.
- **An empty signing key fails open or closed; decide explicitly.**
- **Rotation makes durability part of the protocol.** Force the write where the rotation happens and await it; on Android the cookie jar reaches disk only on `CookieManager.flush()`.
- **A dead session is an answer.** Never retry the request anonymously (otherwise "you are logged out" renders as "there is nothing here"); reach the verdict in one place.
- **A one-shot announcement and a late subscriber race.** Replay the verdict to whoever registers after it, because a fallback never does everything the real handler does.
- **A one-shot guard covers only the part that must happen once.** "Has a logout already run" is true once per expiry; "does this submit need its modal closed" is true every time. One flag for both left a PIN modal no correct PIN could answer.
- **An error seam that offers a retry is used only where there is something to retry.** `onLoginFailed` binds to a PIN prompt, `onSessionExpired` to a logout and redirect; pick the seam by what the user can do next.
- **A sign-out drops the local identity before its first `await`, and nothing may put it back.** Otherwise the "stay logged in" vault logs the user straight back in. A sign-out generation (`signOutGeneration`) drops any refresh answered during it: order and a counter, never a timer. See [auth](frontend/modules/auth.md#one-sign-out-sent-two-logouts-and-the-vault-logged-the-user-back-in-during-it---fixed-2026-10-17).

### Presence and the gateway

- **The presence key is per device; every removal is per connection.** Two tabs are one device, so a deleter discounts its own connection and checks for survivors. `AppState::remove_session` is the one form of that question (it returns whether another live connection remains); a second call site writing its own is the bug.
- **A connection is identified by `conn_id`, never by `is_closed()`.** An aborted send task still reports open until the runtime drops its receiver.
- **Presence answers "is a socket open", not "can this device be given what it asked for".** A cold-started client has authenticated HTTP before it has a WebSocket. The reachability of a rendezvous requester is carried by the request (it arrived and named its answerer) and is never re-derived from a socket at answer time. See [services/chat-delivery](services/chat-delivery.md).
- **Classify a socket end, never demote it.** A browser reload sends no close frame and is the ordinary end of a web session; it logs at `info!`, not `ERROR`. `classify_socket_error` reads the boxed `tungstenite::Error` as a variant through `source()` and `downcast_ref`. Enforced by: the unit tests in `handlers.rs`.
- **A predicate is exactly as wide as its measurement.** `ConnectionClosed` reads like a goodbye and stays a fault until someone observes otherwise (a test asserts it).
- **Reading a type across a crate boundary owes a signal.** The un-downcastable case is its own outcome (`SocketEnd::Unreadable`), logged at a level that accuses and names the cause, so a dependency bump cannot silently reclassify every end.
- **A forgiveness list is deleted, not emptied.** An empty one invites forgiving the next ERROR instead of classifying it.

### Calls

- **`visibilityState` is the webview's opinion, never the app's state.** A killed iPhone app launched by PushKit holds its page `visible` until it has been active and left; carry the native fact (the handover, a loaded manager) to where the decision is made. See [frontend/modules/calls](frontend/modules/calls.md#the-iphones-answer-never-joined-and-its-decline-never-left-152-alpha2-2026-10-31).
- **An app in front is not a page that rings.** The page rings from the caller's invite on an open gateway socket; at the PIN gate there is none. The native ring stands back only on the page's own statement that it holds the socket, voided by every new document; a loaded MLS manager is no answer, it outlives its page.
- **An E2E transform is assigned in the task that created its sender or transceiver, and "attached" is never evidence of "in the path".** Chromium short-circuits a transform assigned a task late, for good; a bare sender created by `setRemoteDescription` stays short-circuited even if `addTrack` reuses it, so `ontrack` arms the sender and a camera goes on a fresh `addTransceiver`. Key the worker before the first track (no `await` of `keyReady` between `addTrack` and the assignment). Claim E2E only from frames the worker encrypted and decrypted per peer connection, and end a call whose packets of a kind cross the network while no transform saw a frame of it. See [frontend/modules/calls](frontend/modules/calls.md#call-e2e-bypass-mi9t-2026-10-20---chromium-short-circuits-a-transform-assigned-one-task-late).
- **The microphone's noise-suppressed output is sent only on proof it renders.** After the worklet's first processed quantum and while its audio context runs; the raw capture otherwise. Every change is a `replaceTrack` on the same sender, so the E2E transform stays in the path. A pipeline that cannot load is a WARN with its cause and an `ns_fallbacks=` count in `[CALL_REPORT]`, never a failed call.
- **Encrypted video keeps its codec's payload header in clear, and the call is held to the one codec the transform frames.** The depacketiser reads that header before the receiver transform. VP8 keeps a clear prefix (10 bytes on key frames, 3 on delta) bound as AES-GCM additional data; every video transceiver, the peer-created one too, gets `setCodecPreferences` to VP8; an engine that cannot is refused video. The layout is decided by the codec the transceiver is held to, told to the transform at creation, never by the engine's frame metadata (WebKit names no codec).
- **A failure seen in halves is attributed by the one witness that sees both.** The SFU's record carries what separates causes it cannot itself distinguish, one line per socket.
- **`duration_ms` alone cannot say whether a call happened.** Read it next to `connected_ms`; `connected_ms=-` is a statement, not a missing value.
- **A disposition is set once, first cause wins.** Recording the last event hides the cause.
- **Log counts at the end of negotiation, never a line per candidate,** and build the terminal ICE line from the same helper as the record.
- **A per-device guard on a fan-out reports a fleet fault when the fault is ours.** Check the common dependency once before the loop, and never `break` out of a fan-out that returns a count.
- **Dropping an `RTCPeerConnection` is not closing it.** webrtc-rs holds the TURN allocation until told to let go, so a "session end" line must follow the real close.

## See also

- [sessions](sessions.md), [frontend/modules/auth](frontend/modules/auth.md)
- [frontend/modules/calls](frontend/modules/calls.md), [services/call-service-record](services/call-service-record.md)
- [services/chat-gateway-presence](services/chat-gateway-presence.md#presence), [services/chat-gateway](services/chat-gateway.md#how-a-socket-ended-and-why-the-level-of-the-line-depends-on-it), [services/chat-delivery](services/chat-delivery.md)
