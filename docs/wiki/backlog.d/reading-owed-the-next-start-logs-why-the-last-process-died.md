## Reading owed - the next start logs why the last process died

target: 1.8.4

Built and JVM-tested for the line itself, never run on a device ([mobile](../frontend/mobile.md#how-the-last-process-ended-is-written-at-the-next-start)).

**On the Mi 9T (Android 11+):** (1) with the app on screen, `adb shell am force-stop fr.emse.canari` (or swipe it away from Recents), reopen it, export the in-app log: **passes when** one `[NATIVE_PUSH] ... [PROCESS_EXIT] the previous process ended at ...: reason=user-stopped` (or `user-requested`) line is present, at `I`, and a second cold start without a new death adds none. (2) `adb shell am kill fr.emse.canari` while it is in the background, reopen: `reason=other`/`signaled` at importance `cached`, at `I`, never `W`. (3) Read the line again after the next on-screen death the owner reports: it names the cause the `[APPLOG] ... ended while on screen` line could not.
