### Fixed - Android: a notification the system refused on the first live post is retried from memory

When the system server threw while posting a freshly decrypted message, the banner was lost. The decrypted line is now kept in memory only (never on disk) for at most 3 retries by the existing replay job; the message always stays in its conversation ([chat-delivery-push-client](docs/wiki/services/chat-delivery-push-client.md#a-replayed-frame-whose-post-the-system-refused-keeps-its-decrypted-line-in-memory-2026-12-28)).
