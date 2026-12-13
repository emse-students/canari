## P3 - Custom Tabs pick a provider when the default browser has none

target: 1.10.2

Seen on the Mi 9T reading of `1.10.2-alpha.1` (2026-12-13): `tauri-plugin-customtabs` hands its intent to the OS default browser. On that phone the default is the LineageOS browser (`org.lineageos.jelly`), which has no Custom Tabs service, so the sign-in, sign-out and payer pages open in the external browser instead of an in-app tab. Chrome is installed but is not the default.

Not broken, only not in-app: the return still works through the `fr.emse.canari://` deep link.

**To build:** choose a Custom Tabs provider explicitly. `CustomTabsClient.getPackageName` with the default browser first, then any provider that answers the `CustomTabsService` intent; the chosen package is set on the intent. When none exists, open the external browser with a log line that accuses (a fallback is a signal, never a path).

**Reading, once built:** on the Mi 9T, the sign-in page opens in a tab inside Canari.

**Reading of 2026-12-13 (`1.10.2-alpha.2`, Mi 9T): FAILED, the pin never happens** ([record](../device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha2-a-new-groups-name-reaches-a-closed-phone-the-custom-tab-provider)). Sign-out and "Se connecter" both opened the identity-provider page in `org.lineageos.jelly` (it took window focus), and `CustomTabsPlugin` logged `openCustomTab: default=org.lineageos.jelly providers=[]` then `ERROR openCustomTab: no Custom Tabs provider installed ... falling back to the external browser`; no "custom tab pinned to" line at any point. Chrome (`com.android.chrome`) is installed and `cmd package query-services -a android.support.customtabs.action.CustomTabsService` lists its `CustomTabsConnectionService`, but `cmd package query-activities` for an https BROWSABLE VIEW lists ONLY Jelly: Chrome has no https VIEW activity that resolves on this phone, so `customTabsIntent`'s `.filter { it in viewHandlers }` (the service package must also handle an https VIEW) empties the list. The manifest `<queries>` are merged (`dumpsys package` shows both intents), so visibility is not the cause. **To fix:** drop the VIEW-handler filter (a Custom Tabs service is what a provider is; `chooseCustomTabsProvider` already prefers the default), or filter on the service only, then re-read. Reading stays owed on the next alpha.
