### Fixed - a download whose client already left logs one WARN, not an ERROR stack

`GET /media/:id` piped onto a response the reader had already closed, which threw into Nest's catch-all (an ERROR with no media id). It now logs one WARN naming the media and releases the store read ([media-service](docs/wiki/services/media-service.md#a-download-whose-reader-already-left-2026-12-12)).
