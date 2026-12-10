## P2 - a device at the account's device limit runs a refused key package round at every external join

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

`DeviceLimitReachedError` is TERMINAL by its own docblock (`mlsDeliveryApi.ts`: no reconnection or
wait changes an account's device count), yet every `[READD]` attempt's external join finds no
published KeyPackage and starts a new round, which mints, persists, is refused and (since the pool
forget of 2026-12-01) forgets. Measured on the bench iPhone 12 (`1.8.4-alpha.8`, 2026-11-30/12-01):
232 rounds, about 9 600 `[READD]` and 2 100 `externalJoin ... key package round FAILED` lines in one
log ring. The growth is fixed ([mobile](../frontend/mobile.md#the-extensions-memory-budget-2026-12-01));
the work is not: two checkpoints of the whole state per refused round. Owed: carry the terminal fact
from the refusal to the join gate (a device the server refused for the account's limit does not mint
again until a registration succeeds), with the test that a second join after the refusal mints nothing.
