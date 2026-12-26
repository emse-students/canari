### Changed - four more Android bridges answer only the app's own origin

`canariIme`, `canariPrivacyScreen`, `canariCamera` and `canariDeviceLock` join the origin-checked message port; `canariDeviceLock` now answers through a Promise. Four remain, each with a synchronous caller ([mobile](docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25)).
