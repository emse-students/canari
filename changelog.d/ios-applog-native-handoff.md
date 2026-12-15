### Fixed - the iPhone in-app log keeps the lines logged just before the app is sent to the background

The leave-screen write was frozen with the WebView and reached disk only at the next launch; the page now hands the pending lines to the native process at the leave, and the next boot folds them into the log ([wiki](docs/wiki/frontend/mobile.md#the-in-app-log)).
