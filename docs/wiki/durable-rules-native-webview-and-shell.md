# Mobile rules: the WebView, the shell and the platform differences

The mobile apps are the web app running inside a Tauri WebView (WKWebView on iOS, Android System WebView on Android), wrapped in a native shell. The document's origin is the shell's, not the backend's, and the platform is not the web: paths, cookies, keyboards, system bars and downloads all behave differently. Read this page before touching layout near the keyboard or system bars, any URL the page builds, a server origin list, the Android manifest, or anything that must behave the same on both platforms.

## Where the code is

- Keyboard: `frontend/src/lib/stores/keyboardViewport.svelte.ts` (the one writer), variables defined in `frontend/src/app.css`.
- API URLs: `frontend/src/lib/utils/apiUrl.ts` (`apiAssetUrl()`), guarded by `frontend/src/lib/utils/apiUrl.absolute.test.ts`.
- Safe-area variable: the inline script in `frontend/src/app.html`. Platform read: `platform()` in `frontend/src/lib/utils/appVersion.ts` (`@tauri-apps/plugin-os`).
- Android: `frontend/src-tauri/gen/android/app/src/main/` (`AndroidManifest.xml`, `res/xml/data_extraction_rules.xml`, `MainActivity.kt`). iOS: `frontend/src-tauri/gen/apple/Sources/canari/` (`canari_ios.mm`).
- Server origin lists: `apps/{core-service,chat-delivery-service,media-service,social-service}/src/cors-origins.ts`.
- Full mobile page: [mobile](frontend/mobile.md); keyboard design: [keyboard-and-send-motion](frontend/keyboard-and-send-motion.md).

## Rules

### URLs, origins and cookies (a failure here looks like a success)

- **Never write a relative `/api/` path for mobile: wrap it (`apiAssetUrl()` for images and media), because a relative path returns 200 with an HTML body there.** Because the document origin is the shell's, so `/api/...` hits the app's own `index.html`: a `fetch` hands the caller a body to misread, and an `<img>` fails to decode, fires `onerror` and shows the placeholder with nothing thrown or logged. Enforced by: `apiUrl.absolute.test.ts` (scans `fetch(` and `src=`).
- **A path that arrives at runtime in a field is guarded by the field name, and is absolutized in the shared component, not at the call sites.** Because the backend stores `iconUrl`/`logoUrl` as `/api/media/public/<id>?v=...`, so `src={card.iconUrl}` has no literal `/api/` for a scan to find. Enforced by: the third check of `apiUrl.absolute.test.ts`.
- **A guard test must cover the whole shape of a defect, not the one spelling that bit last.** Because the first scanner matched `fetch(` only and the same mistake spelled `src=` walked past it three times. Ask which other syntax expresses the same class.
- **`fetch` is not `fetch` in the WebView: the routing rule names what the plugin can do, never the exceptions.** See [mobile](frontend/mobile.md#fetch-is-not-fetch-inside-the-webview).
- **A server's origin allowlist is a fact about its clients, and a Tauri client has one origin per platform:** `http://tauri.localhost` on Android and Windows, `tauri://localhost` on iOS, macOS and Linux. Name the list once per service in `cors-origins.ts`; it is exact (an origin is accepted because a list names it, never for its shape) and production's lists name no loopback origin. Because four NestJS bootstraps once spelt only the Android pair, so iOS login died in `POST /api/auth/oidc/callback` with the deep link and authorization code intact. Enforced by: `apps/chat-delivery-service/src/cors-origins.spec.ts`, `apps/social-service/src/cors-origins.spec.ts`. See [chat-gateway](services/chat-gateway.md).
- **A denied CORS preflight must log the origin it refused, once per distinct value.** Because a `cors.origin` callback answering `false` falls through to a router that returns 404 on a path that exists, the browser reports only a bare `TypeError: Load failed`, and the origin appears in no other log. The services log a `CORS DENIED origin "<origin>"` line (see `cors-origins.ts`).
- **Platform parity is not a property of the native project.** Because the iOS build had entitlements, App Group, NSE and keychain sharing beside every Android counterpart and still could not log in: the asymmetry sat in a server bootstrap. When auditing parity, sweep every place a platform is named, starting with the ones furthest from the platform.
- **A cookie the native shell depends on is third-party by construction.** Because the document origin is the shell's and the cookie's is the backend's. Android needs one explicit opt-in (`setAcceptThirdPartyCookies`, `MainActivity.kt`); WKWebView blocks them and has no equivalent API, so an iOS session surviving a restart cannot be inferred from Android's. See [sessions](sessions.md#third-party-cookies-and-the-shell-that-is-not-the-backend).

### Reading the platform

- **Never parse the platform out of the user agent: read the compile-time constant (`platform()` from `tauri-plugin-os`).** Because WKWebView's default content mode is desktop-class above 375 px, so on an iPad the user agent says `Macintosh; Intel Mac OS X`, `/iphone|ipad|ipod/` is false, and six iOS decisions (including the OIDC redirect URI, which an identity provider must refuse as `tauri://localhost/...`) took the web side. See [mobile](frontend/mobile.md#the-ipad-that-called-itself-a-macintosh-and-the-login-app-review-could-not-finish).
- **A no-op on one platform must say why.** Because "nothing to do" and "nobody has looked" are different, and only the first is evidence. See [mobile](frontend/mobile.md#android--ios-parity-and-where-it-is-actually-guaranteed).
- **Parity is maintained by construction: one shared file wherever the platforms can share one, a test reading both trees wherever they cannot.** Because every parity defect found has been in configuration, never in code. A path restriction written for iOS has no effect on Android, so the claim lists are generated from one source. Code and configuration are audited; do not re-audit them, see the table in the mobile page.
- **Only user-visible native strings stay French; everything read while debugging is English.**

### Keyboard, safe areas and layout

- **A keyboard is answered by moving the layout, never by adding a margin the shell does not know about.** Because a margin leaves the document taller than the shell, so the composer hides and an empty band appears on scroll; the layout must end where the keyboard begins. iOS shrinks the WKWebView's frame. On Android the WebView is never resized (a resized WebView shows its last frame cropped or stretched for several frames, which no ordering hides): the shell announces the keyboard and the page ends its layout above it, using `--keyboard-layout-inset-bottom` for the shell's own boxes and `--keyboard-occlusion-bottom` for `fixed` layers.
- **All keyboard variables are written by one module, `keyboardViewport.svelte.ts`; a screen never writes one of its own.** Because a second writer reintroduces the margin defect. It has two targets, computed once: `:root` (every screen reads it) and, for a ridden announcement, the riding pieces (`[data-keyboard-leaf]`) through non-inherited twins (`--keyboard-leaf-*`, `@property ... inherits: false`) that their rules read before the root variable. The announcement's task writes only the pieces; the root follows at the ride's first frame with the same values and the twins come off in that task. Because any custom property written on `:root` restyles the whole document (tens of ms on a mid-range phone, an unused property included), a non-inherited twin on one element is cheap, and an inherited one on a big scroller costs as much as the root. Enforced by: `keyboardViewport.*.test.ts`. See [keyboard-and-send-motion](frontend/keyboard-and-send-motion.md#6-android-since-2026-11-14---the-keyboard-covers-the-webview-and-the-page-rides-it).
- **On iOS the status bar is given to the page by one function, `CanariPublishSafeAreaInsets`.** Because it switches the scroll view to `.never` before measuring and reports only what UIKit has not already inset; a second publisher counts the bar twice (a white band). See [android-ios-parity](frontend/android-ios-parity.md).
- **Edge-to-edge is not guaranteed by `env(safe-area-inset-*)` alone: call `enableEdgeToEdge()` explicitly** (`MainActivity.kt`).
- **Read the bottom safe-area inset only through `--safe-area-inset-bottom`, decided once in `app.html` before first paint.** Because `env(safe-area-inset-bottom)` can be non-zero in a plain mobile browser tab, and only Tauri draws behind the gesture area, so the raw value opens a dead gap above the browser's navigation buttons. Consumers read `var(--safe-area-inset-bottom, 0px)`.
- **A floating element under a `will-change: transform` ancestor uses `position: sticky`, not `fixed`.** Because per spec such an ancestor becomes the containing block for `fixed` descendants, and on real mobile browsers the descendant can lose its compositing layer mid-scroll and vanish until the next reflow (`.page-scroll-wrap` carries `will-change: transform` for swipe navigation); `sticky` is not redirected and stays in flow, so nothing has to measure or reserve its height.
- **Never compare two values that name the same quantity computed two ways with an exact operator.** Because a CSS `calc()` reservation and a measured `clientHeight` differed by 0.05 px at the true maximum scroll, so an exact `<=` could never succeed. Allow a few pixels of tolerance, and when a geometry check "almost always" or "never" fires, measure the gap before guessing. The live-state recipe is in [mobile](frontend/mobile.md#reading-live-state-out-of-a-running-webview-over-adb).
- **A CSS custom property consumed at two nesting depths applies its correction twice; delete the second consumer.**
- **A gate inside a component's own `onclick` is dead code wherever something else already owns the event: gate the one function both paths call.**
- **An async `onMount` cannot return a teardown.** Because Svelte honours a returned cleanup only from a synchronous `onMount`; use `$effect` for anything that must be torn down.
- **A WebView has no download manager: `<a download>` is a silent no-op that still "succeeds".**
- **A plain system-browser launch is an orphaned activity on Android; a Custom Tab shares the app's task.**

### Android configuration and build

- **A policy file nothing references is not a policy.** Because `data_extraction_rules.xml` excluded everything for as long as it existed and was wired to nothing; a shrinker's reachability report is the cheapest list of what an app declares and never consults.
- **`allowBackup="false"` does not stop a device-to-device transfer on Android 12+, and an absent `<device-transfer>` section carries everything: set both attributes** (`allowBackup` and `dataExtractionRules`, both in `tools:replace`). Enforced by: `frontend/src/lib/mobile/androidPlayRecommendations.test.ts`.
- **A flag that tunes a mechanism is inert until the mechanism is on, and reads exactly like it being on.**
- **The app holds no audio output when it is not playing something.** Because a never-suspended `AudioContext` kept an Android stream started inside a frozen process, and a push thawing it replayed the buffer as noise. An output opens for a sound and is released on that sound's `ended` and on the app leaving the screen (`onAppScreenChange`, never `visibilitychange` alone, which Android never moves); a decode uses an `OfflineAudioContext`. See [sounds](frontend/sounds.md).

### Updates and versions

- **A Play-signed install and the GitHub-signed APK cannot update each other, so the update target is a runtime fact.** See [mobile](frontend/mobile.md#where-an-update-comes-from).
- **`minClientVersion` is the only thing that interrupts a user: raise it only after the store rollout has landed.** Because raising it earlier locks everyone out. See [legacy-compatibility](legacy-compatibility.md).

## See also

- [mobile](frontend/mobile.md), [android-ios-parity](frontend/android-ios-parity.md), [keyboard-and-send-motion](frontend/keyboard-and-send-motion.md)
- [sessions](sessions.md), [chat-gateway](services/chat-gateway.md), [sounds](frontend/sounds.md), [legacy-compatibility](legacy-compatibility.md)
