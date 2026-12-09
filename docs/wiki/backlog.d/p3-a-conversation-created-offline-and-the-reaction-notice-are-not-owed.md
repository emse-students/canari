## P3 - creating a conversation or adding a member offline is told after the tap, and the reaction notice to the author is dropped (2026-11-30)

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 6 and 7). Creating a DM or a
group and adding a member need the peer's KeyPackage and a server-ordered commit, so they cannot be
queued as a frame; the INTENT ("create a DM with X", "add Y") could be held and run at reconnect, value
moderate, and until then the pre-flight message of
[p2-an-action-that-needs-the-server-says-so-before-the-tap-when-offline](p2-an-action-that-needs-the-server-says-so-before-the-tap-when-offline.md)
covers it. `notifyReaction` is fire-and-forget: a reaction made offline is durable, but the push to the
author is dropped; it could ride on the reaction's control entry.
