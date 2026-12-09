### Fixed - replaced and orphaned stored images and vault documents are now deleted, and a failed delete is retried

A replaced or deleted logo, event, product, partner or group image, and a deleted vault document, used to be removed by one best-effort call that was forgotten on failure. They go through a retried outbox that never deletes an object a row still cites; two reconcilers (public images, storage orphans) report in dry-run until switched on. See [media-service](docs/wiki/services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09).
