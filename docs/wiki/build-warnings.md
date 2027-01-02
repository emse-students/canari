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
| `stores/auth.ts`, `utils/chat/prepareQueuedChatReel.ts` (2027-01-01) | both already in the main graph |
| `@tauri-apps/api/core` | see below |

`components/reels/ReelViewer.svelte` left that list on 2027-01-01: every caller now loads it on open
([the overlays](frontend/offline-and-weak-network.md#the-bundle-budget-and-the-overlays-loaded-on-open-wp-w5-2027-01-01)),
so it has no static importer.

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

The ">500 kB after minification" warning, measured on 2026-12-24 (a sourcemapped build, composition
read from the map's `sourcesContent`; the chunk had been 1,058.59 kB on 2026-12-08 and the limit of
1060 had silently been overrun):

| Chunk | Size | What it is |
| --- | --- | --- |
| shared app chunk | 1,173.35 kB (358 kB gzip) | the session core every signed-in route shares |
| `mediabunny` chunk | 769.91 kB (197 kB gzip) | the video encoder, already a lazy `import()` (loaded when a video is prepared) |

What the shared chunk holds, by source size: `utils/chat` ~1.1 MB of source (messaging helpers),
`BaseMlsService` 615 kB, `composables/session` 396 kB, `mls-client/messagePipeline` 330 kB,
`CallService` 317 kB, `utils/graine` 310 kB, `useMessaging` 299 kB, the Paraglide messages 280 kB,
`useConversations` 197 kB, `useChannelWorkspaces` 168 kB. These are the boot path of a signed-in
account, not route code: `useChatSession` builds the `CallService` synchronously at login, and an
incoming ring arrives through it, so a lazy call service would put a dynamic import on the ring's
critical path (frontend/modules/calls.md). Nothing here splits without a behaviour change that only a built app on a
phone proves. `build.chunkSizeWarningLimit` in `vite.config.js` is therefore set to 1180 (the
measured size, rounded up): the warning returns the day the shared chunk grows past it, which is
the signal to split again. Re-measure and move the number with a reason here, never to a round
figure. The measurement is `bun tools/chunk-composition/composition.mjs <built client dir>
[--top N] [--limit kB]` on a build made with sourcemaps: it prints the biggest chunks' composition
by source size and, with `--limit`, exits 1 over it (deterministic, nothing timed).

**The limit stays at this size (owner, 2027-01-02): no split is planned.** The one large separable member,
`CallService`, would leave the chunk near 850 kB if loaded lazily and would put a dynamic import on the
ring's path.

## Why every line printed twice

The build bundles twice: the client bundle, then the second pass SvelteKit runs for the
service-worker and server output. Each pass runs the same plugin set over the same sources, so a
warning from a shared module is reported once per pass. A single cause therefore shows as a
duplicated block; fixing the cause removes both.
