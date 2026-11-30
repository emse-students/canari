## Reading owed - a new school mail pops up on the Mi 9T, the shade does not flicker, the watch notice is a title only (2026-11-30)

target: 1.8.4

**Built and JVM-tested, never seen on a device** ([the heads-up channel](../mail-client-transport.md#a-new-mail-pops-up-the-heads-up-channel-owner-2026-11-30)). The owner read on `1.8.4-alpha.7` that a new mail did not pop up (channel `canari_mail` at DEFAULT), that two mails 20 s apart flickered (the group summary re-posted at every mail), and that the "Réception des mails" notice carried an explanatory line.

**What to read, on the Mi 9T** (a build carrying this change, the mail switch on with "remember" ticked, the app in the background; only `dumpsys notification` for `fr.emse.canari` and the Canari pid's logcat - never a body or a subject):

1. **The move**: at the watch's start the logcat says `created channel canari_mail_v2 at importance 4 (superseded: canari_mail, ...)`, and `dumpsys notification` lists no `canari_mail` channel any more.
2. **It pops up**: send one mail to the account. A heads-up banner shows; the record says `channel=canari_mail_v2` and `importance=4`.
3. **No flicker**: send two mails about 20 s apart. Both alert once, the bundle forms once and does not re-sort, and the group summary (`tag=canari_mail_group`) keeps `when=0` across the two.
4. **The watch notice**: "Réception des mails" shows a title and no line under it.
5. **A lowered channel stays lowered** (REQUIRED): install a build WITHOUT this change, lower `canari_mail` by hand in Android's settings (to "silent" or no pop-up), then install the build carrying it over it. `canari_mail_v2` is created at that importance (the logcat line says `set by the reader: true`), and no banner shows for a new mail.

**What closes it**: items 1 to 5 pass on the Mi 9T. A failure names the item.
