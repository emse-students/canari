# Demo mode - the interface with fictional data

`cd frontend && bun install && bun run demo` serves the whole interface on a machine with only bun
and git: no Docker, no Rust, no wasm-pack. It signs in a fictional student ("Camille Fictif") on a
clock frozen at Monday 2026-12-14 10:00 (Paris). Real messaging still needs the full install
([development](../development.md)).

The PIN gate shows once: any six digits open it (the key derivation runs for real, the server answer
is a fixture). Tick "Rester connecte sur cet appareil" to skip it on the next load.

## How it is built (and why production cannot carry it)

The demo is chosen when the bundle is BUILT, never at runtime. `vite.config.js` adds the
`demoBuild()` plugin (`frontend/demo/vitePlugin.js`) only when `CANARI_DEMO=1` is set by
`scripts/demo.mjs`; it then
- swaps `$lib/mlsServicePlatform` for `demo/mlsServicePlatform.demo.ts` and the generated WASM
  modules for stand-ins (`src/lib/demo/wasm/`), so no wasm-pack is needed;
- prepends `import '$lib/demo/boot'` to `hooks.client.ts`: the fake network, the signed-in session,
  the frozen clock.

The fake API is `src/lib/demo/routes/*.ts`, one file per area, each fixture typed with the app's own
type (`get<Type>(path, ...)`): a changed type breaks `bun run check`. A request no fixture answers is
said on the console (`[DEMO] unhandled request GET /path (no demo fixture)`) and gets a 404.

Proof for production: `bun run build` ends with `scripts/check-no-demo.mjs`, which fails when the
output holds a demo marker; `src/lib/demo/demoBuild.test.ts` checks that no source outside
`src/lib/demo` names the demo and that only the exact value `1` of the build variable selects it.
No URL, storage or runtime environment can switch it on: the code is simply absent.

Generated protobuf (`bun run proto:gen`, bun only, 2 s) is generated for real; only the WASM is stubbed.

## Cold start

The first `vite dev` in a fresh checkout makes Paraglide write its message files (minutes on a
slow disk, once); later starts take about a minute.

## Not covered

Mail (it talks IMAP over TLS inside WASM: the screen shows its closed state), calls, lives, payments,
and any screen not listed here: it shows what its missing fixture leaves, and says so on the console.
Covered: feed, conversation list and an open conversation, a community and its salon, agenda, an
association page, forms, settings, games (minesweeper, CanaQuiz list).

## Adding a fixture

Add `get<AppType>('/api/path', () => value)` to the right `routes/` file; `:name` segments are
parameters. Keep everything obviously fictional (Fictif / Exemple) and deterministic.
