### Changed - the six Android JavaScript bridges answer only the app's own origin

`canariTheme`, `canariGestures`, `canariBack`, `canariAudio`, `canariOrientation` and `canariCall` moved from `addJavascriptInterface` (reachable by any frame the WebView loads) to one web message listener limited to the app's own origin and top frame; a WebView without the feature gets no bridge and an error line. See [mobile](docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25). The native half is compiled only by the Android build.
