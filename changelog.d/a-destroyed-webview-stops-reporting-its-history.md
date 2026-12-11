### Fixed - a recreated Android activity no longer logs a destroyed-WebView stack per history change

The old WebView's client kept reporting its history to the activity it belonged to, which asked the dead view `canGoBack`. It now stops there, and the dropped calls are logged once per recreation ([mobile](docs/wiki/frontend/mobile.md#a-recreated-activity-replayed-the-consumed-sign-in-callback-2026-12-07)).
