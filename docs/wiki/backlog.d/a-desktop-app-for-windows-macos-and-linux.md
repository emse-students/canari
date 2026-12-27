## A desktop app for Windows, macOS and Linux, distributed unsigned (owner, 2026-11-27)

target: 1.12.6

_2026-12-27: the CI build per OS, the estate assertion and the real desktop keyring are built ([desktop-app](../desktop-app.md)). What is left is below. macOS is not urgent (owner, 2026-11-27); the owner's "dans tres longtemps" of 2026-12-19 ([decision](../decisions/2026-12-19/the-desktop-app-is-for-much-later.md)) still holds for the mail client's dependency ([mail-client](../mail-client.md))._

**Decided by the owner on 2026-11-27:** all three platforms, **unsigned** (no certificate, no Microsoft Store); SmartScreen on every Windows install and Gatekeeper's refusal on macOS are accepted (notarization with the existing Apple account is the reversible way out).

**What is left.**

1. **Updates without a store**: `tauri-plugin-updater` reading a signed manifest on the GitHub release. Needs the owner's Tauri update key pair (`bun tauri signer generate`): public half in `tauri.conf.json`, private half a repository secret, added to `infrastructure/MIGRATION.md`. Not built because the plugin cannot compile in without the key.
2. **A reading per release on a real machine of each OS** ([device-verification](../device-verification.md)): the Windows install read end to end on the lead's machine, Linux from the CI build under a virtual display plus the Secret Service leg on a real desktop, macOS later. Procedure in [desktop-app](../desktop-app.md#owed-and-why-it-is-not-built).
3. **The first green run of `desktop.yml` on Linux and Windows**: `v1.12.4-alpha.5` bundled on macOS only (the other two legs are fixed in the same pull request as this note and still to be read on the next alpha).
