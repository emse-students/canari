### Fixed - iOS: the keyboard frame is the only keyboard inset, on the shell side and on the page side

The WebView's scroll range no longer grows by a bottom inset, so a second keyboard inset from WebKit can no longer keep the page scrolled off screen. In the iOS app the page reads the keyboard from the frame only, and logs a disagreement with the shell's announced height instead of acting on it ([mobile](docs/wiki/frontend/mobile.md#the-window-layout-the-keyboard-and-the-orientation-lock)).
