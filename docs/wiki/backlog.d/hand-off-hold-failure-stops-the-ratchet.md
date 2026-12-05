## P2 - a leave whose MLS hand-off hold fails only postpones the background race by about 30 s

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

**What is wrong.** When `holdForHandOff` (or the outbox before it) rejects at a leave, `runLeave`
releases nothing and does not stop the heartbeat, and says so at ERROR (review of #4254). That only
postpones the race: off screen the heartbeat is a 10 s `setInterval` that Android and iOS throttle or
suspend, so the native guard lapses after `FOREGROUND_GRACE_MS` (30 s) and the background engines may
start from the last export while the page still holds MLS work that was never parked. The return's
reload finds the loss as `live-ahead`; it does not prevent it.

**What closes it.** The page stops advancing the ratchet when the hold fails, so a release is always
safe: for instance, the outbox and `BaseMlsService` refuse every MLS operation from the failed leave to
the return's reload (a parked state that needs no mutex), and the leave releases after that. A test in
`screenLifecycle.test.ts` / `BaseMlsService.handOff.test.ts` drives a rejected hold and asserts no
encrypt, decrypt or commit runs before the reload, and that the release then happens.

Where it is described:
[offline-and-weak-network](../frontend/offline-and-weak-network.md#the-pause-follows-the-screen-not-the-visibility-api-184-alpha1-2026-11-29).
