## Reading owed - tauri 2.13, wry 0.58.2 and the three rebased forks, on both phones (2026-12-05)

target: 1.9.0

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

**Closing reading (Mi 9T, the alpha).** Sign in, open a conversation, send a message and a photo
(the plugin-http upload, the IPC, and the chat socket through the websocket fork). Open an overlay, press Back: it closes; Back on a root tab: the
app goes to the background (`adb logcat -s MainActivity`: `moving the task to the background`), and
reopening it is warm. Attach a GIF from Gboard (the `RustWebView` hook).

**Closing reading (iPhone 12, the alpha).** Sign in, open a conversation, pick 11 photos at once from
the library: 11 attachments, no "No such file". Kill and reopen the app: the session holds.
