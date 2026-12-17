# Voice-note transcription, on the device only (decided 2026-12-16, measured and built 2026-12-17)

A "Transcrire" action on a voice note, received or sent. **The audio never leaves the device and
neither does the text** - charter principle 1, your messages are yours ([principes](../../principes.md)):
no server transcribes, and the browser's Web Speech API is refused because it sends the audio to
Google. The owner's decision, and the split by platform:
[decision](../decisions/2026-12-16/video-encode-quality.md#voice-note-transcription-on-the-device-only-owner-2026-12-16).

| Platform | Engine | State |
| --- | --- | --- |
| Web (browser, PWA) | a small Whisper model, downloaded once after the user's consent, run in a worker | **built, behind `VOICE_TRANSCRIPTION_COMPILED = false`**; what is left is in [what is left](#what-is-left) |
| Android | the system's offline recogniser, fed the note as a file | [designed](#native-the-design-nothing-built-nothing-run) |
| iOS | `SFSpeechRecognizer` with `requiresOnDeviceRecognition`, fed the note as a file | [designed](#native-the-design-nothing-built-nothing-run) |

## Measured (2026-12-17)

**Method** (the same measure-then-decide as [video-preparation](video-preparation.md)): the candidate
models, in the runtime the app would ship, over FREELY LICENSED French speech only, in a real Chrome.
The rig is `tools/transcription-bench` (`prepare.mjs` builds the inputs, `wer.mjs` prints the table).

**The clips** - 48, 645 s in all, 6 to 23 s each:

- 24 from **Multilingual LibriSpeech** (`facebook/multilingual_librispeech`, french, test),
  audiobooks, licence **CC BY 4.0** (dataset card); every 97th row from the 41st.
- 24 from **FLEURS** (`google/fleurs`, `fr_fr`, test), read sentences from Wikipedia by many
  speakers on varied microphones, licence **CC BY 4.0** (dataset card); every 27th line from the 4th.
- Both sets also run through **Opus 24 kb/s voip and back** (what a recorded note has been through).
- No voice note of any user, nobody recorded. The clips and models lived in a scratch folder removed
  at the end; none is committed.

**The models**: `onnx-community/whisper-{tiny,base,small}` at the commits pinned in
`frontend/src/lib/transcription/assets.manifest.json` and in `prepare.mjs`. Whisper is OpenAI's, **MIT**
code and weights (the Hugging Face cards of the ONNX conversions say Apache-2.0 or leave it
unstated; both permit this use). Runtime: `@huggingface/transformers` 4.3.2 with `onnxruntime-web`
1.31.0-dev.20260914, Chrome 158 on a Ryzen 7 7800X3D (a desktop CPU: **a phone is slower, owed**).

**Word error rate** (lower is better; words compared without case, accents or punctuation, digits
spelled out; the loop remover [below](#the-model-loops-and-the-app-removes-the-loop) applied):

| Model, precision | Size (model files) | Runtime | WER all 48 | MLS | FLEURS | Time per clip |
| --- | --- | --- | --- | --- | --- | --- |
| tiny q8 | 41 MB | WASM, 1 thread | **59 %** | 53 % | 68 % | 4.8 s |
| tiny fp16 | 76 MB | WebGPU | 40 % | 39 % | 41 % | 1.2 s |
| **base q8** | **77 MB** | **WASM, 1 thread** | **28 %** | 26 % | 31 % | **10.5 s** |
| base q8, Opus 24 kb/s | 77 MB | WASM, 1 thread | 32 % | 28 % | 37 % | 11.0 s |
| base fp16 | 146 MB | WebGPU | 27 % | 25 % | 29 % | 1.4 s |
| small q8 (16 of the 48 clips) | 249 MB | WASM, 1 thread | **12 %** | 14 % | 11 % | 34 s |

On the same 16 clips: tiny q8 58.8 %, base q8 30.9 % (36.1 % through Opus), small q8 12.2 %.

**What the numbers say.**

1. **tiny is unusable** (about six words in ten wrong, and it invents text). The first idea of
   "about 40 MB" is refused by its own measurement.
2. **base q8 reads as a gist, not as a quote**: roughly one word in three or four is wrong, names and
   rare words worst, the sentence structure mostly right. That is on READ speech; a spontaneous voice
   note (hesitations, overlap, a street) will be worse, and is the reading owed on a phone.
   Quantising costs about 1.7 points here (28.4 against 26.7 for fp16): the model's size is the limit,
   not its precision.
3. **small q8 is what "usable" looks like** (12 %), at 249 MB and 2.5 times the audio's length on one
   thread. That is outside the owner's 40 to 75 MB band, so it is an owner decision, not a worker's.
4. **WebGPU is a 7x speed-up for a half-precision model and none for a quantised one** (a q8 model
   falls back to the CPU on the GPU runtime: 9 to 16 s a clip, no faster than WASM). The shipped
   model is q8 for its size, so the shipped runtime is the CPU one.
5. **A threaded runtime is unavailable**: it needs `SharedArrayBuffer`, which needs the cross-origin
   isolation headers, and this app serves neither (and serving them would break every third-party image
   that does not opt in). So the headline numbers are one thread, which is what a user gets.
6. **A short note costs the same as a long one**: the encoder always reads a 30 s window, so a 6 s note
   took 9 to 10 s on this desktop and a 20 s note 11 to 13 s. Expect two to four times that on a phone.

### The model loops, and the app removes the loop

On a noisy or silent stretch Whisper can repeat a phrase until its token budget ends
(`tu te remetras, tu te remetras, ...` for a hundred words). Raw, the 4-thread tiny run scored
**144 %** WER because of it, and base through Opus scored 40.8 %. `collapseRepetitions` keeps one
occurrence of a phrase said four or more times in a row (three are kept: "tres tres tres bien"), which
brought those to 58 % and 31.6 %, and changes nothing on a clean run. A repetition penalty (1.2)
was tried instead and made base WORSE (33.7 %); an n-gram ban gave the same 28.4 % as nothing. The
engine also bounds each chunk's tokens by its length (`maxNewTokensFor`), a bound derived from
arithmetic and not from a timer.

## Decision

**Ship the web version with `whisper-base`, quantised (q8), on one WebAssembly thread**, labelled in the
UI as an automatic transcription that may contain mistakes. Reasons: it is the largest model inside
the owner's size band, it is the first that is readable, and a quality tier above it is a manifest
swap (below), not a rewrite. **`small` is the owner's call**: 249 MB and 35 s a note against a
12 % error rate - recorded as the question in [what is left](#what-is-left), not decided here.
Language: the model is told the interface language (`fr` or `en`), the language the measurements used;
a note in another language is wrong in that language's sound, and a picker is a later question.

## The web build

```
VoiceTranscript.svelte (under the note)        lib/transcription/
  VoiceTranscription (state machine) ---------> voiceTranscription.svelte.ts   idle > asking > downloading > loading > transcribing > done | failed
    consent (names the exact bytes) ----------> stores/confirm
    kit: check, download, verify, cache ------> assetStore.ts                   Cache Storage, SHA-256 per file
    note bytes -> 16 kHz mono ----------------> audioSamples.ts                 OfflineAudioContext, no output device
    run, cancel ------------------------------> transcriber.ts + voiceTranscribe.worker.ts   one worker per run, cancel = terminate()
      chunks of <= 28 s cut at a quiet frame -> chunking.ts
      the model ------------------------------> whisperEngine.ts + @huggingface/transformers
    text kept on the device ------------------> transcriptCache.ts              sealed local copy slot, 200 notes, gone with the account
```

- **Where the files come from: this origin, never a third party** (principle 1: a host that learns
  who transcribes learns who sends voice notes). The kit is `assets.manifest.json`: 7 model files and
  the runtime's WebAssembly, **93.9 MB** in all (77.4 MB of it the model), each pinned by size and
  SHA-256, served at `/transcription/<version>/`. The page's CSP (`connect-src 'self'`) enforces it.
  The consent names the bytes still to fetch, computed from the manifest. nginx compresses the
  WebAssembly, so the wire is smaller than the figure named: the figure is an upper bound.
- **Integrity**: a file is stored in Cache Storage ONLY after its size and SHA-256 match the manifest
  (`downloadKit`); presence in the cache is therefore the proof, and a drop mid-way keeps the verified
  files. A wrong byte is `integrity`, never stored, never retried from another host.
- **The runtime is not in the bundle**: the library is a lazy chunk of the worker (527 kB); its
  WebAssembly is a kit file handed over as bytes. `vite.config.js` points `onnxruntime-web/webgpu` at
  `onnxruntime-web/wasm` in its external-wasm form, otherwise Vite emits a 27 MB `.wasm` into every
  build, native apps included. A full `vite build` was run: no `ort` wasm in `build/`.
- **Under the production CSP** (`script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self' blob:`,
  `worker-src 'self' blob:`): a production build of the worker and the store, served with that CSP,
  downloaded the kit, verified it, stored it and transcribed a clip with **no request to any host
  but its own and no CSP violation**; the text equalled the bench's. During the transcription only the
  worker's own scripts were requested - the model and the WebAssembly came from the cache.
- **Cancel** is `worker.terminate()` (instant, frees the model's memory with the worker) and an
  aborted signal for the download; both end in `idle`, never `failed`. A block leaving the screen cancels.
- **Errors the user can act on**, each a TYPE decided where it happened (never read from a message):
  `unreachable` (check the connection), `not-found` (the server does not serve the model yet),
  `integrity` (refused, try later), `storage` (names the size to free), `unsupported`, `decode`
  (this device cannot read the note: Safari cannot decode opus in webm), `runtime` (memory), `empty`,
  `kit-missing` (cleared since: Retry downloads again).
- **The text** is shown under the note with a disclaimer, hideable, and kept on this device in one
  sealed slot of the local copies (`copy:voice-transcripts`, newest 200) - the lifetime of the other
  local copies: a sign-out or a change of account empties it. A "remove the model" action frees the 94 MB.
- **Not offered** on the native shells (the system recogniser is their path) and where there is no
  worker, WebAssembly or Cache Storage (`voiceTranscriptionAvailable`).

## What is left

1. **Host the kit (the owner's / the lead's call: it touches the image build and the CI).**
   `bun tools/transcription-assets/build.mjs --out <dir>` writes `<dir>/v1/` from the manifest (model
   files fetched from Hugging Face at the pinned commit by the CI runner, the WebAssembly copied from
   `frontend/node_modules`; every file checked against the manifest before it is written). It then has
   to be copied into the nginx image at `/usr/share/nginx/html/transcription/v1/` by a step next to
   `COPY frontend/build/client` in `infrastructure/local/Dockerfile.frontend`, **and kept out of the
   native bundles** (it must not be under `frontend/build`, which the Tauri apps package). Nothing
   is installed on the host: it is files in the image. Until then the switch stays off.
2. **Flip `VOICE_TRANSCRIPTION_COMPILED`** once the deployed origin answers 200 for each manifest file
   and a reading on the web build (below) has passed.
3. **Owner's call: base (77 MB, about 30 % wrong, 10 s) or small (249 MB, about 12 % wrong, 35 s).**
   Swapping is: change the repository and revision in `assets.manifest.json`, rebuild the hashes,
   bump `version` (a new directory, the old cache entries are simply never asked for again).
4. **Native**: [below](#native-the-design-nothing-built-nothing-run).
5. **Readings owed** (none taken: nothing was run on a phone):
   - web on a PHONE browser (Chrome Android, Safari iOS): download over mobile data, time of a short
     and a long note, memory, a spontaneous note's accuracy;
   - cancel during the download and during the run; offline after the download;
   - Safari: a webm voice note is refused as `decode`, an m4a is transcribed.

## Native: the design (nothing built, nothing run)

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
94 MB model in a phone's web view, on a CPU with no threads, against a recogniser the phone already
has and keeps current. The owner chose the system recogniser (2026-12-16).

**To build it**: a Tauri plugin next to `tauri-plugin-gallery`, the two native files above, the
command contract above, and a `voiceTranscriptionAvailable` branch for `isTauriRuntime()` that asks the
plugin. Readings: an Android phone on 13 or later AND one on 12 or earlier (where `os-too-old` is the
real answer, and the bench phones decide which is which), and the iPhone 12.

## What this page's decisions rest on

[principes](../../principes.md) 1 (nothing leaves, the text included), 3 (no attention hook: an action
the user chooses, never an automatic transcription of every note), 7 (simple: one worker per run, no
background service). The reversible choices (base over small, language from the interface, switch
off) are in the [decision page](../decisions/2026-12-17/voice-transcription-model.md).
