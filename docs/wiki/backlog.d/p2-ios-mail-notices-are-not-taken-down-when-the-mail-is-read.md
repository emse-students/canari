## P2 - iOS school-mail notices are not taken down when the mail is read elsewhere

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The same defect the Android native watch had until 2026-12-01 ([a notice goes when its mail is read](../mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01)): on iOS the page's watcher posts a notice per new mail through the notification plugin (`stableNotifId('mail:' + id)`), in the foreground and in a `BGAppRefreshTask` run, and nothing removes it when the mail is read in the webmail, on another device or in Canari's web client. The delta looks only above the cursor, and the page keeps no list of what it posted.

**The shape to build**: the Android design, in the page's watcher (`mailWatcher.ts`) for iOS - a durable list of the ids posted beside the cursor (the native cursor file's directory, through a Rust command), the same one-request recheck (`inid:"2" item:{...}`) at each foreground wake-up and at each background refresh, `removeActive` with the listed ids for those read, deleted or moved (never an EMPTY list: the plugin reads it as "cancel everything", [notice-seen](../notice-seen.md)). A dismissal on iOS has no delete intent; whether `getDelivered` is synchronous enough to reconcile against is the question to settle first, under the same race the Android page refused.

**What closes it**: built, tested against `FakeZimbra`, and read on the bench iPhone (one mail, read in the webmail, its notice gone at the next refresh or foreground return).
