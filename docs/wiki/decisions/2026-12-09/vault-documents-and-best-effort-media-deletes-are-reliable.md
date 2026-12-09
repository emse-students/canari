# Vault documents and every best-effort media delete get RELIABLE deletion, by ONE shared mechanism

Owner, 2026-12-09, stored media (charter principles 1, 2 and 8). A delete is a row of `media_delete_outbox`, written in the caller's transaction when it has one, retried hourly until media-service confirms, logged at warn on every failure. Before any delete the references are read again, under a per-id lock: an id some row cites is never deleted. The drain acts only once `MEDIA_DELETE_OUTBOX_APPLY=1`. Another service never deletes directly: it queues, and the drain decides. A vault document is created only from an object the caller uploaded, and is deleted only when its row says so and its class is `association`.

Mechanism and the readings owed: [media-service](../../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09).
