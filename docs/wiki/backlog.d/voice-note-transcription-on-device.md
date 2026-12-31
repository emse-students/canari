## A "Transcrire" action on voice notes, transcribed on the device only (owner, 2026-12-16)

target: 1.12.6

The transcription runs ON THE DEVICE and nowhere else ([decision](../decisions/2026-12-16/video-encode-quality.md)),
charter principle 1 ([principes](../../principes.md)). **The web engine is Telegram's TinyASR since
`1.12.6`** (owner, 2026-12-31, an exception to the freeze: 8.1 % WER against 12.2 %, kit `v3`, about 36 MB per language
against 266 MB, Apache-2.0; [what shipped](../frontend/voice-transcription-tinyasr.md#what-shipped-in-1126),
[decision](../decisions/2026-12-31/tinyasr-or-whisper.md)). whisper-small is the manifest rollback only
(`tools/transcription-assets/rollback/`), not offered to users. The phones use the system recogniser where
the platform has one (Android 13+, iOS) and **TinyASR where it has none** (Android 12 and earlier; built, its reading is owed on the Mi 9T:
[native](../frontend/voice-transcription-native.md#tinyasr-as-the-phone-engine-where-the-system-has-none-since-1126)). The switch
`VOICE_TRANSCRIPTION_COMPILED` is ON since `1.12.5-alpha.3`; if a reading fails the lead flips it back
before the stable.

**Readings owed (the lead takes them the day the alpha is installed)**

a. **Web on a phone browser with TinyASR** (Chrome Android, Safari iOS): the 36 MB download (French pack; the English pack is fetched on its own after a fresh consent), a short and a
   long note in French and an English one (the other pack), memory (does the tab survive), a spontaneous
   note's accuracy (the bench was read speech), cancel, offline after the download, removing the model, a
   note deleted for everyone loses its text; Safari: a webm note is refused as `decode`, an m4a is
   transcribed. Dev answers 200 for each of the 6 files under `/transcription/v3/` (HEAD, after the alpha).
b. **Mi 9T (Android 10)**: its own entry, [reading-owed-android-native-tinyasr-transcription](reading-owed-android-native-tinyasr-transcription.md) (the native TinyASR engine is built).
c. **iPhone 12 (deferred, hardware absent from the bench)**: the speech permission sheet shows the purpose
   text once; a short and a long note transcribe in airplane mode.

**Then:** when readings a to c pass, delete the whisper engine and the rollback manifest, and delete this
entry; if (a) fails, roll back by the manifest swap and flip `VOICE_TRANSCRIPTION_COMPILED` back to `false`
before the stable. The `triggerModelDownload` offer for an uninstalled system pack is a later slice,
decided after reading (c).
