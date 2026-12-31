### Fixed - the Windows app opened on "cannot reach Canari from this network"

The desktop window was served from `http://localhost:1421`, an origin no server accepts; it now loads from Tauri's own origin, the dev sign-in accepts it, and a test keeps the three in step ([desktop-app](docs/wiki/desktop-app.md#the-window-origin)).
