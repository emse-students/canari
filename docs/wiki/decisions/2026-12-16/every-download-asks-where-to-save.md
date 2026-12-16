# Every download asks where to save, except while the microphone is in use

Owner, 2026-12-16 (confirmed via the coordinator; first asked in French as *"quand c'est possible, on
demande le chemin de telechargement au lieu d'utiliser telechargements"*, and *"on devrait pouvoir
ouvrir sans telecharger"*; then given the one-time-permission kill risk of 2026-12-13 and answered:
picker, except when that risk applies). Charter principle 1 (your messages are yours: the member
decides where a file lands) and 7 (simplicity: one helper, one rule).

1. **The save-location picker applies to EVERY download in the app** - photos, chat files, PDFs, mail
   attachments, exports - not only mail. The one implementation is `writeThroughSaveDialog` in
   `frontend/src/lib/utils/fileDownload.ts`, which every UI download goes through. Desktop and iOS
   always use the picker.
2. **Android uses the picker too, EXCEPT when the risk applies**: the microphone or camera is in use
   right now (an active call, or an active recording or capture). The picker is another activity, and
   Android ends the process of an app holding a one-time grant when it leaves the foreground (Mi 9T,
   2026-12-13). In that case the file is saved silently into `MediaStore.Downloads`, and the notice
   "Enregistré dans Téléchargements" carries an **Open** action.
3. **"In use" is read from the app's own durable state at the decision point, never from a timer and
   never from a failure**: `mediaCaptureInUse()` in `utils/audioSession.ts` (a call phase of calling or
   incall, or a held microphone: every voice note, reel recording, live and call goes through
   `holdMicrophone`). The branch taken and its reason are logged at info level. A picker that fails to
   open is an error, never a reason to switch to Downloads. Known limit: a video-only camera stream
   holds no microphone and is not seen.
4. **This NARROWS the 2026-12-13 Android decision, it does not supersede it**: that rule (silent
   MediaStore.Downloads, no dialog) now applies only while the microphone is in use
   ([mobile](../../frontend/mobile.md#android-specifics)). Where Downloads does not exist (Android 9)
   the picker is used even then.
5. **A mail attachment opens in the app's own viewer without saving** when it is a PDF, image, video or
   audio file; other types keep only Save ([mail-client-transport](../../mail-client-transport.md)).
6. **Owed**: the Mi 9T reading of both branches and of Open
   ([backlog](../../backlog.d/reading-owed-download-picker-and-mail-attachment-open.md)).

## Follow-up, same day: a save whose picker outlives the process still completes (Mi 9T reading)

Read on 1.11.1-alpha.1 (Mi 9T): the microphone granted "only this time", no call running. A quick save
through the picker works; the picker left open about 65 s gets the app KILLED by Android ("one-time
permission revoked"), and pressing Save then created a 0-byte file, restarted the app on the feed and
said nothing. `mediaCaptureInUse()` cannot see a one-time grant (no public API asks), and the process
can die behind the picker for other reasons, so the SAVE must survive its own process. Charter
principle 2 (the essential is never lost): never a silent empty file.

1. **Android no longer uses `plugin-dialog` `save`** (its result callback lives only in memory,
   `WryActivity.kt` listener, lost with the process). The picker is launched by the gallery plugin
   through a FIXED-KEY `ActivityResultRegistry` launcher registered in every `MainActivity.onCreate`
   (`SaveDocumentBridge`); the registry saves its keys in the saved instance state, so a recreated
   activity receives the result.
2. **The pending save is on disk before the picker opens**: the bytes are moved into
   `cache/pending_save/` (app-private, outside the `gallery-` sweep) with `pending.txt` (name, mime).
   Every ending removes them: saved, cancelled, failed or abandoned. A failed or short copy DELETES
   the half-made document. A leftover found on a fresh start (no saved state, so no result can ever
   come) is "abandoned" deterministically, with no clock; its empty document is removed too.
3. **The outcome is told, never silent**: native records `outcome.txt`; the page reads it once at
   startup (`takeSaveOutcome`) and on the `canari-save-outcome` event, then toasts
   "saved after restart" or "interrupted, nothing was saved" (Paraglide fr and en).
4. **Android 9 (no MediaStore Downloads) during a call**: the toast "Le fichier sera enregistre a la
   fin de l'appel" and the picker opens when the capture ends (event, `whenMediaCaptureIdle`).
5. **A camera-only capture counts** as capture in use (`holdCamera`): the camera hold never touches the
   iOS audio session category.
6. **`open_download` only opens a row this app put in MediaStore Downloads** (shape check in Rust and
   in Kotlin plus the owner package); anything else answers a typed `refused`.
7. **Owed**: the picker left open past 90 s with a one-time grant
   ([backlog](../../backlog.d/reading-owed-download-picker-and-mail-attachment-open.md)).
