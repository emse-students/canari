# Every download asks where to save, wherever the system has a picker

Owner, 2026-12-16 (confirmed via the coordinator; first asked in French as *"quand c'est possible, on
demande le chemin de telechargement au lieu d'utiliser telechargements"*, and *"on devrait pouvoir
ouvrir sans telecharger"*). Charter principle 1 (your messages are yours: the member decides where a
file lands) and 7 (simplicity: one helper, one rule).

1. **The save-location picker applies to EVERY download in the app** - photos, chat files, PDFs, mail
   attachments, exports - not only mail. The one implementation is `writeThroughSaveDialog` in
   `frontend/src/lib/utils/fileDownload.ts`, which every UI download goes through.
2. **Where the system offers a picker** (Android SAF `ACTION_CREATE_DOCUMENT`, iOS document picker,
   desktop save panel): ask for the location. Android no longer writes to Downloads silently.
3. **Where it does not** (the picker cannot open): save to Downloads and report it with a toast
   (`downloadDecryptedFile`, logged at error level as a signal).
4. **This supersedes the 2026-12-13 Android decision** (silent MediaStore.Downloads) and accepts its
   known cost: a one-time microphone or camera grant can end the process while the picker is open
   ([mobile](../../frontend/mobile.md#android-specifics)).
5. **A mail attachment opens in the app's own viewer without saving** when it is a PDF, image, video or
   audio file; other types keep only Save ([mail-client-transport](../../mail-client-transport.md)).
