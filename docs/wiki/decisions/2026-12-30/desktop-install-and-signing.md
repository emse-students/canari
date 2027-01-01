# The desktop line on the web, and signing the desktop apps (2026-12-30)

**Charter**: principle 3 (your attention is not for sale: nothing pops up, one quiet line), principle 6 (kindness: the
warning is said BEFORE the download), principle 7 (simplicity), [principes](../../../principes.md). Owner answers, in his words.

1. **"Une ligne discrète dans le menu"**: on the WEB app, wide screen, computer only (not the native apps, not a phone),
   one entry "Appli pour Windows, Mac et Linux" in the Menu and a block in Settings > About. It reads the OS and links the
   newest STABLE release's installer. Nothing pops up by itself. **"Après le stable du 9/01"**: it is OFF until the updater
   reading passes at 1.12.6 (flag `DESKTOP_APP_PROMO_COMPILED`, a build-time constant like every other switch in
   `features.ts`; the lead flips it, [entry](../../backlog.d/a-desktop-app-for-windows-macos-and-linux.md)).
2. **macOS notarization, "Oui"**, with the existing Apple developer account: a Developer ID Application certificate plus
   the App Store Connect API key the iOS build already holds.
3. **Windows signing at 0 euro**: SignPath Foundation, for public open-source projects. Nobody has applied or written to them;
   the application text is prepared outside the repository for the owner to submit.

**The file the line links is a version-less ALIAS, chosen over resolving the version at runtime.** A stable's installers are
`Canari_<version>_windows.setup.exe`; GitHub's `releases/latest/download/<name>` needs the exact name. Reading `latest.json` or
the releases API from the web page would add a cross-origin request to a third party (CORS, rate limit, a request on every Menu
open) for a name that is a pure function of the OS. So `desktop-stable-aliases.sh` copies, in the stable's attach job only,
`Canari_windows.setup.exe`, `Canari_macos.dmg`, `Canari_linux.AppImage` (and `.deb`) beside the versioned files. `latest` is the
newest stable, so the link never moves, and a pre-release can never own the name. Reversible: delete the script and the flag.

**Windows signing is for stables only** (SignPath's release policy needs an approver per request, wrong for every alpha); an
Authenticode signature changes the bytes, so the updater signature is made again on the signed file. Everything is opt-in by
secret and NEVER silent: a missing secret is a warning naming it, a half-set group is an error ([desktop-app](../../desktop-app.md#signing)).
