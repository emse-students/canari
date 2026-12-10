## Reading owed - a shared iPhone rings only the account signed in on it

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-11-29 ([sessions](../sessions.md)). The reading, on dev with the iPhone 12 and two test accounts: sign A in, kill the network, sign A out (the server session stays), restore the network, sign B in; then call A from another device. The iPhone must not ring, and the dev log must carry `[PUSH_REGISTER] ... took over a destination still listed for user=<A>` at B's registration.
