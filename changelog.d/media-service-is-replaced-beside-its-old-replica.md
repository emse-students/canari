### Changed - a deploy no longer cuts an upload or a live segment in flight

media-service is now started beside its old replica and drained, like every other service: both proxies reach it through the rotation, its JSON snapshot is no longer written and its per-replica mounts are gone ([slice 5](docs/wiki/services/media-service.md#slice-5-the-flip-built-2026-12-07)). The first release carrying it replaces the old build in place (it holds its index in a file), so it keeps one short gap; replays and resumable upload sessions in flight then are lost (replays are disposable by decision D2).
