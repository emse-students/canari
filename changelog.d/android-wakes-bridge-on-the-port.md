### Changed - the Android wake-session bridge answers over the origin-checked message port

`canariWakes.begin` and `proven` are now Promise requests on the same port as the other bridges, and the push registration awaits the begin before it is sent; one more `addJavascriptInterface` is gone ([mobile](docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25)).
