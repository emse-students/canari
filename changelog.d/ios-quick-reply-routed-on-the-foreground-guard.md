### Fixed - iOS: a reply typed in a notification while the app is in the background is sent at once

It was handed to the app's suspended page and left only when the app was next opened; it is now
routed on the foreground guard, as on Android, sent natively once the page has handed the state
over, and counted delivered on its own id ([mobile](docs/wiki/frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01)).
