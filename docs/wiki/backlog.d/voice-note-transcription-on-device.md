## A "Transcrire" action on voice notes, transcribed on the device only (owner, 2026-12-16)

target: 1.12.6

**Everything is built; only phone readings and one line remain** (2026-12-28). The transcription runs
ON THE DEVICE and nowhere else ([decision](../decisions/2026-12-16/video-encode-quality.md)), charter
principle 1 ([principes](../../principes.md)); the model (`whisper-small` q8, 266 MB the first time) was
chosen by the owner on 2026-12-19. What exists, and how to build it, is on
[voice-transcription](../frontend/voice-transcription.md) (web: consent, hash-checked kit hosted by the
image, worker, wrong-language redo) and [voice-transcription-native](../frontend/voice-transcription-native.md)
(`tauri-plugin-speech`: the system's offline recogniser on Android 13+ and iOS). The Rust crate is tested
and checked for the Android target, the Kotlin rules have a JVM suite, the web wiring is tested; the
Kotlin class and the Swift file are compiled only by CI's Android and iOS builds.

**The switch is ON from `1.12.5-alpha.3` (lead, 2026-12-30)**: `VOICE_TRANSCRIPTION_COMPILED = true`
(`frontend/src/lib/features.ts`) so the alpha carries the action and the readings are taken on it; if one fails the lead flips it back before the stable. Dev answers 200 for each of the 8
manifest files under `/transcription/v2/` (read 2026-12-23, HEAD).

**Readings owed (the lead takes them the day the alpha is installed)**

1. Web on a phone browser (Chrome Android, Safari iOS): the 266 MB download, a short and a long note,
   memory (does the tab survive), a spontaneous note's accuracy, cancel, offline after the download,
   removing the model, a note deleted for everyone loses its text; Safari: a webm note is refused as
   `decode`, an m4a is transcribed.
2. Mi 9T (Android 10, below 13): a voice note shows NO "Transcrire";
   `adb logcat -s SpeechPlugin` shows `availability: sdk=29 available=false`. (The Android 13 or later
   reading is DROPPED, 2026-12-24: the bench lacks the hardware, so the native action stays dark there.)
3. iPhone 12: the speech permission sheet shows the new purpose text once; a short and a long note
   transcribe in airplane mode; a language with no offline model refuses with the same sentence instead
   of working online. A recogniser that stops at the first pause is a slice, not a failure.

**Follow-up measured 2026-12-31 (target 1.12.6): swap the web model to Telegram's TinyASR `fr-de` pack**, Apache-2.0, 8.1 % WER against 12.2 %, a 36 MB kit against 266 MB ([measured](../frontend/voice-transcription-tinyasr.md), [decision](../decisions/2026-12-31/tinyasr-or-whisper.md)). The pull request changes the manifest, the asset builder, a worker engine and the consent text; then a native engine in `tauri-plugin-speech` (Android 10 included), whose pack-delivery question is in the decision. Needs no reading to start; its own readings follow.

**Then:** if the readings pass, delete this entry; if one fails, flip `VOICE_TRANSCRIPTION_COMPILED` back to `false` before the stable.
The `triggerModelDownload` offer for an uninstalled pack is a later slice, decided after reading 3.
