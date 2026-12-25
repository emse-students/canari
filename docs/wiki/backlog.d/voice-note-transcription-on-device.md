## A "Transcrire" action on voice notes, transcribed on the device only (owner, 2026-12-16)

target: 1.12.5

**Decided by the owner on 2026-12-16:** a voice note, received or sent, gets a "Transcrire" action.
The transcription runs ON THE DEVICE and nowhere else
([decision](../decisions/2026-12-16/video-encode-quality.md)), charter principle 1, your messages are
yours ([principes](../../principes.md)): no server hears the audio, and the browser's Web Speech API
is refused because it sends the audio to Google. **2026-12-19: the accurate model** (`whisper-small`
q8, about 12 % of words wrong, 266 MB the first time) is the one that ships.

**Built, 2026-12-17 to 2026-12-19** ([voice-transcription](../frontend/voice-transcription.md)): the
web path (consent naming the bytes, hash-checked kit from our own origin, worker, local text that
dies with its message), and the kit hosted by the image (`build.yml` stages it, `Dockerfile.frontend`
serves `/transcription/` unlogged). The kit ships DARK (266 MB in the image, one layer digest per manifest, cached) behind `VOICE_TRANSCRIPTION_COMPILED = false`.

**Built 2026-12-25:** a "wrong language" redo under a finished transcript (the other of fr and en), so a note not in the interface language is not stuck with a wrong text.

**What is left**

- **Flip the switch** (`features.ts`, one line) once the reading below has passed. Dev (`1.12.3-alpha.2`) answers 200 for each of the 8 manifest files under `/transcription/v2/` (read 2026-12-23, HEAD), so that half of the condition holds.
- **Readings owed on a phone browser** (Chrome Android, Safari iOS): the 266 MB download, a short and
  a long note, memory, a spontaneous note's accuracy, cancel, offline after the download, removing the
  model, and a note deleted for everyone loses its text.
- **Android and iOS apps: the system's OFFLINE recogniser, written 2026-12-21** (`tauri-plugin-speech`,
  [the page](../frontend/voice-transcription-native.md)): the Rust crate is tested and checked for the
  Android target, the Kotlin rules have a JVM suite, the web wiring is tested; the Kotlin class and the
  Swift file are NOT compiled here (CI's Android and iOS builds compile them) and nothing ran on a phone.
  The action stays dark on the phones behind the same switch. Its readings (the ceiling of
  four readings is full, so they live here until one closes): The action ships DARK, so build the alpha with `VOICE_TRANSCRIPTION_COMPILED = true` for the reading only. (1) Mi 9T (Android 10, below 13): a voice note shows NO "Transcrire" (the availability answer is false); `adb logcat -s SpeechPlugin` shows `availability: sdk=29 available=false`. (2) DROPPED (2026-12-24, rule of 2026-12-07): the Android 13 or later reading with the French offline pack needs hardware the bench lacks (only the Mi 9T, Android 10, is a test phone), so the native action stays dark on Android 13 or later (its availability answer is false there). (3) iPhone 12: the speech permission sheet shows the new purpose text once, a short and a long note transcribe in airplane mode, and a language with no offline model refuses with the same sentence instead of working online. PASS on the two that remain deletes this entry and lets the switch flip; a recogniser that stops at the first pause is a slice, not a failure.
