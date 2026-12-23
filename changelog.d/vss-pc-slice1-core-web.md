### Added - the browser core exposes a referent's device (nothing in the web opens it yet)

The WASM build now exports `VssDevice`: a referent device derived from one 32-byte secret by the same function the phone
apps run, with its id, sealing key and card. One frozen vector is read by the native and the web tests, so both builds
give the same bytes. No route or screen reaches it ([vss-referent-pc](docs/wiki/protocols/vss-referent-pc-slices.md#slice-1-built-2026-12-23)).
