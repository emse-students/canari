### Changed - a live event re-reads one salon's unread count, not every salon's

A message the app could not open, or a clear made on another device that moved one salon, now asks for that salon's count (`GET /api/channels/:channelId/unread-count`); the all-salons read stays for a cold start and a stream coming back ([chat-unread-counts](docs/wiki/frontend/modules/chat-unread-counts.md)).
