### Changed - the media download streams from the store instead of reading the whole file first

`GET /api/media/:id` sends its head at once and the body as the store yields it, keeping `Range` (206) and `HEAD`; a client that hangs up stops the store read. A video no longer waits for the server's whole read before it shows any progress ([media-service](docs/wiki/services/media-service.md#the-download-streams-the-head-leaves-before-the-object-is-read-2026-12-06)).
