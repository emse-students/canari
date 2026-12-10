## P2 - a callee whose app is in the foreground with a dead chat socket rings nowhere

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Read from the owner's call log of 2026-11-29 (server side). When the callee's app is in the
foreground, its page claims the ring and the native ring stands back (`foregroundPageRings()` in
`CanariFirebaseMessagingService.kt`, `pageGatewaySocket.ts`). If that page's chat socket is dead or
reconnecting during the ring, the invite is answered `TRANSPORT_SKIPPED_OFFLINE`
(`messaging.service.ts`) and no surface rings: not the page (no socket), not the native ring (it stood
back). Same class as the PIN-gate case in [calls](../frontend/modules/calls.md): a claim made by the
page must be backed by a live socket, or the native ring must not stand back.

**What closes it:** first a reproduction - the peer's exported log of that call, or the bench (the Mi
9T toggled to airplane mode and back during a ring, app in the foreground); then the claim is tied to
the socket's state (the page claims only while its socket is open and releases the claim on a close),
with a test that a ring arriving while the claiming socket is down rings natively.
