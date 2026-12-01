## P1 - Reading owed: a remembered mailbox survives an update and a cold start (1.8.4)

target: 1.8.5

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

On 1.8.4-alpha.6 a Mi 9T updated in place lost the native watcher's sealed copy of the mail password and asked for it again: the mailbox resumed before the device key was unlocked, read `device_locked`, and the controller erased the copy ([mail-client-transport](../mail-client-transport.md#d6---the-remembered-password-sealed-under-the-device-key)). Fixed in 1.8.4-alpha.7, unit-tested only. Reading on the Mi 9T, with a mailbox signed in, "Se souvenir du mot de passe" ticked and "Notifications de nouveaux mails" on: (1) install the next build over it (`adb install -r`), (2) separately force-stop the app; after each, relaunch. The Mail tab must open the inbox WITHOUT asking for the password, and logcat must show NO `MailWatchVault: erase done` and NO `left the foreground: the sealed copy is forgotten`; with the app swiped away afterwards, `NativeMailWatcher: signing in from the sealed copy` must follow (the native watch still armed).
