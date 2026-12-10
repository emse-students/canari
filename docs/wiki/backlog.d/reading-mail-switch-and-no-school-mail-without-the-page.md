## Reading owed - the native mail watcher asks the mail switch before signing in, and an account with no school address sees no Mail tab (2026-12-05)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-05. The native Android run asks the estate's `/api/version` before EVERY sign-in to
Partage: `off` erases every sealed copy and ends the run with no sign-in, an unreachable estate is a
failure on the run's ladder, never a sign-in
([the kill switch](../mail-client-transport.md#d6---the-remembered-password-sealed-under-the-device-key)).
And a MiConnect sign-in granted `school_mail` that carries no address stores `none` on
`users."mailClass"`, answers `no_school_mail`, and the device hides the Mail tab on it
([eligibility](../mail-client-transport.md#eligibility)). JVM and unit tests hold both; neither runs a
phone or a real MiConnect.

**Closing reading 1 (Mi 9T, dev).** Mail on, "remember" ticked, the native watch running. Turn
`mail_mode` off on dev's platform page, reboot the Mi 9T and do NOT open Canari. `adb logcat -s
NativeMailWatcher MailWatchService`: `the estate's mail switch is off - every sealed copy is erased,
no sign-in`, then `native run N ended: mail_off`, and no `signing in from the sealed copy`. Turn the
mail back on, open Canari, sign in to the mailbox with "remember": the watch resumes.

**Closing reading 2 (dev, the web).** Sign in to dev through MiConnect with a test account the CAS did
not create: core-service logs `mail scope=granted class=none`, and the Mail tab is not drawn. A CAS
account on the same build still sees it.
