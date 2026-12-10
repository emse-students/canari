## P2 - media-service's exit on a lost liveness lock can wait for ever on a dead backend

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_Opened 2026-12-06._

`onLivenessLost` (`apps/media-service/src/media/media.service.ts`) awaits `index.snapshotBeforeExit()`
and only then calls `process.exit(1)`. `snapshotBeforeExit` awaits `runningSection`, the one section
running now, and that is bounded only by Postgres' `lock_timeout` and by the server answering. When the
liveness loss IS the backend dying (see "A Postgres restart" in
[media-service](../services/media-service.md)), the section's query may never settle, so the replica
neither exits nor serves: every other replica reads it as dead while it lingers.

### The fix, with no clock

A timer on the exit would be a guess (a clock is not a proof). Make `runningSection` abort on liveness
loss instead: cancel the section's query or end its client when the lock is known lost, so the section
rejects at once and the exit is never left waiting on a dead backend. The snapshot then covers
local I/O only, as the comment at the call site already promises.

### Done when

A test where the section's query never settles and liveness is lost sees the exit reached (the section
rejected by the cancellation), and fails without the cancellation.
