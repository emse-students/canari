### Fixed - sign-in no longer depends on the WebView's URL parser

On a WebView older than Chromium 125 (the Android 15 emulator image) `new URL()` reads no host for our `fr.emse.canari://` links, so the sign-in callback was routed as an unknown host. Our own links are now split from the string in one place, whatever the engine ([mobile](docs/wiki/frontend/mobile.md)).
