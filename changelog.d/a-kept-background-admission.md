### Fixed - a background admission that cannot run is kept, no longer dropped

On Android a new device's admission request was lost when the phone's app was already running in the background, or when the server was not reached. It is now held and replayed at the next event, so the device is admitted at the next open at the latest ([decision](docs/wiki/decisions/2026-12-19/a-warm-phone-keeps-an-admission-for-the-next-open.md)).
