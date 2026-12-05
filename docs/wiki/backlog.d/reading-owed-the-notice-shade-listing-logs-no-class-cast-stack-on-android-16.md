## Reading owed - the notice shade's listing logs no ClassCastException stack on Android 16 (2026-12-04)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

Seen in logcat on the Mi 9T (Android 16) with `1.8.7-alpha.1`, during ordinary use with two Canari notifications posted ([the sitting](../device-verification.md#the-mi-9t-readings-of-2026-12-04-187-alpha1-the-share-round-trip-the-back-link-the-notifications-filter-an-unnamed-group-and-a-call-answered-from-the-ring)):

```
W Bundle  : Key android.reduced.images expected String but value was a java.lang.Boolean.  The default value <null> was returned.
W Bundle  : Attempt to cast generated internal exception:
W Bundle  : java.lang.ClassCastException: java.lang.Boolean cannot be cast to java.lang.String
W Bundle  :   at android.os.BaseBundle.getString(BaseBundle.java:1463)
W Bundle  :   at app.tauri.notification.NotificationPlugin.getActive(Unknown Source:180)
```

**The cause.** `tauri-plugin-notification` 2.8.0's `getActive` copies EVERY extra of each active notification with `Bundle.getString(key)`; Android 16 adds the Boolean extra `android.reduced.images` to posted notifications, so each call logged a stack per notification. Upstream still reads it that way (the `v2` branch, checked 2026-12-05). The only caller was the notice shade (`noticeShade.ts`, `active()`), asked on every navigation once signed in (`postNotifStore.seeRoute`), which is the eight calls in 90 s.

**Built (2026-12-05).** The notice shade no longer calls the plugin: Android answers the same two commands iOS already did, `list_delivered_notices` / `remove_delivered_notices`, through `CanariFirebaseMessagingService.noticeBannerLinksFromWebView` / `removeNoticeBannersFromWebView`, which read each banner's TAG (`notice:<deepLink>`) and post time and nothing else; a banner posted after the listing is never taken down with the seen ones ([notice-seen](../notice-seen.md)). No vendored copy of the plugin. Proven by `NoticeBannerTagTest` (JVM), `noticeShade.test.ts` (the plugin's `active()` throws there) and the Rust wire tests in `commands/notifications.rs`.

**Closes with:** a reading on an Android 16 phone (the Mi 9T of the 2026-12-04 sitting is one) that finds no `Bundle: Key android.reduced.images` line over a few minutes of use with a notice banner posted, AND a notice banner still taken down when its page is opened (`[noticeShade] 1 notice banner(s) taken down`, the native `removeNoticeBannersFromWebView: 1 banner(s) cancelled`).
