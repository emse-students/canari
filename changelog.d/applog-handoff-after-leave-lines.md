### Fixed - the iOS in-app log keeps the leave sequence's own lines

While the app is off screen every line is handed to the native process as it is captured, so the background, WS paused and MLS hand-off lines survive a termination ([wiki](docs/wiki/frontend/mobile.md#the-in-app-log)).
