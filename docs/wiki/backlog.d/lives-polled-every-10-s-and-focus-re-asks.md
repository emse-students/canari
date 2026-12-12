## P3 - `/api/lives` is polled every 10 s with nothing on air, and sibling-status and admin-queues are asked again on every web focus (owner web log `1.8.3`)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3` (two days, one account): 307 `GET /api/lives`, a poll every 10 s while no
live is on air; 118 `GET /api/calls/sibling-status` and 141 `GET /api/moderation/admin-queues`, each
asked again on every focus of the web tab (`[LIFECYCLE] App in foreground` is followed by both every
time). No answer changed between two asks.

**Owed:** the start of a live and a change of the admin queues are events the server publishes, or
can publish, on the socket. The poll and the focus re-ask are a clock and a gesture standing in for
them. Replace each with the event (the poll kept only while the socket is down, if at all), so a
quiet account asks nothing.
