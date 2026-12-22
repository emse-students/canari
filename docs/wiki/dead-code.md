# Dead code: the tool, the ratchet, and how to allow-list

Owner, 2026-11-07: dead code is deleted, and it must not come back. Two measurements run on every
pull request that touches the frontend, and their counts may only go down.

## What is measured

| Measurement                                                                                                   | Tool                                                                                | Config                                         | What it counts                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unused files, exports, exported types, duplicate exports, unused or unlisted dependencies, unresolved imports | [knip](https://knip.dev) `6.45.1`, pinned in `frontend/package.json` and `bun.lock` | `frontend/knip.json`                           | the `files`, `exports`, `types`, `duplicates`, `dependencies`, `devDependencies`, `unlisted`, `binaries`, `unresolved` ... rows of `frontend/dead-code-baseline.json` |
| Translation keys no source names                                                                              | `.github/scripts/dead-code-ratchet.mjs`                                             | `frontend/dead-code-allowlist.json` (optional) | the `messages` row                                                                                                                                                    |

A key of `frontend/messages/fr.json` is dead when its name appears as an identifier or inside a
string in no `.ts`, `.js`, `.mjs` or `.svelte` file under `frontend/src/` (the generated
`src/lib/paraglide/` excluded: it names every key). `m.key()`, `{ key }` imports and a
`{ labelKey: 'key' }` table all name it. Nothing in the app builds a key from a variable (checked
2026-11-07: no `m[...]`, no template literal feeding `m`); the one place that enumerates `m` is
`paraglideTestAlias.test.ts`, which checks the test build, not a product key.

## The ratchet

`bun .github/scripts/dead-code-ratchet.mjs frontend` (step `Dead-code ratchet` of `test-frontend`
in `ci.yml`, no fifth visible workflow). It compares each count with
`frontend/dead-code-baseline.json`:

- **more than the baseline fails**, and prints every item of that category: a new unused export is
  deleted, or allow-listed with a reason;
- **fewer than the baseline also fails** until `bun .github/scripts/dead-code-ratchet.mjs frontend
  --update` lowers the baseline, so a gain is locked the day it is made. `--update` refuses to
  raise any number.

**Run `bun x svelte-kit sync` in `frontend/` first on a fresh checkout** (`bun run check` does it):
without the generated `.svelte-kit/` types knip reports every route's `./$types` as unresolved and
misreads the dependencies. CI runs the step after the check.

The baseline is a COUNT per category, not a list, so two pull requests that each delete something
do not conflict. The target is every number at 0, after which the file is just zeros.

**The first baseline is the count measured when the ratchet first reaches `main`, not the count of
the day it was written** (2026-11-13: the PR sat in draft for days and `main` kept adding unused
exports, so the numbers were re-measured on the last merge: exports 411, types 178, duplicates 6).
Once it is on `main` it only goes down; the first export sweep is the next pull request.

**Re-merged 2026-11-14** (`main` had moved about 104 commits): knip found 31 new items, none with a
frontend caller. 29 were exports used only inside their own file (constants, helpers, interfaces: the
server keeps the same names exported for ITS callers) and lost their `export`; the other two
(`GameStatus`, `GenerationReport`) belong to the declared Minesweeper mirror and are allow-listed
above. The first CI run then proved a blind spot of knip: five `FORM_ANSWER_*` codes of
`forms/answerBounds.ts` are read through a NAMESPACE import (`answerBounds.test.ts` walks the contract's
codes with `bounds[code]`), which knip cannot follow, so they keep their `export` with a `@public` tag
and the reason. A de-export of a name that a test reaches by `import * as` is therefore checked by
grepping the test, not only the name. Nothing was deleted outright: every new item was live code, only over-exported.
`frontend/knip.json` is the only place a false positive is declared.

## Entry points, configured as reachable (never deleted)

knip's SvelteKit, Vite, Vitest and `package.json` plugins already find the routes, the hooks, the
workers named by `new URL(..., import.meta.url)`, every `*.test.ts` and the `package.json` scripts.
What they cannot see is declared in `knip.json`:

- `kit.config.js` (read by `vite.config.js`, which names the two adapters), `src/env.ts` (the
  SvelteKit 3 env declaration, read by `$app/env`), `src/lib/mlsServicePlatform.native.ts` (swapped
  in by `platformMlsService()` in `vite.config.js` for the native build), and
  `src/lib/workers/standIns/auth.ts` and `openExternal.ts` (linked by `worker.plugins`,
  `workerStandIns.js`, never imported by name), and `src/lib/workers/fixtures/*.fixture.ts` (the
  module a worker-scope test spawns with `new Worker(path)`, named by a string, never imported);
- `scripts/**` (run by hand or by the Makefile);
- `ignoreUnresolved`: the generated `$lib/wasm`, `$lib/proto/canari` and `$lib/paraglide`, which are
  not in git;
- `ignoreDependencies`: `emoji-picker-element-data` (read by `tools/emoji-data/sync.mjs`), and the two
  inlang plugins `@inlang/plugin-message-format` and `@inlang/plugin-m-function-matcher` (loaded by path
  from `project.inlang/settings.json`, which knip does not read);
  `ignoreBinaries`: `wasm-pack`. **`husky` is deliberately NOT listed (2026-11-18):** this page said
  it was; #3623 removed the entry together with the unused `husky` devDependency and the page was not updated. Measured with `bun x knip --dependencies`: knip
  reports no unlisted or unused `husky`, because `frontend/package.json` does not depend on the
  package at all - `scripts/install-husky.js` only points `core.hooksPath` at the tracked `.husky/`
  and imports nothing from it. An ignore entry for a name nothing declares is exactly what knip's
  configuration hints flag, so adding one would be a defect, not a fix.
- `ignoreIssues` `tsconfig.json: unlisted` (2026-11-18): the file's one external name is
  `extends: "$app/tsconfig"`, SvelteKit's pseudo-package that `svelte-kit sync` writes into
  `node_modules/$app/`. knip 6.45 reads an `extends` specifier as a dependency and called `$app`
  unlisted; `ignoreDependencies` cannot hold it, because knip's package-name parser rejects a
  specifier starting with `$` and skips the ignore list for it.

**Reached only by name, so a deletion needs a grep first**: Tauri commands (`invoke('cmd')` in TS
against `#[tauri::command]` in Rust), the Kotlin, Swift and Objective-C bridges in
`frontend/src-tauri/`, and NestJS providers wired by decorator. knip checks TS imports only; before
deleting an export that smells like a bridge, grep its name under `frontend/src-tauri/` and `apps/`.

**Four traps knip cannot see, met in the first export sweep (2026-11-07)**:

- **A declared duplicate keeps its exports.** `frontend/src/lib/bookings/zonedTime.ts` and the other
  frontend files of `.github/scripts/lib/declared-duplicates.mjs` are byte-for-byte copies of a
  NestJS file, where the "unused" function is used. Deleting it on one side breaks the
  `declared-duplicates` gate; their exports are `ignoreIssues` in `knip.json`.
- **A test that READS a source file by text** (`signOutEndsLiveSession.test.ts` slices
  `export function tearDownLiveSession(`) pins the `export` keyword without importing anything. Such
  an export carries `@public` and the name of the test in its JSDoc; knip honours the tag. The only
  detector is the full Vitest run, so a sweep always runs the whole suite, not the touched folders.
- **A wire shape checked by a contract test** (`src/lib/contracts/wireShapes.test.ts` extracts the
  `export interface PublishedCarte*` declarations of `carte/publish.ts` and compares them with the
  server's): its types are `ignoreIssues` in `knip.json`.
- A constant mirrored on the Rust side (`GRAINE_MIRROR_SESSIONS_PER_CHANNEL`) was documented as
  "mirrors the TypeScript one": when the TS copy was deleted the explanation moved to the Rust doc.
- `src/lib/guidance/newsDeclaration.ts` (2026-12-22): one reading of the what's-new declaration shared
  by `guideNews.test.ts` and the release's news gate `.github/scripts/news-gate.mjs`, a repo script
  outside `frontend/` that knip does not scan; `baseVersion` and `newsGateProblems` are read only
  there, so the file's exports are `ignoreIssues` in `knip.json`.

## How to allow-list

1. A false positive in knip: prefer an `entry` or `ignoreDependencies` line in `knip.json` with a
   reason in this page; a single symbol may carry a `/** @public */` JSDoc tag, which knip honours.
2. The frontend half of a DECLARED byte-for-byte duplicate (`.github/scripts/lib/declared-duplicates.mjs`,
   e.g. `src/lib/utils/users/visibleText.ts`): its exports mirror the server copy and cannot lose
   their `export` one side at a time, so the file gets an `ignoreIssues` entry in `knip.json`.
   Today two files: `visibleText.ts`, and `src/lib/minesweeper/game.ts` (the engine the server replays
   to judge a ranked score; compared as code, so its exports and types stay in step with
   `apps/social-service/src/minesweeper/engine/game.ts`, where the server uses them). And the
   vendored in-app browser gate, `src/lib/leaveInAppBrowser/detect.ts` and `gate.ts` (2026-11-25):
   byte-identical copies of `libs/leave-in-app-browser/`, whose exports the source's tests and
   MiConnect's nginx generator use ([leaving-in-app-browsers](frontend/leaving-in-app-browsers.md)).
3. A translation key reached without being named: add it to `frontend/dead-code-allowlist.json`,
   `{ "messages": { "the_key": "why it is reached" } }`. The reason is mandatory.

## Rust

`cargo` already warns on `dead_code` and clippy is part of the Rust jobs. The tree was read
on 2026-11-07 for a silenced one: every in-repo `allow(dead_code)` is a `cfg_attr(not(target_os =
...), allow(dead_code))` over code that exists for one platform (iOS, Android, macOS) with the
reason in the comment above it, or sits in the vendored `src-tauri/patches/` forks. None is a bare
silencing. A new one needs the same shape.

## Where it stands

Frontend only so far: the four NestJS apps are the next measurement to bring in (knip per app,
same ratchet). Progress is the baseline file itself.

## knip 6.51 sees exports used only inside their own file (2026-12-08)

knip 6.50.0 to 6.51.1 (Dependabot, the frontend development dependencies) began reporting an export
that is read only by its own file: nine of them (eight exports, one type), measured by running both
versions on the same tree. Each was checked: no other file imports it, the `export` was never
needed. The fix is the deletion of the `export` keyword, not a higher baseline. The baseline is
unchanged.
