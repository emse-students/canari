### Fixed - Android: opening the app no longer re-announces the message notifications already received

Measured on the owner's log: at a cold start the queue was drained before the push cache was read, so messages the push had already shown were announced again. The cache now goes first, a tapped notification is forgotten, and a catch-up notification checks every message it covers ([mobile](docs/wiki/frontend/mobile.md#a-message-the-push-showed-is-not-announced-again-at-the-boot)).
