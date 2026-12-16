## P2 - Reading owed - the save picker survives a one-time grant, a save during a call goes to Downloads

target: 1.11.1
reading-bucket: D
reading-when: next-alpha
reading-fixtures: Mi 9T signed in on dev, a second dev account to call
reading-procedure: (a) with the microphone grant set to "only this time" beforehand and NO call running, save a photo from a chat and LEAVE THE PICKER OPEN PAST 90 s (Android kills the app): then press Save; the app restarts, the file is either complete or absent (never 0 bytes) and a toast says which; (b) start a call, then save a photo from the chat while it runs: no picker, a toast "Enregistré dans Téléchargements" with an Open button, the call is still running, the file is in Downloads, and Open shows it; PASS = both; `adb logcat` or the in-app log shows `[download] picker: ...` for (a) and `[download] Downloads, no picker: call phase incall ...` for (b)

Built in #4933 and hardened in the Android save follow-up (owner, 2026-12-16, [decision](../decisions/2026-12-16/every-download-asks-where-to-save.md)):
the save picker is used everywhere, except on Android while a call or a recording holds the microphone,
where the 2026-12-13 silent write to Downloads is kept and its notice carries an Open action (new native
command `open_download`, `GalleryPlugin.openDownload`, never compiled or run off the bench). A mail
PDF, image, video or audio attachment opens in the app's own viewers.

(a) with a quick save and (b) PASSED on 2026-12-16 on the Mi 9T; only (a) long remains. **(c), opening a received mail attachment in the viewer, was dropped from this reading (owner, 2026-12-16: "Publie, je testerai en prod", it needs his school mailbox; [decision](../decisions/2026-12-16/mail-composer-follow-up.md)).** The long picker is covered by `save_staged_document_as` and `SaveDocumentBridge` (parked save, recreated activity). Review round: saves are serial (queue, native busy refusal, per-save id), a document the member already had is never deleted, one notice per save (record always, claim by id), orphaned copies are swept, a cloned camera track holds the camera; the new Kotlin bridge compiles only in CI.
