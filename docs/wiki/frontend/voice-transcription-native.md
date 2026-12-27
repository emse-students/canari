# Voice-note transcription on Android and iOS: the design, and the plugin written from it (2026-12-21, compiled where it can be, never run on a phone)

Split from [voice-transcription](voice-transcription.md) (the web build, the measurements, the decision) to keep both pages short. The first version is the web one; the plugin below is the second.

Written from the platform documentation. **What was checked, 2026-12-21:** the Rust crate (`cargo test` and `clippy` on the host, `cargo check` for the Android target), the pure Kotlin rules (JVM suite `SpeechRulesTest`), and every web file. **What was not:** the Kotlin class and the Swift file are not compiled here (no Android SDK, no Xcode), and no phone was touched. **The contract is the same on both**: a plugin command
`transcribe({ path, language })` where `path` is a temporary file the web side wrote from the
decrypted note, answering `{ text }` or a typed refusal
`language-pack-missing | permission-denied | os-too-old | no-speech | failed`. The page deletes the
file after the answer; the web side shows `language-pack-missing` as an instruction, never a
silent fallback to the network recogniser.

**Android** (`minSdk` here is 28).
- The only engine that reads a FILE offline is the platform `SpeechRecognizer` fed through
  `RecognizerIntent.EXTRA_AUDIO_SOURCE` (a `ParcelFileDescriptor` of 16-bit PCM, with
  `EXTRA_AUDIO_SOURCE_SAMPLING_RATE` / `_CHANNEL_COUNT` / `_ENCODING`): **API 33 (Android 13)**.
  Below it the recogniser listens to the microphone, which would mean playing the note aloud and
  recording it back: refused, the action is absent on those phones (`os-too-old`).
- Offline only: `SpeechRecognizer.createOnDeviceSpeechRecognizer(context)` (API 31). It never uses the
  network recogniser, which is the point.
- Language pack: `checkRecognitionSupport(intent, executor, callback)` (API 33) returns
  `installedOnDeviceLanguages` and `supportedOnDeviceLanguages`. Installed: go. Supported but not
  installed: `triggerModelDownload(intent)` after the user's yes (the pack is the system's, its size
  is the system's to show), or the message "Ajoute la reconnaissance vocale hors connexion du
  francais dans les reglages du telephone". Neither: `language-pack-missing`. The error codes
  `ERROR_LANGUAGE_NOT_SUPPORTED` and `ERROR_LANGUAGE_UNAVAILABLE` map to the same refusal.
- The decrypted note (webm/opus, m4a) is decoded to PCM by the web side (the same `audioSamples.ts`),
  written as a 16 kHz mono WAV in the app's cache directory, and handed over as a descriptor. No
  permission beyond what the app holds: reading a file needs no `RECORD_AUDIO` for the recogniser's
  file source, but the platform checks the permission on some builds, so a reading decides.

**iOS** (the app's minimum is 16.0).
- `SFSpeechRecognizer(locale:)` with `SFSpeechURLRecognitionRequest(url:)` and
  `requiresOnDeviceRecognition = true`, and only after `supportsOnDeviceRecognition` is `true`
  (otherwise the request would go to Apple: refused as `language-pack-missing`, with the instruction
  to enable the language under Dictation in the settings).
- `NSSpeechRecognitionUsageDescription` in `Info.plist` and `SFSpeechRecognizer.requestAuthorization`
  before the first use: a new purpose string, so **App Review reads it** and the text must say the
  audio is recognised on the device.
- From iOS 26, `SpeechAnalyzer` and `SpeechTranscriber` read files directly and manage their language
  assets through `AssetInventory`: the better path where available, behind an availability check, with
  `SFSpeechRecognizer` for 16 to 25.
- The temp file is a 16 kHz mono WAV (or CAF) of the decoded note, deleted after the answer.

**Why not Whisper in the native shells too**: it would be one engine and one set of numbers, but a
266 MB model in a phone's web view, on a CPU with no threads, against a recogniser the phone already
has and keeps current. The owner chose the system recogniser (2026-12-16).

**What was built** (`frontend/src-tauri/plugins/tauri-plugin-speech`, plugin name `speech`):
- **Two commands.** `speech_availability` answers `{ available }` (Android 13+ with an on-device recogniser,
  iOS 16+): the action is absent where it is `false`, never offered and broken. `transcribe` takes the
  note as the RAW BODY of the call (a 16 kHz mono 16 bit WAV, `encodeWav16`; a base64 string would add a
  third to a file that can be tens of megabytes) and the language as a `language` header. Rust checks both
  (`check_wav`, `check_language`), writes the WAV under the app's cache directory, hands the path to the
  platform and DELETES the file when the call ends, whatever the answer (`TempAudio`'s `Drop`).
- **The answer is `{ text }` or `{ refusal }`**, never a rejection for a refusal (a refusal is an answer):
  `language-pack-missing | permission-denied | os-too-old | no-speech | failed`. The page turns each into
  a sentence; `no-speech` shares the "nothing recognised" sentence, `failed` the generic one.
- **Plaintext on disk, and for how long.** The note's decoded audio is a plaintext WAV in the app-private
  cache directory (`cache/speech/`, excluded from backup: `allowBackup=false` on Android, the caches
  directory on iOS), for the length of one call. It is deleted when the call ends, whatever the answer,
  and again at the plugin's next start (`purge`, run before any call can exist), so a process that died
  mid-transcription leaves it until the next launch and no longer.
- **Android**: `createOnDeviceSpeechRecognizer`, `checkRecognitionSupport` first, the file fed through a
  pipe so the 44 header bytes never reach the recogniser as sound. `RECORD_AUDIO` is NOT asked up front:
  only when the recogniser answers `ERROR_INSUFFICIENT_PERMISSIONS`, then the run is retried once. One
  transcription runs at a time (a second is refused), a recogniser that throws is `failed`, and one that
  never calls back is ended by the activity's destroy, not by a timer. iOS keeps one run per call. A pack that is supported but not installed is `language-pack-missing` for now: the
  `triggerModelDownload` offer is left for after the first reading, because the system's own download UI
  and size are the system's.
- **iOS**: `SFSpeechRecognizer` with `requiresOnDeviceRecognition = true`, only after
  `supportsOnDeviceRecognition`; `NSSpeechRecognitionUsageDescription` (fr, en and the base plist, naming
  that the sound stays on the device: **App Review reads it**). `SpeechAnalyzer` (iOS 26) is not used yet.
- **The web side** keeps one flow (`VoiceTranscription`) and swaps its deps: `nativeTranscriptionDeps`
  answers "no model to fetch, no consent, nothing to remove" (`managesModel: false`) and the block shows an
  indeterminate "Transcription..." since the platform reports no progress. A cancel stops WAITING; the
  platform call has no abort, so it finishes and its answer is dropped.
- **Same switch as the web build**: `VOICE_TRANSCRIPTION_COMPILED` gates the lazy chunk for both, so the
  action ships DARK on the phones too and is flipped once, after the readings.
- **Open questions only a phone answers**: does the recogniser read a LONG file to its end or stop at the
  first pause (then the note must be cut at silences, and that is a second slice); does a file source
  want the microphone permission on this build; what `isFinal` looks like on iOS for a note over a minute.

**Readings**: an Android phone on 13 or later AND one on 12 or earlier (where `os-too-old` is the
real answer, and the bench phones decide which is which), and the iPhone 12.

## Conditional future work (moved from the backlog, 2026-12-24)

Not backlog items, built only if a reading shows the need: the system language-pack download offer on Android (`triggerModelDownload`), cutting a long note at its silences if the recogniser stops at the first pause, and `SpeechAnalyzer` on iOS 26.
