## P1 - Reading owed: a remembered mailbox survives an update and a cold start (1.8.4)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

On 1.8.4-alpha.6 a Mi 9T updated in place lost the native watcher's sealed copy of the mail password and asked for it again: the mailbox resumed before the device key was unlocked, read `device_locked`, and the controller erased the copy ([mail-client-transport](../mail-client-transport.md#d6---the-remembered-password-sealed-under-the-device-key)). Fixed in 1.8.4-alpha.7, unit-tested only. Reading on the Mi 9T, with a mailbox signed in, "Se souvenir du mot de passe" ticked and "Notifications de nouveaux mails" on: (1) install the next build over it (`adb install -r`), (2) separately force-stop the app; after each, relaunch. The Mail tab must open the inbox WITHOUT asking for the password, and logcat must show NO `MailWatchVault: erase done` and NO `left the foreground: the sealed copy is forgotten`; with the app swiped away afterwards, `NativeMailWatcher: signing in from the sealed copy` must follow (the native watch still armed).

**2026-12-01 (`1.8.5-alpha.3`, Mi 9T, [sitting](../device-verification.md#the-phone-readings-of-2026-12-01-night-185-alpha3-the-content-free-wake-on-the-mi-9t-the-mail-cold-start-the-killed-app-rust-half)): item 2 PASSES, item 1 OWED the next `adb install -r` (the lead's).** `am force-stop`, then a launch from the launcher: the native watch's process started first and logged `NativeMailWatcher: signing in from the sealed copy` (the copy survived the stop), the page then sealed it again (`MailWatchVault: the mailbox password is sealed for the native watcher`), and the Mail tab opened the inbox with NO password field on screen (a uiautomator dump: no password input). The window carries NO `MailWatchVault: erase done`, NO `left the foreground: the sealed copy is forgotten` and no `device_locked`. A process crash (`am crash`) with the app away also restarted the watch from the sealed copy. Not read: the same after an in-place install (the lead's `adb install -r`) and the swipe-away from Recents (`am force-stop` and a crash stand for it; Android keeps the mail watch's foreground service alive on a swipe).
