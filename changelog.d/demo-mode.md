### Added - `bun run demo`: the interface with fictional data, no Docker and no Rust

A contributor with only bun and git can now see a visual change: the demo build swaps the MLS service and the WASM bindings for stand-ins, answers the app's network calls from typed fixtures and shows a fictional signed-in student on a frozen clock. It is chosen when the bundle is built, and every production build asserts it carries nothing of it ([demo-mode](docs/wiki/frontend/demo-mode.md)).
