## P2 - Read the natively published Android insets on the Mi 9T and a 3-button-bar device

target: 1.10.2

The fix that publishes the window's insets to the page (`MainActivity.publishSafeArea`, [mobile](../frontend/mobile.md#the-android-safe-area-comes-from-the-window-not-the-webview-2026-12-12)) was measured on an Android 15 emulator only. Left to read: the Mi 9T (HyperOS, the device that reported `safe-area-inset-bottom` 0 with the keyboard closed) in portrait and landscape with a notch on a side, and a 3-button navigation bar. Check: `header[data-guide-chrome]` top equals the status bar height, the bottom nav clears the bar, the composer does not jump when the keyboard opens and closes. Delete this entry when read.
