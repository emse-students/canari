## A "Transcrire" action on voice notes, transcribed on the device only (owner, 2026-12-16)

target: 1.12.1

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

**What is left**

- **Flip the switch** (`features.ts`, one line) once an alpha is on dev, `/transcription/v1/` answers
  200 for each manifest file, and the reading below has passed.
- **Readings owed on a phone browser** (Chrome Android, Safari iOS): the 266 MB download, a short and
  a long note, memory, a spontaneous note's accuracy, cancel, offline after the download, removing the
  model, and a note deleted for everyone loses its text.
- **Android and iOS apps: the system's OFFLINE recogniser**, a Tauri plugin (Kotlin and Swift)
  designed on [the page](../frontend/voice-transcription.md#native-the-design-nothing-built-nothing-run)
  and not written, so the action is absent in the apps: Android 13+ for a file source, iOS
  `requiresOnDeviceRecognition`. A missing language pack is a refusal the user reads, never a
  fallback to a server. Its readings: an Android 13+ phone, one on 12 or earlier, the iPhone 12.
