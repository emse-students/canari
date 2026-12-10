## P2 - a re-seal killed half way leaves stores under a key nothing derives (2026-12-02)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

When a PIN is reset elsewhere, a live web or desktop session re-seals its history under the new PIN
from the old key it holds in memory
([decision](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).
An interruption inside the session is retried from that held key. A KILL of the page or app after
data moved loses the key, though, and so does a RELOAD the app itself starts. The stores not yet
moved then stay under a key no PIN derives (the old salt is gone). The app reloads the leader on
three paths:
- the demotion after a freeze or a back-forward cache restore (`useChatSession.svelte.ts`);
- the promotion reload;
- `goStale` (`db/deviceKeyGate.ts`), when another tab changes the device key.

The cross-tab marker (`resealOwedLock.ts`) dies with the tab, so after any of these the gate offers
the restart again.

The fix: before the move, persist the old key wrapped under the new key, beside the state. A new-PIN
unlock that finds the wrapped key unwraps it and finishes the move with `performPinChange`. The
wrapped key is deleted once the move has finished.

Owed:
- the wrap format, read by an at-rest reader in the same commit;
- the unlock hook that finishes the move;
- a test that kills the move between the stores and the MLS step.

This weakens nothing: the wrapped key is no easier to open than the stores themselves, since both
need the new PIN.

**Not supported, stated here:** a SECOND reset elsewhere while a re-seal is interrupted. The stores
then sit under the old key and under the first new key (`K_partial`), and the session holds only the
old key. Moving from both keys at once needs the held set `{K_old, K_partial}`, which the move does
not carry. The fix above (finishing at the unlock) narrows this window, but does not close it.
