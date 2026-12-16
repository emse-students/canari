### Fixed - the iOS in-app log keeps the leave sequence's own lines

While the app is off screen every line is handed to the native process as it is captured, so the background, WS paused and MLS hand-off lines survive a termination ([wiki](docs/wiki/frontend/mobile.md#the-in-app-log)).

A refused hand-off is said once per off-screen stretch and stops the per-line hand-off until the next screen edge, so it cannot loop on its own error line.

A failure is tied to its off-screen stretch, and the boot fold orders records by sequence number so a re-offered record loses no line.
