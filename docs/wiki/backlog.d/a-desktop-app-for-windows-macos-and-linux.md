## A desktop app for Windows, macOS and Linux: what is left is the lead's and the owner's hands (owner, 2026-11-27)

target: 1.12.6

_2026-12-30: the updater, the CI build per OS, the estate assertion, the real desktop keyring, the signing wiring (macOS notarization, Windows through SignPath) and the web app's download line are all BUILT ([desktop-app](../desktop-app.md)). Nothing left here is code: it is the secrets and the readings below. macOS is not urgent (owner, 2026-11-27); the owner's "dans tres longtemps" of 2026-12-19 ([decision](../decisions/2026-12-19/the-desktop-app-is-for-much-later.md)) still holds for the mail client's dependency ([mail-client](../mail-client.md))._

**Decided by the owner on 2026-12-30** ([decisions](../decisions/2026-12-30/desktop-install-and-signing.md)): a discreet web line, macOS notarized with the existing Apple account, Windows signed through SignPath Foundation at no cost. The line is switched on by the entry [the web app's desktop line](the-web-apps-desktop-line.md).

**What is left, and why it is not code.**

0. **The window-origin fix, read on the next alpha** ([desktop-app](../desktop-app.md#the-window-origin)): on Windows the app must open and sign in (dev); on Linux the redirect back to `tauri://localhost` must not be blocked; and production's MiConnect provider needs the four desktop entries before the first stable that ships it (a lead decision on the owner-sensitive client).

1. **macOS notarization: three secrets the lead creates** (steps in [desktop-app](../desktop-app.md#what-the-lead-and-the-owner-do-by-hand)): the Developer ID Application certificate (`MACOS_DEVID_CERTIFICATE_BASE64`, `MACOS_DEVID_CERTIFICATE_PASSWORD`, `MACOS_DEVID_SIGNING_IDENTITY`). The notarization key is the iOS build's existing App Store Connect key. Until they exist the macOS leg builds unsigned and says so as a warning naming each missing secret.
2. **SignPath Foundation: the application is the owner's** (the dossier is prepared outside the repository; nobody has applied). Once accepted: `SIGNPATH_API_TOKEN` and `SIGNPATH_ORGANIZATION_ID`, and a project `canari`, policy `release-signing`, artifact configuration `windows-setup`. Until then a stable's Windows leg says it is unsigned, as a warning.
3. **The first signed build, the lead's** (the updater key pair exists since 2026-12-28; never change `plugins.updater.pubkey` without a manual reinstall for everyone): cut an alpha and check `desktop.yml` is green on Linux and Windows (the `.sig` files are in the run's artefacts). Install the Windows setup from it on the lead's PC with a test account and KEEP IT INSTALLED; an alpha never self-updates ([desktop-app](../desktop-app.md#updates)), so the update is read at the first stable: install that stable's setup, and when the NEXT stable ships confirm the tray item offers it, installs it, and the session survives.
4. **A reading per release on a real machine of each OS** ([device-verification](../device-verification.md)): Windows read end to end on the lead's machine, Linux under a virtual display plus the Secret Service leg on a real desktop, macOS later. Procedure in [desktop-app](../desktop-app.md#owed-and-why-it-is-not-built).
5. **The first green run of `desktop.yml` on Linux and Windows**: `v1.12.4-alpha.5` bundled on macOS only (the other two legs were fixed since and are read on the next alpha).
