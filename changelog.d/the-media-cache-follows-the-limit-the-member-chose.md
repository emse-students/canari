### Fixed - the media cache obeys the limit the member chose, and Settings shows used / limit

Every cached copy is evicted oldest-first until the cache fits, including copies the server may no longer hold, and a device already over its limit comes under it at start-up. See [media-service](docs/wiki/services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10). A media reopened after the server purged it will be sent back from the device in 1.10.2 ([backlog](docs/wiki/backlog.d/p2-a-media-reopened-after-its-retention-expiry-is-re-uploaded-from-the-device.md)).
