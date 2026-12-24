# Demo mode - the interface with fictional data

`cd frontend && bun install && bun run demo` builds the demo (about a minute) and serves the whole interface on a machine with only bun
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

`bun run demo` is a BUILD plus a static server, not the vite dev server. Measured 2026-12-17 on the
Windows PC of the project (Defender on, nothing cached: no `.svelte-kit`, no `build`, no generated
translations, dependencies installed): **50 s** from the command to the line "ok: the demo build
carries the demo". The first `vite dev` of the same checkout took **about 12 minutes**: it writes the
~4,500 Paraglide message modules once, then serves modules one by one, and Windows Defender scans each.
(The compile itself is 3 s with the CLI; the cost was the dev server's.) `bun run demo:dev` keeps
the dev server for hot reload and is documented as slow on a first start.

Every build ends with `check-no-demo.mjs --expect-demo`: the demo build must carry its markers, so the
production guard (`check-no-demo.mjs` with none allowed, chained at the end of `bun run build`) can never
go blind.

## No network

Every build-time host variable (`VITE_*_URL`, `_URI`; the list is `DEMO_URL_ENV`) is replaced by a
reserved `.invalid` origin, and `fakeNetwork.ts` refuses any request to another origin (fetch,
XMLHttpRequest, beacon; WebSocket and EventSource are replaced), so a contributor whose `.env` names a
real estate cannot reach it. `fakeNetwork.test.ts` proves a foreign-origin fetch never reaches the real
fetch; `demoBuild.test.ts` fails when `src/` reads a host variable the list lacks.

## Not covered

Mail (it talks IMAP over TLS inside WASM: the screen shows its closed state), calls, lives, payments,
and any screen not listed here: it shows what its missing fixture leaves, and says so on the console.
Covered: feed, conversation list and an open conversation, a community and its salon, agenda (Événements), the timetable (Emploi du temps), an
association page, forms, settings, games (minesweeper, CanaQuiz list).

## Adding a fixture

Add `get<AppType>('/api/path', () => value)` to the right `routes/` file; `:name` segments are
parameters. Keep everything obviously fictional (Fictif / Exemple) and deterministic.

## Before and after on a pull request

The job pair `visual-shoot` / `visual-comment` of `ci.yml` (no fifth visible workflow) runs when the
`visual` scope of `ci-scopes.sh` is true: a non-test file of `frontend/src`, `static`, `messages`, the
build config, `frontend/demo` or `tools/demo-screenshots` changed. A docs-only or backend-only pull
request skips both. **Neither is a need of `CI passed`** (`ci-passed-gate.test.mjs` lists them as the
only advisory jobs): a difference informs the reviewer, never blocks. A crash of the tool goes red on
the job and is said in the comment.

- `visual-shoot` (`contents: read`, runs the pull request's code): builds the demo of the base commit
  and of the merge commit, shoots both with THE PULL REQUEST'S shooter (`tools/demo-screenshots`,
  so a change of the shooter never reads as a change of the interface), 10 screens x light/dark x
  phone/desktop = 40 pictures a side, compares pixel for pixel with NO tolerance, uploads an artifact.
  A base from before the demo existed is said ("la base n'a pas encore le mode démo"), not failed.
- `visual-comment` (`contents: write`, `pull-requests: write`, never for a fork): runs only code of the
  BASE commit, treats the artifact as data (a picture name must be `<screen>-<theme>-<viewport>.png` of a
  screen the base knows, under 2 MiB), publishes the differing pictures and updates ONE comment found by a
  hidden marker. A fork's token is read-only and its code never gets a write token: a fork reads the
  artifact and the job summary.
- **Where the pictures live**: the branch `ci-screenshots` of this repository (`pr-<n>/<run>/{before,after}/`),
  served by raw.githubusercontent.com, which renders in the comment of a public repository. The branch
  holds ONE amended commit, so it never grows a history; each run replaces its pull request's directory
  and removes those of MERGED or CLOSED pull requests (an unreadable state keeps them) (no `closed` trigger, which would run the whole suite
  on every close). **Rejected: a hosted preview or image service** (owner, 2026-12-16: no hosted site).
  **Rejected: the workflow artifact alone**: it cannot be embedded in a comment, needs a login and expires.
  **Rejected: base64 in the comment**: a comment is capped at 65,536 characters, one picture is far more.
  **Rejected: release assets**: they fill the release list (`gh release list` is the shipped version).
- **Why the pixels are stable** (fixed at the source): the clock is the demo's; the time zone is
  Europe/Paris and the locale fr-FR by DevTools; reduced motion is on and every CSS animation is off; the
  rasteriser is software with no sub-pixel text or hinting and one colour profile (`RASTER_FLAGS` in
  `session.mjs`); the shot is taken once several consecutive frames are byte-identical (6, more for the busiest
  screens); fonts are awaited; the per-place "seen" markers are cleared so the unread dot never depends on
  screen order; a Chrome launch that never answers a screenshot is retried whole. the open conversation is clicked with a REAL pointer (`realClick`: trusted `Input.dispatchMouseEvent`, a move with a delta, then press and release), because the app marks a conversation read only for an attended, focused window and a script's `click()` is neither (the unread badge of its row flickered between shoots; 10 shoots in a row are byte-identical in all four combinations), and the shot waits for the PROOF (`proof`: the row's badge is gone) instead of counting frames; a screen waits for text that proves it is drawn; a screen whose
  data no fixture answers ("[DEMO] unhandled request") fails the shoot by name instead of being compared.
- Run it by hand: `cd frontend && bun run demo:build`, then
  `bun tools/demo-screenshots/shoot.mjs --build frontend/build --out shots/after`, the same on a checkout
  of the base into `shots/before`, then `bun tools/demo-screenshots/compare.mjs --before shots/before --after shots/after --out visual`.

### The language is pinned, and the proofs come from the catalogue (2026-12-17)

The shooter writes `PARAGLIDE_LOCALE=fr` into the profile before the page runs (`session.mjs`). Paraglide reads localStorage, then the browser's language, and the CDP locale override does not reach `navigator.language`: a Linux runner's Chrome answered English, so agenda, mail and settings (the three screens whose proof is a UI label; the others wait for fixture data) timed out on BOTH sides while a French Windows machine passed. Each such proof is now read from `messages/fr.json` by key (`fr('calendar_heading')` in `screens.mjs`), so renaming a heading renames the proof and a deleted key fails `screens.test.mjs`. The PIN gate can also draw after the page text is already in the DOM (it overlays it): the shooter unlocks it and opens the screen again rather than photographing it.

### The demo states a server time, or a read can never stick (2026-12-20)

The visual diff failed at random (about one `chat-open light desktop` in twenty, on main's own build too) with `timed out waiting for proof of chat-open`. Measured: the click landed while the boot restore still ran; opening cleared the badge in memory, the read mark could not move because `serverTimeSeen` was 0 (`serverMarkCeiling`: nothing known, nothing moved - the demo has no server to state a time), and the restore's `publishBootCount` then derived the count again from marks that never moved ("read point: own") and put the badge back for good. `seedDemoSession` now has the demo's server state its instant (`noteServerTime`), as every frame and history page of a real account does; `session.test.ts` pins it.

### A screenshot that never answers: what the CI logs say, and what the shooter now reports (2026-12-20)

Measured on the 100 latest pull-request runs of `ci.yml`: **12 of 58 finished `Visual diff - shoot` jobs failed (21%)**, on at least nine branches that touched no screen, every one with `Page.captureScreenshot did not answer in 30 s` after the launch's three attempts. In the logs of nine of those failures **all 30 stalled launches had the same last line before the 30 s: `PIN gate shown, typing the demo PIN`** - the first picture of a fresh profile, right after the unlock and the reload that follows it. No later screen of a launch ever stalled, and a retried launch passes or stalls again at random. DevTools `Runtime.evaluate` kept answering, so the page's main thread was alive: what never came was the picture.

The logs cannot say WHY (a hidden tab, a navigation swapped over the unlock, a compositor that drew nothing), so the shooter now both closes the one overlap the evidence points at and reports the discriminator:

- `unlockIfGated` returns only after the page drew two frames past the closed gate, so the reload that follows never lands on a half-finished unlock;
- `openDemo` calls `Page.bringToFront`;
- every picture goes through `captureScreenshot` (`session.mjs`): the page must first answer two animation frames (a page that does not is named as "no frame", not as a screenshot stall), and a failure carries `pageVitals` - `document.visibilityState`, `hasFocus`, `readyState`, `performance.now()`, whether two frames still draw, and the target types (a stray extra page or worker shows there).

No timeout was lengthened and nothing is retried more: the three-launch retry of `shootWithRetries` is the older, measured protection against a browser that never starts answering. If a stall still shows after this change, its log line names the layer; read it before touching anything else.

### The screenshot that never answers survives the frame proof (2026-12-22)

The 2026-12-20 change (unlock finished by two drawn frames, `bringToFront`, vitals) did not remove the stall: it recurred on main's own build (job 158087922767: `feed light phone`, three launches in a row; job 158065262600: `feed dark phone`, one launch, the retry passed). What the vitals now rule out, in both logs: not hidden (`visibility: visible`), not unfocused, `readyState: complete`, the main thread answers, **two animation frames still draw**, one extra target only (`browser_ui`, the new headless's own). Always the FIRST picture of a fresh phone-viewport profile, after the unlock settled, never a later screen: the page is alive and the compositor asks it for frames, but the readback of the picture never comes.

That leaves the capture path itself. Candidates, none proven (no local reproduction: the stall is Linux-runner only, about one launch in a dozen (about one CI run in six, which shoots four launches), and a Windows Chrome did not show it):

| Candidate | Which probe separates it |
| --- | --- |
| `--run-all-compositor-stages-before-draw` with mobile emulation: a capture waits for a stage that never completes | `captureNoSurface` answers while `captureAgain` does not -> drop the flag (the shot is then pinned by the other raster flags) |
| A slow first capture of a cold software rasteriser (no GPU, 30 s too short) | `captureAgain` answers |
| The browser process, or its GPU/viz process, is stuck or crashed | `layoutMetrics` or `browserVersion` do not answer, or the Chrome log tail names the process |

So `captureScreenshot` now, after a stall, bounds-probes those four calls (`stallProbes`) and quotes the last 3 kB of Chrome's own stderr (`--enable-logging=stderr`, kept by `launchChrome`'s `stderrFile`, read back with `tailOf`), in the log line and in the error. Nothing was lengthened or retried more.

### What the first failure with the evidence showed (2026-12-23)

PR #5210's failed run (`feed light phone`, three launches in a row) answers the table above: `layoutMetrics` and `browserVersion` ANSWERED, both captures (surface and `fromSurface:false`) did not. So the browser and the renderer main thread are alive and the capture path is the stuck layer; the Chrome tail said nothing about it because the page's own console echo filled all 3 kB (it is now filtered out before the cut). Two facts stood out:

- Every stalled launch logs `Created TensorFlow Lite XNNPACK delegate for CPU` about 20 s after the unlock, i.e. while the picture is being waited for: a fresh profile starts Chrome's optimization-guide / segmentation models, which the harness never switched off (it carried none of the usual quiet flags, and had a single `--disable-features` that a second would have replaced). Passing logs print no Chrome tail, so the presence of the line in passes is NOT measured; the correlation with the stall is timing only.
- The demo build threw on every boot (`.kind`, `.filter`, `.get` of undefined: four MLS reads answered with nothing, now typed empties in `DemoMlsService`).

The shooter now runs Chrome with ONE `--disable-features` that also turns off `OptimizationHints`, `OptimizationGuideModelDownloading`, `OptimizationGuideOnDeviceModel` and `SegmentationPlatform`, plus `--disable-client-side-phishing-detection`, `--disable-background-networking`, `--disable-component-update`, `--disable-sync`, `--disable-default-apps` and `--metrics-recording-only`. This removes the only background work seen at the stall; it is NOT yet proven to be the cause (no Linux reproduction). The backlog entry stays until several runs in a row pass; a new stall would now print the filtered Chrome tail, which names the process if one died.

### The stall survived the quiet flags, and the Chrome tail named nothing (2026-12-23)

PR #5229's run 51366654166 (job 158701153150, `feed light phone`, three launches in a row) ran with the quiet flags: its base `9e54484b51` and head both contain #5216. Every launch showed the same vitals as before (visible, focused, `readyState: complete`, two frames drawn, targets `page,browser_ui`) and the same probes: `layoutMetrics` and `browserVersion` answered, `captureAgain` and `captureNoSurface` did not. The filtered Chrome tail is only D-Bus noise (`Failed to connect to the bus`, UPower and ScreenSaver services missing, normal in a container) ending seconds after the unlock: no dead GPU or viz process, no renderer crash, and no `TensorFlow Lite` line any more. So the background ML services were NOT the cause, and the tail does not point at another process.

That leaves the table's first row. The table expected `captureNoSurface` to answer where `captureAgain` did not; neither did, so the evidence is weaker than the row asks for, but it is the only candidate left that the harness itself adds (nothing else in the flag list touches the capture). `--run-all-compositor-stages-before-draw` is dropped. The picture stays pinned by the other raster flags (software drawing, no LCD text, no hinting, one colour profile, no partial raster, no low-res tiling) and by the shooter's own proof, which unchanged takes a shot only once several consecutive frames are byte-identical, and `compare.mjs` still compares with no tolerance: a flag that let two shoots differ would show as a diff on the very pull request that carries it. Not proven on a Linux runner before the merge; this pull request's own `Visual diff - shoot` job is the first reading. Never a longer timeout or a blind retry.

### Closed: the stall ended with `--run-all-compositor-stages-before-draw` (2026-12-24)

Counted with `gh run view <id> --json jobs` on every `ci.yml` run created after 2026-12-23 22:00 UTC: 17 `Visual diff - shoot` jobs `success`, none `failure`, the rest `skipped` (path filter) or `cancelled`/unfinished; with the 8 passes of the previous count that is 25 consecutive passes, against about one failed run in six before. The only change between the stalling runs and the passing ones is #5235, which dropped that flag, so it was the cause: it makes the compositor wait on a draw the headless software capture never completes for the first picture of a fresh phone-viewport profile. The quiet flags of #5216 stay (they are harmless and remove background work). If a stall returns with neither flag nor ML services in play, the cause is the software capture itself: try a non-headless-shell Chrome or `--use-angle=swiftshader`, never a longer timeout or a blind retry.
