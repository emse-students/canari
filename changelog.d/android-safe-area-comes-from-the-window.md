### Fixed - on Android the header no longer draws under the status bar on an older System WebView

An older System WebView (Chrome 124 measured, Android 15) reported `env(safe-area-inset-*)` as 0 on an edge-to-edge window, so the logo and header icons sat under the clock and battery. The activity now publishes the window's own system-bar and cutout insets to the page, and every consumer reads one variable ([mobile](docs/wiki/frontend/mobile.md#the-android-safe-area-comes-from-the-window-not-the-webview-2026-12-12)).
