### Changed - the test rig can make one phone's API unreachable while its push stays up

`tools/cross-client-harness/devfault.mjs` (strict Private DNS on an unresolvable name, applied on a log line) and the
per-device proxy `devproxy.mjs` (which holds the WebView only, measured) let the Mi 9T reading of the kept background
admission run ([the mechanism](docs/wiki/services/chat-delivery-mls-background-welcome.md#a-request-that-could-not-run-is-kept-never-dropped-2026-12-19)).
