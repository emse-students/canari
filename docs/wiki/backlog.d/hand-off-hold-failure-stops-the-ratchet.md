## P2 - a hand-off hold that rejects across the MLS port makes the leave return unreleased and unparked

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-07: narrowed from "a failed hold only postpones the race" when #4547 closed the in-process half._

**What is left.** In process the hold cannot reject (`holdForHandOff` awaits a resolve-only gate, an
acquirer that only resolves, and a pushed resolver). Across the MLS port (`mlsHostInPage`, and the
SharedWorker host of slice 3) the call is a message: it can reject, and `runLeave`
(`screenLifecycle.ts`, the `handOff` catch) then returns without releasing or stopping the
heartbeat. The page's MLS client is not known to be parked, the native guard lapses after
`FOREGROUND_GRACE_MS` (30 s), and the background engines start from the last export while the host
may still advance the ratchet: `SecretReuseError` at the peer, `live-ahead` at the return.

**What closes it, on the port side.** Either the host answers the hold as a FACT (a rejected call
means "not held", and the host parks itself before it answers), or the leave fails closed on the
remote side (the host refuses every MLS operation from the failed hold to the return's reload). A
test drives a rejecting port hold and asserts no encrypt, decrypt or commit runs before the reload.
No fallback in the page: the fix belongs where the port is.

Where it is described:
[offline-and-weak-network](../frontend/offline-and-weak-network.md#the-pause-follows-the-screen-not-the-visibility-api-184-alpha1-2026-11-29),
[mls-shared-worker](../frontend/mls-shared-worker.md).
