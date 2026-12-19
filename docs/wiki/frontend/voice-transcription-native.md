# Voice-note transcription on Android and iOS: the design (nothing built, nothing run)

Split from [voice-transcription](voice-transcription.md) (the web build, the measurements, the decision) to keep both pages short. The first version is the web one; this is the next pull request.

Written from the platform documentation and checked against nothing: no phone was touched and the
Kotlin and Swift are not compiled here. **The contract is the same on both**: a plugin command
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

**To build it**: a Tauri plugin next to `tauri-plugin-gallery`, the two native files above, the
command contract above, and a `voiceTranscriptionAvailable` branch for `isTauriRuntime()` that asks the
plugin. Readings: an Android phone on 13 or later AND one on 12 or earlier (where `os-too-old` is the
real answer, and the bench phones decide which is which), and the iPhone 12.
