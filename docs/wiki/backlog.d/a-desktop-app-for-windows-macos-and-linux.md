## A desktop app for Windows, macOS and Linux, distributed unsigned (owner, 2026-11-27)

target: 1.12.6

_2026-12-28: the updater is built ([desktop-app](../desktop-app.md#updates)), waiting for the lead's key. The CI build per OS, the estate assertion and the real desktop keyring are built since 2026-12-27. What is left is below. macOS is not urgent (owner, 2026-11-27); the owner's "dans tres longtemps" of 2026-12-19 ([decision](../decisions/2026-12-19/the-desktop-app-is-for-much-later.md)) still holds for the mail client's dependency ([mail-client](../mail-client.md))._

**Decided by the owner on 2026-11-27:** all three platforms, **unsigned** (no certificate, no Microsoft Store); SmartScreen on every Windows install and Gatekeeper's refusal on macOS are accepted (notarization with the existing Apple account is the reversible way out).

**What is left.**

1. **The updater key pair and the first signed build, all the lead's** (the code is merged; every desktop build FAILS until step c, by design):
   a. `cd frontend && bun tauri signer generate -w ../../updater.key` (outside the repository; choose a password). It prints the public key and writes `updater.key.pub`.
   b. Store the private half and its password as REPOSITORY secrets: `gh secret set TAURI_SIGNING_PRIVATE_KEY < ../../updater.key` and `gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep a copy of the key and password in the private notes: a lost key strands every installed client (they could never verify the next build, and would need a manual download).
   c. Put the content of `updater.key.pub` (one base64 line, as is) in `plugins.updater.pubkey` of `frontend/src-tauri/tauri.conf.json` and merge that one-line pull request. Never change the key afterwards without a manual reinstall for everyone.
   d. Cut an alpha (`gh release create vX.Y.Z-alpha.N --prerelease --generate-notes`) and check `desktop.yml` is green on Linux and Windows: the `.sig` files are in the run's artefacts.
   e. Install the Windows setup from that alpha on the lead's PC with a test account, and KEEP IT INSTALLED. An alpha never self-updates (see [desktop-app](../desktop-app.md#updates)), so the update itself is read at the first stable: install the stable's Windows setup instead, then, when the NEXT stable ships, confirm the tray item offers it and installs it, and the session survives.
2. **A reading per release on a real machine of each OS** ([device-verification](../device-verification.md)): the Windows install read end to end on the lead's machine, Linux from the CI build under a virtual display plus the Secret Service leg on a real desktop, macOS later. Procedure in [desktop-app](../desktop-app.md#owed-and-why-it-is-not-built).
3. **The first green run of `desktop.yml` on Linux and Windows**: `v1.12.4-alpha.5` bundled on macOS only (the other two legs are fixed in the same pull request as this note and still to be read on the next alpha).
