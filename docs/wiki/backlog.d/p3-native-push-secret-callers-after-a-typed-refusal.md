## P3 - the iOS callers of a PushSecret route are not shown to stop, or drop the secret, on the typed 403 `push_secret_rejected`

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

The server answers a refused PushSecret with a typed 403 (`push_secret_rejected`), and the Android
drain stops on it (`QueuedSendAnswer.kt`, `CREDENTIAL_REFUSED`). The other callers were read on
2026-12-06 and none is shown to do the same: the notification extension (`NotificationService.swift`:
wake, fetch-proto, avatar, media and the commit catch-up all test `status == 200` and drop the rest),
the app's `canari_push.mm` (the wake fetch, the commit fetch, `refresh-token`) and `MainActivity.kt`.
No frontend TypeScript or Rust code sends a PushSecret, so those two are not callers.

Each of those is one request per EVENT (a push, a launch, a token rotation), not a loop, so the
production count of `reason=no_stored_secret` is bounded by events, and the server now says a
session-ended refusal ONCE per device until the device registers again (ledger kind
`push_secret_refused`, [chat-delivery](../services/chat-delivery.md#the-production-log-of-2026-12-06-which-lines-are-expected-which-were-repeats)).
A refusal for a device whose session LIVES stays a WARN on every call.

**What would close it:** each iOS caller reads the typed `error` on a 403 and stops its run (and the
app clears the stored secret, as a sign-out does), with a native spec; nothing here could be compiled
or run in the pull request that filed this. **The reading that settles whether it matters:** over a day
of production, the count of `reason=no_stored_secret session=live` lines by `build=`, and whether one
device repeats.
