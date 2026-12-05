## P2 - media-service and call-service still have a gap on each release (seen 2026-10-09, re-read 2026-11-11)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Every other service is started beside its old replica and drained ([cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)); these two are still `canari.deploy.replace: exclusive` in both compose files, recreated in place, so an upload or a call started in those few seconds fails. The deploy's resolver report names the gap (`gap - media-service x2 "Host not found": an exclusive service`, `infrastructure/lib/resolver-report.sh`).

- **media-service** keeps its metadata index as one JSON file, `media_meta/media_metadata.json`, which two replicas would both write ([media-service](../services/media-service.md)). Closing it means moving the index into Postgres.
- **call-service** keeps its rooms in memory. Closing it means either accepting that a release ends a call, written down as the contract, or handing rooms over from the old replica to the new one.

Production 1:1 calls go peer to peer through TURN ([calls](../frontend/modules/calls.md)), so what a release cuts is the signalling seat; the call's own resume path is what would carry it.

**2026-12-02 - call-service is built, media-service stays open.** call-service is now `overlap`
([call-service](../services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)):
the contract option, a release ends the calls it carries (and a ringing call straddling the take-out fails, [its own entry](p2-a-ringing-call-straddling-a-release-fails.md)), was taken because a room holds live peer
connections that cannot move; what closed is the failure of a call SET UP during a release. Reading owed
on the first release carrying it: the old replica's `Draining` / `Drained` lines and a call placed during
the deploy.

What is left is media-service alone, and it is larger than one index file: `overlap` needs no writable
volume, and the service writes THREE stores - `media_meta` (the index, 55 synchronous reads and writes of
one in-memory map in `media.service.ts`), `media_upload_sessions` (per-session files plus an in-memory
ledger of open sessions and staged bytes per owner) and `live_segments`. Moving the index to Postgres is
not a storage swap: two replicas each holding the map in memory would read each other's writes stale, so
every site becomes a row-level read or write. It is not planned as one slice; the order is its own
decision, to be taken with the owner before any code.

**2026-12-05 - the order is decided** ([decisions](../decisions/owner-decisions-of-2026-12-05.md)): the
index, the upload sessions and the live segments move to Postgres so that two versions run at once
(several pull requests), not a single-writer handover.
