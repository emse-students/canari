# Build warnings - the build prints none

`bun run build` (frontend) prints zero warnings. A line its reader learns to skip hides the next
defect, so every warning is fixed at its cause, never silenced (CLAUDE.md, "noise is never
acceptable").

## Dynamic imports

A dynamic `import()` only splits a chunk when nothing imports the same module statically. When
something does, Rollup keeps the module in the importer's chunk and prints
`INEFFECTIVE_DYNAMIC_IMPORT ... dynamic import will not move module into another chunk`: the
lazy load was not lazy, and the code carried an `await import` for nothing.

Policy: a module is reached ONE way. If any file imports it statically, every file does. A
genuinely lazy module (a heavy engine, a route-only screen) has no static importer.

Made static on 2026-12-08, each because the dynamic import saved nothing:

| Module | Why static is right |
| --- | --- |
| `utils/openExternal.ts` | tiny, imported statically by dozens of components |
| `reels/chatReelWriter.ts` | light, and already in the main graph through its other importers |
| `stores/confirm.svelte.ts` | imports only Paraglide messages |
| `components/reels/ReelViewer.svelte` | already imported statically by three components |
| `@tauri-apps/api/core` | see below |

`src/lib/utils/dynamicImportsSplit.test.ts` is the guard: it lists those modules and fails when
any file names one in an `import()`, whatever the spelling (`'$lib/...'`, relative, with or
without `.ts`). A module that must stay static joins its list. The list is explicit on purpose:
a textual "imported both ways" rule flags about fifty pairs that Rollup does not warn about,
because it only warns when the dynamic importer lands in the same chunk as a static one.
The guard is therefore a LIST of modules already fixed, a regression net, not a detector: the
build warning stays the general detector of a new INEFFECTIVE_DYNAMIC_IMPORT, and a new one is
fixed in the code and, if it is worth guarding, added to the list.

### `@tauri-apps/api/core`

One style: a static `import { invoke } from '@tauri-apps/api/core'`. The package (v2.13) has no
top-level side effect and about 25 files already imported it statically (`auth.ts` among them),
so it was always in the main chunk; the `await import(...)` in the other 35 files only produced
the warning. In a browser build `invoke` is never CALLED outside Tauri (callers are gated by the
platform check), so importing the module costs nothing there.

## Chunk size

The ">500 kB after minification" warning, measured on 2026-12-08:

| Chunk | Size | What it is |
| --- | --- | --- |
| shared app chunk | 1,058.59 kB (324 kB gzip) | the application code every route shares: stores, MLS client, services, Tauri glue |
| `mediabunny` chunk | 763.69 kB (195 kB gzip) | the video encoder, already a lazy `import()` (loaded when a video is prepared) |

The encoder is split as far as it can be. The shared chunk is the app itself and would need a
route-level re-architecture, not a configuration trick. `build.chunkSizeWarningLimit` in
`vite.config.js` is therefore set to 1060 (the measured size, rounded up): the warning returns the
day the shared chunk grows past it, which is the signal to split again. Re-measure and move the
number with a reason here, never to a round figure. The split that removes the raise is planned
for 1.10.0: [backlog entry](backlog.d/boot-render-and-load-performance.md#p3---split-the-shared-1-mb-app-chunk-then-drop-the-raised-chunk-size-limit).

## Why every line printed twice

The build bundles twice: the client bundle, then the second pass SvelteKit runs for the
service-worker and server output. Each pass runs the same plugin set over the same sources, so a
warning from a shared module is reported once per pass. A single cause therefore shows as a
duplicated block; fixing the cause removes both.
