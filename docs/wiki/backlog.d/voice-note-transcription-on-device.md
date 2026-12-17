## A "Transcrire" action on voice notes, transcribed on the device only (owner, 2026-12-16)

target: 1.12.0

**Decided by the owner on 2026-12-16:** a voice note, received or sent, gets a "Transcrire" action.
The transcription runs ON THE DEVICE and nowhere else
([decision](../decisions/2026-12-16/video-encode-quality.md)), charter principle 1, your messages are
yours ([principes](../../principes.md)): no server hears the audio, and the browser's Web Speech API
is refused because it sends the audio to Google.

**Measured and built on 2026-12-17** ([voice-transcription](../frontend/voice-transcription.md)): the
web path is written, tested and verified in a production build under the production CSP, with
`whisper-base` quantised (77 MB, about 28 % of words wrong on read French, 10 s a note on a desktop
CPU). `tiny` is unusable (59 %). It is behind `VOICE_TRANSCRIPTION_COMPILED = false`.

**What is left**

- **The kit is not hosted** (the image build and the CI, the lead's or the owner's call): copy
  `bun tools/transcription-assets/build.mjs --out <dir>` into the nginx image at
  `/transcription/v1/`, outside `frontend/build`, then flip the switch. Nothing is installed on the host.
- **Owner's call, size against quality**: base (77 MB, about 30 % wrong, 10 s) or small (249 MB,
  about 12 % wrong, 35 s a note on one thread).
- **Android and iOS: the system's OFFLINE recogniser**, a Tauri plugin (Kotlin and Swift) designed on
  [the page](../frontend/voice-transcription.md#native-the-design-nothing-built-nothing-run) and not
  written: Android 13+ for a file source, iOS `requiresOnDeviceRecognition`. A missing language pack is
  a refusal the user reads, never a fallback to a server.
- **Readings owed on real hardware** (no phone was touched): a phone browser (download over mobile
  data, a short and a long note, memory), a spontaneous note's accuracy, offline after the download,
  and both native recognisers.
