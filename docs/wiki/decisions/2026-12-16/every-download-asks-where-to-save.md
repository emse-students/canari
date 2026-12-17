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
6. **Read on the Mi 9T**: both branches passed on 1.11.1-alpha.1; opening a received mail attachment in the viewer is the
   owner's, read in production after the release (owner, 2026-12-16: "Publie, je testerai en prod").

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
4. **Android 9 (no MediaStore Downloads) during a call, a recording or the camera**: the toast says the
   file is saved "as soon as the call, recording or camera in use ends" (it names no one holder: any of
   them can be the one still running) and the picker opens when the capture ends (event,
   `whenMediaCaptureIdle`). If several saves wait, each is offered in order, one after the other. A
   page that closes while a save waits logs it (`pagehide`): the bytes live only in that page.
5. **A camera-only capture counts** as capture in use (`holdCamera`): the camera hold never touches the
   iOS audio session category.
6. **`open_download` only opens a row this app put in MediaStore Downloads** (shape check in Rust and
   in Kotlin plus the owner package); anything else answers a typed `refused`.
7. **Read, PASSED** on the Mi 9T, 1.11.1-alpha.2, 2026-12-17: the picker held past Android's kill (the process ended by the
   one-time permission revocation), Save pressed two minutes later, the file complete (160352 bytes) and the notice "Fichier
   enregistre" shown after the restart.

### Review round: one save at a time, never damage a document, one notice

The picker's result carries a document and nothing else, so two saves in flight cannot be told apart
(the second would have been written with the first's bytes, or a result applied to the wrong parked
file). Charter principle 2.

- **Strictly one at a time.** JS: a queue (`enqueueAndroidSave`) starts the next save only when the
  previous one has ENDED, however many deferred saves one call end wakes in the same tick. Native: a
  second `begin` while a save is pending is a typed refusal (`busy`), never a silent replacement.
  Every save has its own id (the staging session): the parked bytes are `pending-<id>.bin`, the record
  and the outcome carry it, and a result is applied only to the save it names.
- **A document the member already had is never deleted or damaged.** The size is measured BEFORE the
  copy; only a document proven new and empty is removed after a failure. A pre-existing non-empty one is
  left alone and reported (`failed`); a copy that fails halfway into one has lost its old content, which
  is said in its own words (`overwrite_lost`, "the previous content is lost"). An unknown size is never
  a licence to delete.
- **One notice.** The activity ALWAYS records an outcome (a dead listener, "Don't keep activities" or a
  page reload cannot lose it); the live page, once answered, "claims" it with `takeSaveOutcome(id)`, and
  whoever takes it first says it. `takeOutcome` and `recordOutcome` are synchronized and written to a
  temp file then renamed: never shown twice, never read half-written. The slot is single: a second
  unreported outcome replaces the first, and says so in the log.
- **An orphaned copy is swept.** A process that died between receiving the result and the end of the
  copy leaves a `copying` record: on every start, a copy this process is not itself running is
  orphaned, its bytes are deleted, a document proven new is removed and the loss is recorded.
- **A dead pick never blocks the next save.** If the process dies after the picker called back and
  before the copy was recorded, or a restored activity gets no result, the record stays `picking` and
  every later save would answer `busy`. `SaveDocumentBridge.launch` therefore calls
  `PendingSave.recoverStale(liveId, answeringId)` first: a `picking` record that is neither the save a
  live page waits for nor the one the callback is answering is abandoned, its bytes are deleted and the
  ending is recorded. The proof is the lifecycle, not a clock: Android delivers a restored picker
  result before `onResume`, so once the current activity has resumed since `register` (`settled`) no
  answer can still be on its way; before that, `launch` answers `busy`. `answeringId` is set in the
  callback before `waiting` is cleared, and the check, `begin` and the `waiting` hand-over are one step
  under a lock, so a launch never abandons a save that is being answered or begun.
- **A document's size is trusted only when the provider agrees.** A cloud provider can report 0 through
  the file descriptor for a document it has not downloaded. A 0 counts as "new and empty" only when
  `OpenableColumns.SIZE` says 0 too (`DocumentSize.resolve`); a lone 0, or silence, is "unknown" and
  nothing is deleted.
- **A cloned camera track holds the camera too.** `MediaStreamTrack.prototype.clone` joins the clone to
  its original's hold, which ends only when the original and every clone has stopped.
- **Known limits.** When the size is unknown and the copy fails, the document may be left empty or
  partial and the notice only says the save failed (it cannot tell the member the file is incomplete
  without a new status; the pre-existing document is never deleted). A 0-byte document the picker created whose result died with the process cannot be
  identified, so it stays. The "Compile Android app" job is the only compile of the bridge Kotlin; the
  pure logic (`PendingSave`) is unit-tested on the JVM.
