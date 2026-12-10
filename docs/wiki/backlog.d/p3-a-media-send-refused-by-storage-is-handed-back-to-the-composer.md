## P3 - decide what a media send refused by the local store keeps (2026-11-30)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

When `OutboxBlobStore.put` fails, `OutboxEnqueueError` hands the file back to the composer with "Echec de l'envoi du media" ([offline-and-weak-network](../frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)). The 1.8.3 iPhone case (a connection iOS closed overnight) no longer reaches that branch: the put reopens the connection. What is left is the branch for a store that really refuses (quota, a reopened connection closed again): nothing was written, so "keep it queued" could only mean memory, which a kill loses - a fallback, not a queue. The question is only whether the composer hand-back says WHY (quota already does; `IdbConnectionClosedError` reads as a generic failure). Closed by a typed message for that cause, or by deciding the generic one is right, written on the page above.
