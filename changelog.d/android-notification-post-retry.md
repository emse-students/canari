### Fixed - Android: a notification the system refuses to post is retried up to 3 times from memory

When the system server threw while a held message was turned into a notification, the notification was lost. The decrypted line is now kept in memory only (never on disk) and the post retried at most 3 times, without decrypting again ([chat-delivery-push-client](docs/wiki/services/chat-delivery-push-client.md#a-replayed-frame-whose-post-the-system-refused-keeps-its-decrypted-line-in-memory-2026-12-28)).
