### Fixed - the desktop CI build on Linux and Windows

The Linux leg counted the AppImage bundler's own `tools/` helper as a second installer, and the Windows leg had no wasm-pack to install; installers are now collected from the top level of each bundler directory only, and wasm-pack has a Windows prebuilt ([desktop-app](docs/wiki/desktop-app.md)).
