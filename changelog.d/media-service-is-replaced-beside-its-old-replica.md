### Changed - a deploy no longer cuts an upload or a live segment in flight

media-service is now started beside its old replica and drained, like every other service: both proxies reach it through the rotation, its JSON snapshot is no longer written and its per-replica mounts are gone ([slice 5](docs/wiki/services/media-service.md#slice-5-the-flip-built-2026-12-07)). Replays in flight at the first release carrying it are lost (disposable by decision D2).
