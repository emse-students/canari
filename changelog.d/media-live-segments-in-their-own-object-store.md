### Changed - live segments move to their own object store, so two media-service replicas can share them

The sealed live segments leave the per-replica `live_segments` volume for a second Garage node (`garage-live`, bucket `canari-live`) that no backup reads, keeping decision D2; the old volume is emptied into it at boot ([media-service](docs/wiki/services/media-service.md#slice-4-the-live-segments-in-their-own-object-store-built-2026-12-07)).
