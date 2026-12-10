## Session liveness beyond the verifier, tracked privately (2026-10-25)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Two follow-ups of [sessions](../sessions.md#an-access-token-is-only-as-alive-as-its-session-2026-10-25)
are in the private operations notes until each ships: token liveness for the services that verify
the access token themselves, and closing an open socket when its session ends (a separate pull
request).
