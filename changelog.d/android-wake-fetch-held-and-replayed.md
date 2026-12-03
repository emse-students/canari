### Fixed - Android: a wake-up push whose fetch could not reach the server is held and replayed

A content-free wake whose fetch failed in transport (Battery Saver, a resolver that does not answer) was only logged, so its message appeared when the conversation was opened; it is now held like a frame and replayed once a network is back, and its "could not be loaded" line is withdrawn. The failure lines name the OS network state, and a process death is reported once ([mobile](docs/wiki/frontend/mobile.md#a-wake-up-push-the-network-refused-is-held-too-2026-12-03)).
