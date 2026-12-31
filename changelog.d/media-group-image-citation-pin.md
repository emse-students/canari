### Changed - a group picture is pinned in media-service before its row is written

A picture uploaded but not yet named by a group can no longer be reserved or deleted by the media reclaim: `setGroupImage` pins it first and releases the pin after the write, and an abandoned pin is released from the group rows ([reclaim protocol](docs/wiki/services/media-reclaim-and-erasure.md)).
