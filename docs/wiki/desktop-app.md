# The desktop app (Windows, Linux, macOS), through GitHub releases

Owner, 2026-11-27: build it after the reliability tiers, on all three desktop platforms, first **unsigned** (no
code-signing certificate, no Microsoft Store). **2026-12-30: signing where it costs nothing** - macOS notarized with
the existing Apple account, Windows signed through SignPath Foundation, a discreet download line on the web
([decisions](decisions/2026-12-30/desktop-install-and-signing.md)); everything below on signing is opt-in by secret.
macOS "ne presse pas du tout" (2026-11-27): Windows and Linux are the first scope. Entries:
[backlog](backlog.d/a-desktop-app-for-windows-macos-and-linux.md), the web line is an item of the same backlog entry.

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

## Updates

Built with the 1.12.6 work (owner, 2026-11-27: automatic updates with the Tauri updater). **Nothing here
works until the lead generates the key pair** ([what the lead does](backlog.d/a-desktop-app-for-windows-macos-and-linux.md)):
until then every desktop build FAILS at its first step, naming the missing half, rather than shipping an
updater nobody can verify.

- **Two halves of one key pair.** The PRIVATE half signs each build: repository secrets
  `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (levels in
  [MIGRATION](../../infrastructure/MIGRATION.md)). The PUBLIC half is `plugins.updater.pubkey` in
  `tauri.conf.json`, committed, which every client verifies a download against. `desktop-updater-preflight.sh`
  asserts both before the build runs (an empty or non-minisign public key fails too), then **test-signs a
  throwaway file** so a wrong `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` fails in seconds: the first build
  (1.12.5-alpha.2) died at signing, after 8 minutes of compiling per leg, with "Wrong password for that key".
- **Signed artefacts.** `src-tauri/tauri.updater.conf.json` (`createUpdaterArtifacts`) is merged into the
  desktop build only, so the phones never read it. The updater file of each OS is the AppImage, the NSIS
  setup, and on macOS the `.app.tar.gz` (made only when the `app` bundle is a target, hence
  `dmg,app`), each with its `.sig`. `desktop-collect.sh` fails the leg on an updater file without its
  signature.
- **The manifest is a stable's, and last.** `desktop-update-manifest.sh` writes `latest.json`
  (`windows-x86_64`, `linux-x86_64`, `darwin-*`) in the stable's `desktop-attach-stable` job, uploaded
  AFTER the installers it points at. Windows and Linux are required in it, macOS may be absent. Clients
  read `releases/latest/download/latest.json`, the newest stable.
- **A pre-release carries its full version and follows the stable channel** (2027-01-02).
  `tauri.conf.json` holds the numeric core for the phones, and the desktop build overrode nothing: the
  `1.12.5-alpha.3` app (the broken window origin) reported `1.12.5`, compared itself with the stable
  `1.12.5`, answered "already on the latest version" and could only be reinstalled by hand.
  `desktop-version-conf.sh` now writes the release's full version into the desktop build's configuration
  (`desktop-version-conf.test.sh`), and `X.Y.Z-alpha.N` orders below `X.Y.Z`. The updater only moves up,
  so an alpha of the NEXT version is never moved back; no manifest lists an alpha, so an alpha never
  updates to a later alpha. **Accepted**: taking the stable moves a dev alpha onto production, by a click, as a store
  update does. NSIS compares with semver, the macOS bundle takes the suffix unchecked; for `apt` an alpha
  `.deb` sorts ABOVE its stable (a Debian revision). Not self-updating: a Linux `.deb` install (only an AppImage can replace itself) and a build
  with no public key. Alphas built before this change keep their bare core version.
- **The client** (`src/desktop_updater.rs`): a check 60 s after launch and every 6 h downloads the update
  in the background and verifies the signature (inside the plugin's `download`), then arms the tray item
  "Installer la version X et redémarrer". **Nothing installs behind the user's back**: installing closes
  the app (the Windows installer exits the process), and a closed app drops the chat socket and the
  notifications. The tray label is a Rust literal like the other tray labels (the tray has no Paraglide).
- **What CI proves**: the pure decision (`disabled_reason`), the script shapes
  (`desktop-version-conf.test.sh`, `desktop-collect.test.sh`, `desktop-update-manifest.test.sh`,
  `desktop-arm.test.mjs`), and that the crate compiles with the plugin. **It does not prove** a real
  signed update installing: that is a reading, below.

**The window between a stable and its manifest.** A stable is `latest` on GitHub the moment it is created, but `latest.json` is attached only by `desktop-attach-stable`, after `serve-prod` (both stores took the version). Until then `releases/latest/download/latest.json` answers 404: each client logs a warn and checks again 6 h later, so updates pause for that window and nothing breaks. A check or download that fails (a bad signature included) is logged at warn on every 6-hour pass; there is no counter yet.

## The window origin

**The desktop window loads from Tauri's own origin** (`http://tauri.localhost` on Windows, `tauri://localhost` on macOS and Linux),
the origins every server already knows ([sessions](sessions.md#the-credential-a-client-carries-itself): on `tauri://localhost` the
refresh credential travels in a header). It used to be served by `tauri-plugin-localhost` on `http://localhost:1421`: that plugin
came with the April 2026 desktop prototype (commit `a5800e705a`) so that the OIDC redirect stayed `http://` for WebKitGTK, which
blocks redirects to a `tauri://` URL. Nothing else depends on it, but that origin was never in any CORS list, the refresh transport
or the Authentik clients, so **`v1.12.5-alpha.3` opened on "cannot reach Canari from this network"** (a preflight with
`Origin: http://localhost:1421` answers 404, with `http://tauri.localhost` 204). Adding `localhost:1421` to the lists was refused: a
`http://localhost` origin is shared with any local software and the refresh cookie would be third-party.

`.github/scripts/tests/desktop-origin.test.mjs` fails if the localhost plugin or an external window URL returns, or if a server
list loses a desktop origin or a MiConnect provider loses a desktop URL. **The sign-in needed its own fix**: the
callback `<origin>/auth/callback` was registered for no desktop origin. The dev provider lists `http://tauri.localhost` and
`tauri://localhost` (login and logout) since 2026-12-30, **production's since 2027-01-02** (owner): the stable `1.12.5`
desktop app answered "Redirect URI Error" there; the lead added the four entries live and the blueprint keeps them. **Read on a real machine, not proven by CI**: the Windows sign-in end to end; on Linux, that
the redirect back to `tauri://localhost/auth/callback` is not blocked by WebKitGTK (the reason the plugin existed; if it is, Linux
needs the system browser and a deep link instead); and the app's CSP, which a tauri-served window now enforces (it did not on a
remote localhost page).

## Signing

**Opt-in by secret, never silent** (`.github/scripts/desktop-signing.sh`, test `desktop-signing.test.sh`): no secret of a
group is a `::warning::` naming each one and the build goes on unsigned; some but not all is an `::error::` (a half-wired
signing is a mistake); all present signs.

- **macOS** (every build, alpha included): Tauri signs with a Developer ID Application certificate and notarizes and staples the
  app. The script hands Tauri its own variable names (`APPLE_CERTIFICATE`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`,
  `APPLE_API_KEY`, `APPLE_API_KEY_PATH`) only when the certificate trio (`MACOS_DEVID_*`, the opt-in trigger) is complete; the App Store Connect key is then required too. The certificate secrets are NEW and named `MACOS_DEVID_*`,
  because the iOS build's `APPLE_CERTIFICATE_BASE64` and `APPLE_SIGNING_IDENTITY` hold an Apple DISTRIBUTION certificate, a
  different kind. Notarization reuses the iOS build's App Store Connect key (`APP_STORE_CONNECT_KEY_ID`, `_ISSUER_ID`,
  `_API_KEY_P8`), written to a file in `RUNNER_TEMP` for Tauri.
- **Windows** (stables only): the NSIS setup is uploaded to SignPath Foundation (`signpath/github-action-submit-signing-request`,
  pinned to a commit), signed under policy `release-signing`, put back, and **signed again for the updater**: Authenticode changes
  the file's bytes, so the build's `.sig` no longer matches and `tauri signer sign` redoes it. `release-signing` needs an approver
  on SignPath's side per request, so an alpha is never sent and the step waits up to two hours; the cost is that the shared
  `release` concurrency group is held that long (the other estate jobs do not wait on `desktop`).
- **Windows is unsigned for now (2026-12-31)**: SignPath Foundation refused the application for lack of public visibility (stars, articles, outside references); the owner sent one reply listing the school domain, the school accounts, the user count and the two store listings. Until a yes, the secrets are absent and the build goes on unsigned with its `::warning::`; a paid SignPath plan was judged not worth it for the desktop app's few users.
- **The Developer ID `.p12` must be exported with `openssl pkcs12 -export -legacy -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1`** (2026-12-31): macOS `security import` refuses OpenSSL 3's default (AES-256, PBKDF2, SHA-256 MAC), which failed the `1.12.5-alpha.4` Desktop macOS build AND the first signed macOS build of the `1.12.5` stable, each with "failed to import the signing certificate as a PKCS#12".
- **The import is done by `desktop-signing.sh` itself, not by Tauri (2027-01-01)**: `1.12.6-alpha.3` still died with `SecKeychainItemImport: The user name or passphrase you entered is not correct` although the `.p12` had been re-exported in the legacy form (Tauri's own import hides which input was wrong). The script now decodes the `.p12` (CR/LF and spaces stripped from the base64), strips CR/LF from the password, imports into a temporary keychain (`security import -P`, `-T /usr/bin/codesign`, `set-key-partition-list`, keychain put on the search list), checks the identity is in it, and hands Tauri only `APPLE_SIGNING_IDENTITY` plus the notarization key (no `APPLE_CERTIFICATE`, so Tauri imports nothing). A refusal is an `::error` carrying the macOS message, the password length and the likely causes, never a secret. If it still refuses with the same message on a CR/LF-free password, the password secret itself is wrong for that file: re-save it. Proof needs a real macOS run (the test stubs `security`).
- **Linux** has no signing; the `SHA256SUMS_*.txt` files remain. They list the versioned files only: the version-less aliases of a stable (`Canari_<os>.<ext>`, [the web line](#the-web-apps-line)) are byte copies made later, in the attach job, and are not listed - compare against the versioned name.

## The web app's line

On the WEB app only (wide screen, computer; not Tauri, not a phone), the Menu has a row "Appli pour Windows, Mac et Linux" (group
Compte, `dashboardSections.ts`) leading to Settings > About, which shows what the app is, on Windows one sentence about the
SmartScreen warning ("Informations complementaires" then "Executer quand meme"), and the download button. The OS comes from the
user agent (`desktop/desktopInstaller.ts`; an Android phone says "Linux", an iPad says "Macintosh", both are refused). **The
link is a version-less alias on the newest stable** (`.../releases/latest/download/Canari_windows.setup.exe`, `Canari_macos.dmg`,
`Canari_linux.AppImage`), added by `desktop-stable-aliases.sh` in the stable's attach job only. **Held OFF** by
`DESKTOP_APP_PROMO_COMPILED = false` until the updater reading passes; the first stable cut after this merged is the first to
carry the aliases. CI proves the OS detection, every gate of the offer and the row's place (`desktopInstaller.test.ts`,
`dashboardSections.test.ts`) and the alias script; it does not prove a real download.

## What the lead and the owner do by hand

Nothing below is done by the repository; no secret is ever created or printed by an agent.

**macOS (the lead, with the Apple account in the developer portal).**
1. Create a CSR: `openssl req -new -newkey rsa:2048 -nodes -keyout devid.key -out devid.csr -subj "/CN=Canari Developer ID"`.
2. Create the certificate "Developer ID Application" from it. Apple restricts Developer ID certificates to the **Account Holder**:
   if the lead's login is not the Account Holder, the owner does this step in developer.apple.com > Certificates. (The App Store
   Connect API has a certificate endpoint, but whether OUR key's role may mint this type is not measured; the portal is the sure way.)
3. Download the `.cer`, build a `.p12` (`openssl pkcs12 -export -legacy -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -inkey devid.key -in devid.pem -out devid.p12`, the `.cer` first
   converted with `openssl x509 -inform der`), with a password you invent.
4. Set repository secrets: `MACOS_DEVID_CERTIFICATE_BASE64` (`base64 -w0 devid.p12`), `MACOS_DEVID_CERTIFICATE_PASSWORD`,
   `MACOS_DEVID_SIGNING_IDENTITY` (the full name, "Developer ID Application: <name> (<team id>)").
5. Check the existing App Store Connect key may notarize (its role must be Developer or higher; a team key, not an individual key).
6. Dispatch `desktop.yml` by hand; the macOS leg's log says "will be signed and notarized", then read the dmg on a Mac
   (Gatekeeper must open it with no override) and delete `devid.key`, the CSR and the `.p12` from the machine.

**Windows (the owner).** Apply to SignPath Foundation with the prepared dossier (kept outside the repository, never sent by an
agent); read their conditions first. When accepted: create project `canari`, signing policy `release-signing` (an approver: the
owner or the lead) and artifact configuration `windows-setup` (a ZIP holding the one `*-setup.exe`), connect the GitHub
repository as trusted build system, then set the repository secrets `SIGNPATH_API_TOKEN` and `SIGNPATH_ORGANIZATION_ID`. The
first stable after that sends its setup; approve the request on SignPath, then read the installer's publisher on Windows.

## Owed, and why it is not built

1. **The updater key pair and the first signed build** are the lead's (steps in the
   [entry](backlog.d/a-desktop-app-for-windows-macos-and-linux.md)). The first update read end to end
   needs two stables with the first installed: see the entry.
2. **A reading per release on a real machine of each OS**, like the phones
   ([device-verification](device-verification.md)). Windows: install the NSIS setup from an alpha on the
   lead's machine, pass SmartScreen, sign in, send and receive, close to the tray and reopen, restart the
   app and confirm it still holds the session (the keyring round trip). Linux: no desktop on the bench,
   so CI builds the AppImage and `.deb`; a launch under a virtual display is the reading, and the Secret
   Service leg (a running keyring daemon) is read on a real Linux desktop. macOS: later, same checks,
   plus the Gatekeeper path, and the keychain: the unsigned app's code identity changes with each build, so macOS may re-prompt for the keychain item at every new version (an unlock, or the stored MLS key reads as lost): read it across two alphas.
3. **A change to `desktop.yml` is read on a runner**: dispatch it by hand (`workflow_dispatch`) before
   the alpha that carries it.

## Why it matters beyond itself

A native desktop app can open a raw TCP connection, which a browser page cannot: the precondition of the
mail client on the apps ([mail-client](mail-client.md)).

## Related

[mobile](frontend/mobile.md) (which platform build picks which MLS service),
[sessions](sessions.md#the-credential-a-client-carries-itself) (WKWebView drops the refresh cookie on
`tauri://localhost`, so macOS carries it in `X-Canari-Refresh`).
