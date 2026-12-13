### Fixed - Android explains a "only this time" microphone or camera grant before the save dialog, instead of being killed under it

A Download from the grid viewer opened the system save dialog, which Android counts as leaving the app, and ended the process when the microphone or camera had been granted "only this time". The save now checks the grant first, and offers the app's settings to choose "Allow only while using the app" ([mobile](docs/wiki/frontend/mobile.md#a-one-time-microphone-or-camera-grant-ends-the-process-at-the-save-dialog-2026-12-13)).
