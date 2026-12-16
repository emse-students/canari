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
