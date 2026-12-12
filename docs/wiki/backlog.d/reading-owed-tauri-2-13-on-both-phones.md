## Reading owed - tauri 2.13, wry 0.58.2 and the three rebased forks, on both phones (2026-12-05)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: bench accounts, 11 photos on the iPhone, a peer for a notification
reading-procedure: Mi 9T with logcat: send a text and a photo; Back closes an overlay; Back on a root tab backgrounds and reopens warm; Back after a reload or auth redirect steps to the previous page; attach a non-empty file and a Gboard GIF. PASS = all of it, no [WRY_MAIN_PIPE] error or "can't intercept service worker requests". iPhone: pick 11 photos (11 attachments), kill and tap a notification (cold start opens that conversation), kill and relaunch (session holds).

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): the Back, GIF and file-attach items need the Android system picker and keyboard, and the "[WRY_MAIN_PIPE]" check needs a log the release build does not write (the earlier back-stack sitting saw no crash). Left: the iPhone half._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-05: tauri 2.12 -> 2.13, wry 0.57.1 -> 0.58.2 (the fork rebased, every `CANARI PATCH`
hunk kept), `tauri-plugin-dialog` 2.8.3 -> 2.9.0 (the fork rebased, iOS sources unchanged upstream),
`tauri-plugin-websocket` 2.5.0 -> 2.5.1 (the fork rebased: upstream changed only its dependencies,
`tokio-tungstenite` 0.30 among them), `plugin-fs` 2.8.0, `plugin-http` 2.10.0. CI compiles both apps;
nothing in it runs one. Upstream
changed three paths the app leans on, and only a phone shows them
([mobile](../frontend/mobile.md#wry-main-pipe-patch)):

- **Android IPC** now arrives through `WebViewCompat.addWebMessageListener` (wry 0.58), with the
  sender's origin as its URL, instead of `addJavascriptInterface` and the last-started URL.
- **Android Back**: tauri's own back callback is enabled only while the WebView can go back (#16548);
  `MainActivity` keeps `handleBackNavigation = true`, so wry's callback still reaches
  `MainActivity.onBackPressed`.
- **iOS** loads the app at `tauri://localhost/` instead of `tauri://localhost` (#16638).

**Closing reading (Mi 9T, the alpha).**
- Sign in, open a conversation, send a message and a photo (the plugin-http upload, the IPC, and the
  chat socket through the websocket fork).
- Open an overlay, press Back: it closes. Back on a root tab: the app goes to the background
  (`adb logcat -s MainActivity`: `moving the task to the background`), and reopening it is warm.
- Back across a full-page entry: after a reload, and after an auth redirect, Back steps to the
  previous page and never to a blank or wrong one (wry 0.58's `onPageStarted` host guard in
  `RustWebViewClient`).
- Attach a file through the file chooser whose content is not empty: the composer gets the whole
  file, never an empty one (the `PickedFiles` hunk in `RustWebChromeClient.kt`).
- Attach a GIF from Gboard (the `RustWebView` hook).
- Throughout, `adb logcat` carries no `[WRY_MAIN_PIPE]` error and no `WebView can't intercept
  service worker requests to custom protocol hosts`.

**Closing reading (iPhone 12, the alpha).**
- Sign in, open a conversation, pick 11 photos at once from the library: 11 attachments, no "No such
  file".
- Kill the app, then tap a message notification: the cold start opens that conversation.
- Kill and reopen the app from its icon: the session holds and the app lands on its normal route,
  now served at `tauri://localhost/` (#16638).

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Mi 9T on the current alpha (logcat on `MainActivity`, `RustWebViewClient`, `WRY_MAIN_PIPE`): sign in, open a conversation, send a text and a photo.
2. Open an overlay and press Back (it closes); Back on a root tab moves the task to the background and a warm reopen works; reload a full-page entry, trigger an auth redirect, then Back (previous page, never blank).
3. Attach a non-empty file through the chooser (the composer holds the whole file) and a Gboard GIF. PASS: all of it, and no `[WRY_MAIN_PIPE]` error or `can't intercept service worker requests` in logcat.
4. iPhone 12: pick 11 photos at once (11 attachments, no "No such file"); kill the app and tap a message notification (cold start opens that conversation); kill and relaunch from the icon (session holds).
