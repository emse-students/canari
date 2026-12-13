## P3 - Custom Tabs pick a provider when the default browser has none

target: 1.10.2

Seen on the Mi 9T reading of `1.10.2-alpha.1` (2026-12-13): `tauri-plugin-customtabs` hands its intent to the OS default browser. On that phone the default is the LineageOS browser (`org.lineageos.jelly`), which has no Custom Tabs service, so the sign-in, sign-out and payer pages open in the external browser instead of an in-app tab. Chrome is installed but is not the default.

Not broken, only not in-app: the return still works through the `fr.emse.canari://` deep link.

**To build:** choose a Custom Tabs provider explicitly. `CustomTabsClient.getPackageName` with the default browser first, then any provider that answers the `CustomTabsService` intent; the chosen package is set on the intent. When none exists, open the external browser with a log line that accuses (a fallback is a signal, never a path).

**Reading, once built:** on the Mi 9T, the sign-in page opens in a tab inside Canari.
