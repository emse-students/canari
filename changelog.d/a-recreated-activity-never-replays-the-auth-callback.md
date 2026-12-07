### Fixed - changing the text size on Android no longer shows a sign-in failure

A recreated activity re-read the process-long launch URL and replayed the consumed OIDC callback; the claim now lives in the process, a spent callback with a saved identity leaves quietly, and a destroyed WebView's messages are dropped ([mobile](docs/wiki/frontend/mobile.md#a-recreated-activity-replayed-the-consumed-sign-in-callback-2026-12-07)).
