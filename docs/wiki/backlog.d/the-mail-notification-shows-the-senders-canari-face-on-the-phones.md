## P3 - the new-mail notification shows the sender's Canari face on the phones and the desktop

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05): every P3 of 1.9.0 goes to 1.10.0._

D13 ([mail-client](../mail-client.md#d13---a-senders-canari-face-lead-2026-11-30)) shows a member
sender's face in the Mail tab and on the WEB banner only. The rest is native:

- **Android** posts every mail notice natively (`MailWatchBridge.kt`), from the page and from the
  page-less `NativeMailWatcher`. The chat notifications already draw a face from the mirrored
  `files/avatar_<id>.jpg` (`avatarMirror.ts`, `write_avatar_mirror`). The page can hand the bridge
  the sender's member id with each `notify` op, and the native watcher could read an address -> member
  map the page writes beside its cursor - **no network call from the native watcher** (a face is not
  worth a request with no page alive). Its large icon falls back to none when the file is missing.
- **iOS and the desktop** post through the notification plugin, whose `icon` is a bundled resource
  name, not a URL: a face there needs the plugin's `attachments` (a local file), i.e. the mirror on
  those platforms too.

Held back from D13's pull request on purpose: `MailWatchBridge.kt` and its tests were being changed by
another pull request that day.
