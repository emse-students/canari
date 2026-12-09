# Public images are deleted when replaced and when their owner is deleted, on every path

Owner, 2026-12-09, stored media (charter principles 1, 2 and 8). Group avatars, community, association, event, product and partner images. The paths: community image replace, group avatar replace, association remove, product delete, event delete, community delete. A daily catch-up lists the public images no live row references, built from the REAL references (every text, uuid and json column of every table, plus chat-delivery's group avatars), and queues those older than 7 days. **Dry-run first**; it applies only once `MEDIA_RECLAIM_APPLY=1`, which the lead flips after the dev reading.

Mechanism and the readings owed: [media-service](../../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09).
