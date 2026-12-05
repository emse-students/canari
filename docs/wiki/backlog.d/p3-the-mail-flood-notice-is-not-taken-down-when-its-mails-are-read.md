## P3 - the Android mail flood notice is not taken down when its mails are read

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Beyond five new mails at once the native watch posts ONE notice, "N nouveaux mails" (`canari_mail_summary`), instead of one per mail. The shown list of 2026-12-01 ([a notice goes when its mail is read](../mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01)) follows the single notices only, so the flood notice stays until it is tapped or dismissed, even once every mail it stood for is read elsewhere.

**The shape to build**: the flood's ids kept on the list as one group (capped like the rest), the flood notice cancelled by the same recheck once none of its mails is still unread in the inbox, its delete and tap intents taking the group off the list; the flood notice's tap PendingIntent already uses request code 0, apart from the group summary's -1.

**What closes it**: built, JVM-tested in `MailShownTest`, and read on the Mi 9T (six mails at once, all read in the webmail, the flood notice gone at the next wake).
