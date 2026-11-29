## P2 - The native mail watcher reads `mail_mode` before it signs in (re-review of #4213, lead, 2026-11-29)

target: 1.10.0

**What is wrong.** The `mail_mode` kill switch reaches Android's native watcher through the PAGE:
the controller forgets every sealed copy the first time it reads the mail off
([the native watcher](../mail-client-transport.md#as-built---lot-4b-the-native-android-watcher)). A phone that REBOOTS after the
server turned the mail off, and whose user never opens Canari, never runs the page: `CanariBootReceiver`
resumes the native watch from the sealed copy, and the watcher signs in to Partage although the
estate's switch says no. It stops the first time the app is opened. Acceptable while `mail_mode` is
on for dev only; it ships with the general rollout of the [mail client](the-mail-client-for-the-school-mailbox.md).

**The fix.** Before its FIRST sign-in, a native run reads `GET /api/version` (no session needed) and
its `mail.mode`: `off` erases every copy through the same forget op (`NativeMailWatcher.forget(null)`)
and ends the run; `on` signs in. An unreachable server is a transport failure on the run's existing
ladder, never a reason to sign in without the answer.

**The gate that lifts it.** A JVM test of the run's ports: a `mail.mode` of `off` makes no sign-in and
erases the copy; an unreachable `/api/version` makes no sign-in. Then MAIL-N: mail off on dev, reboot
the Mi 9T without opening Canari, logcat shows no `AuthRequest`.
