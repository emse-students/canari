## P2 - Reading owed - Mi 9T: the natively published Android insets (header, nav, keyboard, landscape)

target: 1.10.1
reading-bucket: D
reading-when: next-alpha
reading-procedure: On the Mi 9T release build of the next 1.10.2 alpha, signed in: the header sits below the status bar (`--safe-area-inset-top` equals the bar height), the bottom nav clears the gesture bar, the composer sits on the keyboard top when it opens and the bottom inset is back when it closes, and in landscape on a full-screen video the left/right insets clear a side notch. PASS = all four hold; FAIL names which.

The fix that publishes the window's insets to the page (`MainActivity.publishSafeArea`, [mobile](../frontend/mobile.md#the-android-safe-area-comes-from-the-window-not-the-webview-2026-12-12)) was read on an Android 15 emulator in portrait (header, nav, keyboard, all PASS, 2026-12-12). Left to read: the Mi 9T (HyperOS, the device that reported `safe-area-inset-bottom` 0 with the keyboard closed), and landscape, which the emulator pass did not take. Delete this entry when read.
