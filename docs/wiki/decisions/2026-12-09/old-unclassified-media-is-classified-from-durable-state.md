# Old unclassified (before 2026-10-01) and ownerless (before 2026-08-11) objects are classified from durable state, measured first

Owner, 2026-12-09, stored media (charter principles 1, 2 and 8). An object not provably referenced becomes `ephemeral`, so the normal 90-day idle rule applies; nothing else changes. The existing classification pass takes `scope: "all"` and reports counts per inferred class and bytes in its dry-run. Reclassifying is a separate, explicit step. It is an endpoint, not a migration, so nothing is HELD.

Mechanism and the readings owed: [media-service](../../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09).
