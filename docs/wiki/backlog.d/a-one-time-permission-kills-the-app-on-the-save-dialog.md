## P3 - On Android a mic or camera permission granted "only this time" kills the app when the save dialog opens

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**What was seen.** On the bench Android phone, `1.8.4-alpha.6` (2026-11-30): the grid viewer's Download
opened the system save dialog (`PickActivity`), the app stayed behind it for about a minute, then the
system killed the process (`am_kill ... one-time permission revoked`). A microphone or camera permission
granted "only this time" is revoked when the app leaves the foreground, and Android ends the process with
it; opening a system dialog counts as leaving ([sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)).
So the save dies mid-way for anyone who chose "only this time" earlier. Not a regression of a build; the
grant is the user's, the process kill is the OS's.

_2026-12-13 (owner): DECIDED - option 1 (request the permission persistently, keep the save dialog), over the recommended option 2 (MediaStore). Another agent builds it; the "Recommended" line below is superseded._

**Two ways out; one is to be chosen.**

1. **Request the permission persistently.** Ask again, with the rationale, when the grant is "only this
   time", and steer the user to the system settings for "Allow only while using the app" at least. Cost:
   a prompt flow and a settings deep link to build and read on a phone; it does not stop a user who
   refuses or insists on "only this time", and it widens what the app holds at rest, against the charter's
   simplicity (principle 7) for a problem the save path causes.
2. **Save through MediaStore, with no picker.** Write the file into the shared Downloads collection
   (`MediaStore.Downloads`, no dialog, no permission on Android 10 and later), so the app never leaves the
   foreground to save. Cost: the user no longer chooses the folder or the name; a native Kotlin bridge
   (the save path now goes through the Tauri dialog plugin) with its own error branches, logged; and a
   different path below Android 10, if the app still supports it. It removes the cause rather than
   asking the user to avoid it, which fits the standing rule that the fix belongs on the primary path.

Recommended: option 2, because it removes the dialog that triggers the kill for every other save too
(any trip to a system dialog is a kill under a one-time grant).

**Closing test.** On the bench Android phone, grant the microphone (or camera) "only this time" in a
fresh run, open a post of four or more pictures, open the viewer and tap Download: the file lands in
Downloads under the media's own name, the app is still alive afterwards (no `am_kill ... one-time
permission revoked` in the system log) and the same save repeated after a swipe to the next media saves
that media. A Kotlin unit test of the MediaStore writer (name, MIME type, collision suffix) rides with it.
