## Switch on the web app's desktop download line, after the updater is read (owner, 2026-12-30)

target: 1.12.7

_Built and held OFF: `DESKTOP_APP_PROMO_COMPILED` in `frontend/src/lib/features.ts` is `false`. Owner, 2026-12-30: "Une ligne discrète dans le menu", and the offer to everyone comes "après le stable du 9/01" ([decisions](../decisions/2026-12-30/desktop-install-and-signing.md))._

**The lead flips it** (one-line commit) when BOTH hold: the updater reading of [the desktop entry](a-desktop-app-for-windows-macos-and-linux.md) passed (an installed stable took the next stable by itself, the session survived), and the newest stable release carries the version-less installer aliases (`gh release view --json assets` lists `Canari_windows.setup.exe`; they are added by the stables cut after this change merged). Then check on the web app, wide, on Windows: the Menu has the line "Appli pour Windows, Mac et Linux", it leads to Settings > About, which shows the sentence about the SmartScreen warning and a download button; nothing shows on a phone, in the Android and iOS apps, or in the desktop app. Delete this entry once flipped and read.
