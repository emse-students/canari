## P3 - every load of a web tab repeats the full boot: each community's distribution group and member list (owner web log `1.8.3`)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3`: 14 loads (`[RESTORE] ... seeded - history follows`) and 141
`GET /api/channels/workspaces/<id>/distribution-group`, one per community per load, each community's
member list beside it. A follower tab, a reload after a promotion and the leader all ask the same nine
communities again, within the same second when two tabs load together (2026-11-28 21:03:13). The
workspace snapshot already draws the rail from storage (`[WORKSPACE-SNAPSHOT] drew 9 community(ies)`).

**Owed:** a load reads what the device stored and asks the server only what changed since (a version
or an etag per community), and a follower tab takes the leader's answer over the tab channel instead
of asking again. See [frontend architecture](../frontend/architecture.md).
