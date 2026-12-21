## P3 - VSS: carry the void reason (Subject, Authority, Payload) across the wasm/Tauri boundary

target: 1.12.2

Today the core crosses the wasm and Tauri boundary as the bare `would-be-void`, so the referents' UI shows one specific message for every void entry whatever its reason ([the reading that found it](../protocols/vss-life-cycle.md#read-on-dev-2026-12-20-1121-alpha2-pass)). The fix carries the reason as a typed code, with the Rust contract (`mls-core`, `mls-wasm`, the `src-tauri` commands) and the shared vectors updated together, and the frontend gives each reason its own message.
