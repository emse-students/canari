# The desktop app (Windows, Linux, macOS), distributed unsigned

Owner, 2026-11-27: build it after the reliability tiers, on all three desktop platforms, **unsigned** (no
code-signing certificate, no Microsoft Store). The owner accepts SmartScreen on every Windows install
and Gatekeeper's refusal on macOS until the user allows the app in the system settings (notarizing with
the existing Apple account is the reversible way out). macOS "ne presse pas du tout" (same day): Windows
and Linux are the first scope. Entry: [backlog](backlog.d/a-desktop-app-for-windows-macos-and-linux.md).

## What exists

The Tauri project already targeted the desktop: `bundle.targets` is `all`, `lib.rs` has `#[cfg(desktop)]`
paths (a tray icon, a close that hides the window so the socket and the notifications survive, a fixed
local port in release), and [account-restore](account-restore.md) names `http://tauri.localhost` as the
Windows origin (WebView2). Added with the 1.12.6 work:

- **A build per OS in CI**: `.github/workflows/desktop.yml`, a `workflow_call` library (never a fifth
  visible workflow, [cicd](cicd.md)), called by the `desktop` job of `release.yml`. It builds from the
  bump's commit like the phones, with `contents: read` and no persisted credential, and uploads the
  installers as run artefacts named `Canari_<version>_<linux|windows|macos>.<ext>`, with a
  `SHA256SUMS_<os>.txt` beside them (an unsigned binary has no publisher; the digest is what a user can
  compare). A name collision between two bundles fails the leg.
- **Attaching is last.** `desktop-attach-stable` waits for `serve-prod` SUCCESS (which waits for both
  stores) and `desktop-attach-dev` for `serve-dev`, both through the `attach-desktop` composite action:
  a public client of version X pointing at production must never exist while production still serves
  X-1. They are plain success dependencies, no `always()`. An alpha on an estate with dev disabled
  attaches nothing, and the `desktop-not-attached` job says so at warning level (the installers stay in the
  run's artefacts).
- **Nothing else waits for the build.** No estate job names `desktop` in its `needs`, so a red desktop
  leg never delays production or a store; "Re-run failed jobs" re-runs it alone. The one cost is the
  shared `release` concurrency group, held until the slowest leg ends. A server-only release skips it.
  `desktop-arm.test.mjs` holds that shape (mutation: dropping `serve-prod` from the stable attach job's
  `needs` fails it).
- **A hand dispatch** (compile check) attaches nothing, and `prerelease: false` (the production
  environment's secrets) is refused off `main`.
- **Named bundles, never `all`**: Linux `appimage,deb`; Windows `nsis` only, because the MSI (WiX)
  refuses a pre-release version such as `1.12.6-alpha.1`; macOS `dmg`, universal (`aarch64` and
  `x86_64`). macOS is the one `optional` leg (`continue-on-error`), a failure there is shown and does
  not fail the run.
- **Installers are collected from the top level of each bundler directory, never by a recursive walk** (`.github/scripts/desktop-collect.sh`, `desktop-collect.test.sh`): the AppImage bundler leaves `appimage/tools/linuxdeploy-plugin-appimage.AppImage`, which `v1.12.4-alpha.5` took for a second installer. The refusal of two bundles for one release name stays. Windows installs the prebuilt `wasm-pack.exe` through `scripts/install-wasm-pack.sh` (Git Bash reports `MINGW64_NT`, which the script used to refuse).
- **The estate is asserted, not assumed.** A downloaded binary cannot be re-pointed, so
  `.github/scripts/native-frontend-env.sh` (the ONE implementation `android.yml`, `ios.yml` and `desktop.yml` all call) writes the frontend `.env` and refuses an alpha that does
  not read dev or a stable that does not read production (the verdict is `lib/backend-url.sh`'s, the
  one copy the web, Android and iOS builds share). `native-frontend-env.test.sh` runs the real script.
- **Pre-releases ship desktop assets too** (the reversible option, decided here): an alpha is how a
  reading on a real machine is taken, and it points at dev exactly like the phone alphas.
- **The desktop keyring is a real store.** keyring 3 has no default backend: a target naming none builds
  its in-memory mock, whose `set_password` succeeds and whose next lookup finds nothing, so on Windows
  and Linux the MLS device key would have been lost at every launch (only `apple-native` was named).
  The vendored `tauri-plugin-keystore` now names `windows-native` (Credential Manager) and, on Linux,
  `linux-native-async-persistent` with `async-io` and `crypto-rust` (the Secret Service over pure-Rust
  zbus, the kernel keyring as cache: no system library to install, and no second runtime nested in
  Tauri's). **What CI proves**: `src-tauri/tests/desktop_keyring.rs` asks keyring which backend the build
  got and fails on its in-memory mock (persistence `EntryOnly`); it runs in the `src-tauri` step of the
  Rust job (`cargo test --all-targets`) on Linux, so removing the plugin's target features fails CI
  there (checked locally on Windows by removing `windows-native`). It does not prove a Secret Service
  round trip, which needs a desktop session: that is a reading. A Windows-only unit test in the plugin
  (a second `Entry` reads what the first wrote) is run by hand, the vendored plugin's own tests not
  being part of CI.

## Owed, and why it is not built

1. **Updates without a store** (`tauri-plugin-updater`, a signed manifest on the release). It needs a
   Tauri update key pair generated by the owner (`bun tauri signer generate`), the public half in
   `tauri.conf.json` and the private half as a repository secret named in `infrastructure/MIGRATION.md`.
   Without the key the plugin cannot compile in, and a placeholder key would ship a dead updater. Until
   then a new version is a new download.
2. **A reading per release on a real machine of each OS**, like the phones
   ([device-verification](device-verification.md)). Windows: install the NSIS setup from an alpha on the
   lead's machine, pass SmartScreen, sign in, send and receive, close to the tray and reopen, restart the
   app and confirm it still holds the session (the keyring round trip). Linux: no desktop on the bench,
   so CI builds the AppImage and `.deb`; a launch under a virtual display is the reading, and the Secret
   Service leg (a running keyring daemon) is read on a real Linux desktop. macOS: later, same checks,
   plus the Gatekeeper path, and the keychain: the unsigned app's code identity changes with each build, so macOS may re-prompt for the keychain item at every new version (an unlock, or the stored MLS key reads as lost): read it across two alphas.
3. **The first CI run of `desktop.yml` is itself a reading.** Nothing here has ever been compiled for a
   desktop bundle on a runner: dispatch it by hand (`workflow_dispatch`) before the first
   alpha that carries it, and fix what the three legs say.

## Why it matters beyond itself

A native desktop app can open a raw TCP connection, which a browser page cannot: the precondition of the
mail client on the apps ([mail-client](mail-client.md)).

## Related

[mobile](frontend/mobile.md) (which platform build picks which MLS service),
[sessions](sessions.md#the-credential-a-client-carries-itself) (WKWebView drops the refresh cookie on
`tauri://localhost`, so macOS carries it in `X-Canari-Refresh`).
