### Fixed - the media index lives in Postgres, the first step to a media-service with no release gap

media-service keeps its index (every object's class, owner, clocks and holds, and the erased-owner record) in Postgres, read and written in sections that one advisory lock orders, so two replicas will behave as one; the JSON file stays as the rollback snapshot, imported once and never over rows it did not see. The service stays `exclusive` until the remaining slices land ([media-service](docs/wiki/services/media-service.md#moving-the-state-to-postgres-owner-2026-12-05)).
