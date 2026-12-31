# Voice-note transcription, on the device only (decided 2026-12-16, measured and built 2026-12-17)

A "Transcrire" action on a voice note, received or sent. **The audio never leaves the device and
neither does the text** - charter principle 1, your messages are yours ([principes](../../principes.md)):
no server transcribes, and the browser's Web Speech API is refused because it sends the audio to
Google. The owner's decision, and the split by platform:
[decision](../decisions/2026-12-16/video-encode-quality.md#voice-note-transcription-on-the-device-only-owner-2026-12-16).

| Platform | Engine | State |
| --- | --- | --- |
| Web (browser, PWA) | a small Whisper model, downloaded once after the user's consent, run in a worker | **built and hosted by the pipeline, behind `VOICE_TRANSCRIPTION_COMPILED`, ON from `1.12.5-alpha.3` (2026-12-30)** so the readings are taken on it; what is left is in [what is left](#what-is-left) |
| Android | the system's offline recogniser, fed the note as a file | [plugin written, never run on a phone, dark behind the same switch](voice-transcription-native.md) |
| iOS | `SFSpeechRecognizer` with `requiresOnDeviceRecognition`, fed the note as a file | [plugin written, never run on a phone, dark behind the same switch](voice-transcription-native.md) |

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

## Measured again (2026-12-31): TinyASR

Telegram's Apache-2.0 TinyASR beat whisper-small on the same clips (8.1 % against 12.2 %, 36 MB against 266 MB, streaming, runs on Android 10): [voice-transcription-tinyasr](voice-transcription-tinyasr.md). **The web engine is now TinyASR (1.12.6, owner exception to the freeze); the sections below describe the whisper-small build it replaced, which stays as the documented rollback** (manifest swap, [what shipped](voice-transcription-tinyasr.md#what-shipped-in-1126)).

## Decision

**Ship the web version with `whisper-small`, quantised (q8), on one WebAssembly thread** (owner,
2026-12-19, relayed by the lead: "the accurate model"), labelled in the UI as an automatic transcription that may
contain mistakes. Reasons: it is the first that reads as a transcript and not as a gist (12 % of words
wrong against 28 % for base), and the owner chose accuracy over size. The price is stated, not hidden:
**266 MB** to download once (the consent names it), about 35 s a note on a desktop CPU and two to
four times that on a phone (owed), and a memory floor: a browser that reports under 4 GiB
(`navigator.deviceMemory`) is told so instead of being let to crash (`voiceTranscriptionDeps.ts`).
The first plan, `base` (77 MB, 10 s), stays a manifest swap away (below).
Language: the model is told the interface language (`fr` or `en`), the language the measurements used;
a note in another language is wrong in that language's sound, so under a finished transcript
"Wrong language? Transcribe again in ..." re-runs the note in the OTHER of the two (`start(language)`,
the interface language stays the default; the stored text is replaced only by a run that succeeds, a
cancel keeps it). A wider picker stays a later question (reversible, written 2026-12-25).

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
  the runtime's WebAssembly, **266.1 MB** in all (251.9 MB of it the model), each pinned by size and
  SHA-256, served at `/transcription/<version>/`. The page's CSP (`connect-src 'self'`) enforces it.
  The consent names the bytes still to fetch, computed from the manifest. nginx compresses the
  WebAssembly, so the wire is smaller than the figure named: the figure is an upper bound.
- **Integrity**: a file is stored in Cache Storage ONLY after its size and SHA-256 match the manifest
  (`downloadKit`); presence in the cache is therefore the proof, and a drop mid-way keeps the verified
  files. A wrong byte is `integrity`, never stored, never retried from another host.
- **The runtime is not in the bundle**: the library is a lazy chunk of the worker (527 kB); its
  WebAssembly is a kit file handed over as bytes. The worker pass's `transcriptionRuntime()` plugin (`frontend/transcriptionRuntime.js`) points the ONE
  import of `onnxruntime-web/webgpu` made by `@huggingface/transformers` at the external-wasm CPU
  build, otherwise Vite emits a 27 MB `.wasm` into every build, native apps included. It is scoped to
  that importer (no global alias or resolve condition: `transcriptionRuntime.test.ts`), and
  `scripts/check-transcription-chunks.mjs`, the last step of `bun run build`, fails a build whose
  output disagrees with the switch (worker chunk present while off, or any ort wasm at all).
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
  local copies: a sign-out or a change of account empties it. A "remove the model" action frees the 266 MB.
- **A transcript is part of its message and does not outlive it**: it is keyed by conversation and
  message, and `transcriptErasure.ts` asks the message store after every write whether the note is
  still there (deleted for everyone, a tombstone, a retention sweep, a conversation left or erased);
  a read that fails erases its candidates.
- **Not offered** on the native shells through THIS engine (the system recogniser is their path, asked
  through `nativeTranscriptionAvailable`) and where there is no worker, WebAssembly or Cache Storage
  (`voiceTranscriptionAvailable`).

## What is left

1. **The kit is hosted by the pipeline, and SHIPPED DARK (2026-12-19).** The image build
   (`build.yml`, the `frontend` image's job, never the `frontend-build` artifact) runs
   `bun tools/transcription-assets/build.mjs --out frontend/build/transcription`: model files fetched
   from Hugging Face at the pinned commit BY THE RUNNER, the WebAssembly copied from the lockfile's
   `onnxruntime-web`, every file checked against the manifest's SHA-256 before it is written. Its
   cost and why it is accepted:
   - **Dark on purpose.** The switch is off in the same release that carries the kit, because the flip
     needs a dev alpha to answer 200 for every file first. The price of that order is 266 MB in each
     `frontend` image and nothing visible to a user.
   - **One layer digest from release to release.** Every file and directory of the kit has a fixed
     mtime (2000-01-01) and mode (`KIT_EPOCH_SECONDS` in `lib.mjs`) and the COPY sits before the client
     copy, so GHCR and the estates receive and pull the 266 MB layer ONCE per manifest change, not per
     release. `tools/transcription-assets/kit.test.mjs` builds the tree twice, seconds apart, and
     asserts an identical fingerprint (mutation: without the normalisation it fails); two Docker builds
     of such a tree gave the same layer digest. A bumped manifest is a new layer and the old directory
     is dropped from the image.
   - **Hugging Face is asked once per manifest change**: `actions/cache` restores the staged directory
     keyed by the manifest and the tool's own files, and `build.mjs` re-verifies it against the hashes
     (a cache hit installs nothing). A download is bounded by an IDLE limit (no byte for 60 s), not by
     a total time, so a slow transfer of any size completes while a stalled one fails and is retried
     three times, a short or long body counting as a failed attempt too.
   - **Not in the 7-day `frontend-build` artifact**, so the SSR image and the artifact store never
     carry it.
   - **The runtime pin is asserted at the pull request, not discovered at the release (2026-12-22).**
     The WebAssembly is copied from the installed `onnxruntime-web` and checked only in this image
     build, so a dependency bump that left the manifest alone passed every PR gate and failed the
     release of `1.12.2-alpha.2` (`1.31.0-dev` to `1.31.1`, 14264838 bytes pinned, 14848852 shipped).
     `tools/transcription-assets/lib.test.mjs` now asserts `ortPackageVersion` equals the exact pin in
     `frontend/package.json`, and runs in `make test-ci-scripts` (it ran nowhere before), so such a
     bump fails its own pull request: re-measure the wasm (`wc -c`, `sha256sum` of
     `node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm`), update the entry and bump the
     kit `version` (a new directory, never an overwrite of the old URL).
   - nginx serves `/transcription/` (`location ^~`, so the `.mjs` regex cannot win) with
     `access_log off` (who downloads the model is who transcribes). `make local-frontend` stages it
     too. The native apps are other builds that do not run the step. Nothing is installed on the host.
   - On a manifest bump the client purges the older version's files from its cache.
2. **`VOICE_TRANSCRIPTION_COMPILED` is flipped ON (lead, 2026-12-30) so the next alpha carries the action for the readings; the lead flips it back before the stable if one fails.** Original gate: an alpha on dev, the
   deployed origin answers 200 for each manifest file and the reading below has passed on a phone
   browser. It is the lead's to flip; it was NOT flipped in the pull request that hosts the kit,
   because nothing has run on a phone.
3. **The model is `small`** (owner, 2026-12-19). Back to `base` is: repository and revision in
   `assets.manifest.json`, new hashes, bump `version` (a new directory; old cache entries are never
   asked for again).
4. **Native is built** ([below](voice-transcription-native.md)): the system's offline recogniser on
   Android 13+ and iOS, TinyASR on the phones without one, dark behind the same switch; its readings
   are in the backlog entries.
5. **Readings owed** (none taken yet, the full list is the backlog entry's):
   - web on a PHONE browser (Chrome Android, Safari iOS): the 266 MB download over mobile data and
     over Wi-Fi, time of a short and a long note, memory (does the tab survive), a spontaneous
     note's accuracy;
   - cancel during the download and during the run; offline after the download; "remove the model";
   - Safari: a webm voice note is refused as `decode`, an m4a is transcribed;
   - delete a note for everyone and read that its transcript is gone.

## What this page's decisions rest on

[principes](../../principes.md) 1 (nothing leaves, the text included), 3 (no attention hook: an action
the user chooses, never an automatic transcription of every note), 7 (simple: one worker per run, no
background service). The reversible choices (small over base, language from the interface, switch
off) are in the [decision page](../decisions/2026-12-17/voice-transcription-model.md).

The native design (Android 13+ file source, iOS on-device recogniser) is on [voice-transcription-native](voice-transcription-native.md).
