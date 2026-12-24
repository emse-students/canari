### Changed - a member commit's queue check no longer walks the device's whole queue

The commit gate reads the committer's own undelivered frames of ONE group; it now has an index of its own (migration 242, built concurrently) instead of scanning the device's frames of every group ([chat-delivery](docs/wiki/services/chat-delivery-mls-background-welcome.md)).
