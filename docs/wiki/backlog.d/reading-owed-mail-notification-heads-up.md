## Reading owed - a new school mail pops up on the Mi 9T, the shade does not flicker, the watch notice is a title only (2026-11-30)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Built and JVM-tested, never seen on a device** ([the heads-up channel](../mail-client-transport.md#a-new-mail-pops-up-the-heads-up-channel-owner-2026-11-30)). The owner read on `1.8.4-alpha.7` that a new mail did not pop up (channel `canari_mail` at DEFAULT), that two mails 20 s apart flickered (the group summary re-posted at every mail), and that the "Réception des mails" notice carried an explanatory line.

**What to read, on the Mi 9T** (a build carrying this change, the mail switch on with "remember" ticked, the app in the background; only `dumpsys notification` for `fr.emse.canari` and the Canari pid's logcat - never a body or a subject):

1. **The move**: at the watch's start the logcat says `created channel canari_mail_v3 at importance 4 (superseded: canari_mail, ...)`, and `dumpsys notification` lists no `canari_mail` channel any more.
2. **It pops up**: send one mail to the account. A heads-up banner shows; the record says `channel=canari_mail_v3` and `importance=4`.
3. **No flicker**: send two mails about 20 s apart. Both alert once, the bundle forms once and does not re-sort, and the group summary (`tag=canari_mail_group`) keeps `when=0` across the two.
4. **The watch notice**: "Réception des mails" shows a title and no line under it.
5. **A lowered channel stays lowered** (REQUIRED): install a build WITHOUT this change, lower `canari_mail` by hand in Android's settings (to "silent" or no pop-up), then install the build carrying it over it. `canari_mail_v3` is created at that importance (the logcat line says `set by the reader: true`), and no banner shows for a new mail.

**What closes it**: items 1 to 5 pass on the Mi 9T. A failure names the item.


**Prepared for the owner's Play video session (2026-11-30 night; none taken, they need a new school mail).** Build `1.8.4-alpha.8` is on the Mi 9T (`versionCode` 100800408), the mail switch is ON with "remember" ticked and the native watcher runs (`NativeMailWatcher: baseline taken`). Nothing to install first.

Before the first mail, in a terminal on the workstation (never print a subject or a body, keep the output outside the repository):
1. `adb -s <serial> logcat -c`, then `adb -s <serial> logcat | grep -E "canari_mail|NativeMailWatcher|MAIL-WATCH"` in a second window (the channel line and each alert are logged).
2. `adb -s <serial> shell dumpsys notification --noredact | grep -E "NotificationChannel|canari_mail"` for the package `fr.emse.canari` (look for the channel ids and their `mImportance`).
3. Put the app in the background with Home. Keep the screen on and unlocked so a heads-up banner can show.

What to do and read, in order:
- **Item 1, the move.** If the watch was started before this build, the logcat line `created channel canari_mail_v3 at importance 4 (superseded: canari_mail, ...)` came at its start; otherwise switch "Notifications de nouveaux mails" OFF then ON once (Settings > Notifications) and read it. `dumpsys` must list `canari_mail_v3` at importance 4 and NO `canari_mail`.
- **Item 2, it pops up.** The owner sends ONE mail to the account from anywhere. Read on the phone: a heads-up banner over the other app. Read in logcat: `channel=canari_mail_v3` and `importance=4` on the post record line (the one carrying `channel=` and `importance=`). Note whether the banner appears over the video the owner is recording (the heads-up over a full-screen app is the realistic case).
- **Item 3, no flicker.** Send two mails about 20 s apart. Read: both alert once, the bundle forms once and does not re-sort in the shade. `dumpsys notification` for the summary (`tag=canari_mail_group`) must show the same `when=0` before and after the second mail.
- **Item 4, the watch notice.** Pull the shade: "Reception des mails" shows a title and NO line under it.
- **Item 5, a lowered channel stays lowered (REQUIRED, needs a build that does NOT carry the change first).** Install `1.8.4-alpha.7` over the phone (`adb install -r -d` of the `alpha.7` release APK: the asset of the GitHub release `v1.8.4-alpha.7`, or the harness build directory), start the watch, lower `canari_mail` by hand in Android's app settings to "Silent" (or no pop-up), then install `alpha.8` over it. Read: the logcat line says `set by the reader: true` and `canari_mail_v3` takes THAT importance; a new mail then shows NO banner.
- **The title's long dash (the open question of the session).** In the heads-up and in the shade, read whether the notification TITLE shows a long dash drawn by the OS; the build puts only ` - ` (hyphen with spaces) in it, so a long dash would come from Android itself. Photograph the banner, Canari only.

Evidence to keep, outside the repository: the logcat file, one screenshot of the banner and one of the shade, and the `dumpsys` channel block. Verdict per item by number; a failure names the item.

**2026-12-01, `1.8.4-alpha.8` (Mi 9T), read by the coordinator: items 1, 2, 3, 4 and 7 PASS; item 5 BLOCKED ([sitting](../device-verification.md)).** Channel `canari_mail_v3` at importance 4 with `canari_mail` deleted, the pop-up pinned once per mail (no flicker over two mails 10 s apart, the summary and both records continuous across 75 samples), the watch notice a title only, no long dash drawn. **Item 5 stays owed:** `alpha.7` over `alpha.8` is refused as a downgrade (`INSTALL_FAILED_VERSION_DOWNGRADE`) and an uninstall would destroy the MLS state; read it on the next device that upgrades from `1.8.3` or older to `1.8.4+` with the mail watch on.

**2026-12-01, `1.8.5-alpha.3`, Mi 9T (phones lane, `dumpsys notification --noredact` only): items 1 and 4 PASS.** Item 1: `canari_mail_v3` exists at `mImportance=4` and the old `canari_mail` (importance 3) is `mDeleted=true` (the `created channel ... (superseded: ...)` line itself was not in the read window, the build having started the watch earlier). Item 4: the "Reception des mails" notice (`canari_mail_watch`, importance 2) carries `android.title` only (`android.text=null`, `android.subText=null`). **Still owed:** items 2 and 3 (they need new school mail) and the REQUIRED item 5 (an install of a build WITHOUT the change, then this one over it).

**2026-12-06, `1.9.0-alpha.6`, Mi 9T (the owner's mail session): items 1, 2 and 3 PASS.** Channel `canari_mail_v3` at importance 4; two mails 22 s apart each alerted once; one group summary whose `when` stayed fixed. Item 4 was not checked visually. **Still owed:** item 5 (a lowered channel stays lowered).

5. **The sound by name (2026-12-09)**: `adb shell dumpsys notification` shows `canari_messages_v3`, `canari_mentions_v3`, `canari_reactions_v3`, `canari_calls_v3` and `canari_mail_v3`, each with a sound URI `android.resource://fr.emse.canari/raw/<name>` (no number), no `_v2` left; logcat has no `[CHANNEL_SOUND]` warning; a message and a new mail play the trill.
