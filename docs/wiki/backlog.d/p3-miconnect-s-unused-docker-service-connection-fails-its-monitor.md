## P3 - MiConnect's unused Docker service connection fails its monitor every few minutes (owner decided 2026-10-31: delete it; the lead does it)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

Authentik keeps a "Local Docker connection" object although the Docker socket was removed from the
worker on 2026-09-24 ([authentik compose](../../../infrastructure/authentik/compose.yml), the comment on
the worker's volumes). Its periodic monitor task fails each time with `DockerException` (no such
socket) - about one failure line every two minutes in the worker log, the only error line it writes.
**Nothing references it**: the only outpost is the embedded one, which has no service connection,
and no Kubernetes connection exists (read 2026-10-31). The owner decided to delete it.

**Lead work (reclassified 2026-12-07, it is no longer owed to the owner):** the line still fires, so it
is noise under the NOISE rule ([CLAUDE.md](../../../CLAUDE.md)). The lead reaches the identity-provider
host over SSH and deletes the unused object through the application's own shell or admin API, under the
[host-updates](../infrastructure/host-updates.md) rule (a removal of an object of ours, no host
setting). Afterwards, the worker log must show no new `service_connection` / `DockerException` line,
and the connection must not come back at the next worker start (Authentik recreates a local Docker
connection only when it finds the socket).
