### Changed - the app moves to tauri 2.13, wry 0.58.2, the dialog plugin 2.9.0 and the websocket plugin 2.5.1

tauri core, its plugins `dialog`, `fs`, `http` and `websocket`, and their JS packages move together;
the `wry`, `tauri-plugin-dialog` and `tauri-plugin-websocket` forks are rebased by hand, every
`CANARI PATCH` hunk kept ([mobile](docs/wiki/frontend/mobile.md#wry-main-pipe-patch)).
