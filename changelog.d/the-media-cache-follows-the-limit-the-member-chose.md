### Fixed - the media cache obeys the limit the member chose, and Settings shows used / limit

Every cached copy is evicted oldest-first until the cache fits, including copies the server may no longer hold, and a device already over its limit comes under it at start-up. See [media-service](docs/wiki/services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10).
