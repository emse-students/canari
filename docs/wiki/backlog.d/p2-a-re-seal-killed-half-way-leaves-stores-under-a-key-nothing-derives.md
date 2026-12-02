## P2 - a re-seal killed half way leaves stores under a key nothing derives (2026-12-02)

target: 1.8.7

When a PIN is reset elsewhere, a live web or desktop session re-seals its history under the new PIN
from the old key it holds in memory
([decision](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).
An interruption inside the session is retried from that held key. A KILL of the page or app after
data moved loses the key, though, and the stores not yet moved stay under a key no PIN derives (the
old salt is gone).

The fix: before the move, persist the old key wrapped under the new key, beside the state. A new-PIN
unlock that finds the wrapped key unwraps it and finishes the move with `performPinChange`. The
wrapped key is deleted once the move has finished.

Owed:
- the wrap format, read by an at-rest reader in the same commit;
- the unlock hook that finishes the move;
- a test that kills the move between the stores and the MLS step.

This weakens nothing: the wrapped key is no easier to open than the stores themselves, since both
need the new PIN.
