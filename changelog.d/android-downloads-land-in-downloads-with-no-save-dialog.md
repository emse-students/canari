### Fixed - On Android a download goes straight into Downloads, so a "only this time" microphone or camera grant no longer ends the app

A Download from the grid viewer opened the system save dialog, which Android counts as leaving the app, and ended the process when the microphone or camera had been granted "only this time". The file is now written through MediaStore into Downloads under its own name, with no dialog (Android 9 keeps the dialog) ([mobile](docs/wiki/frontend/mobile.md#a-one-time-microphone-or-camera-grant-ends-the-process-at-the-save-dialog-2026-12-13)).
