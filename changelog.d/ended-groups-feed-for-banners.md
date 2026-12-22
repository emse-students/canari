### Fixed - a conversation deleted while the app was closed no longer leaves its notification behind

The delivery service now records, with a per-device cursor, the conversations that were deleted or that excluded you, and the app takes their banners down once at the next catch-up ([endings feed](docs/wiki/services/notification-banners-read-elsewhere.md#a-conversation-that-ended-while-the-app-was-closed-the-endings-feed); migration 066).
