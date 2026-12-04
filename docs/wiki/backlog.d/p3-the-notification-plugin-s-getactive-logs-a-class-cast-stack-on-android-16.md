## P3 - the notification plugin's `getActive` logs a ClassCastException stack on Android 16, eight times in 90 s (2026-12-04)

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

The stock `tauri-plugin-notification` reads every extra of each active notification with `getString`; Android 16 adds the boolean extra `android.reduced.images` to posted notifications, so each call logs the stack. It is harmless to behaviour (the default `null` is returned) but it is a full stack, repeated per call and per notification, and the rule is that noise is never acceptable: a line its reader learns to skip hides the next defect. Not yet known: which Canari caller asks `getActive` this often (the count was eight in about 90 s), and whether the plugin version in `Cargo.lock` has a newer release that reads the extra as an object.

**Closes with:** a reading on the Mi 9T that finds no `Bundle: Key android.reduced.images` line over a few minutes of use with a notification posted, by a fix in the plugin call (a patched vendored copy, a newer plugin, or a different way to learn which notifications are active) that is named in the changelog.
