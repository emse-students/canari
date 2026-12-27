### Changed - two more Android bridges answer only the app's own page

The launch-link claim and the previous-exit verdict moved from a JavaScript interface onto the origin-checked message port, so no other frame the WebView loads can call them ([mobile](docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25)). Nothing changes for the member.
