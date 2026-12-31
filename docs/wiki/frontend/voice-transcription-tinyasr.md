# Voice-note transcription: TinyASR measured against whisper-small (2026-12-31)

Split from [voice-transcription](voice-transcription.md) (the page budget).

Telegram open-sourced **TinyASR** on 2026-12-17: a Rust library (zero dependencies, C API, WebAssembly
build) and INT4 Zipformer packs of 28.7 to 38 MiB, 75 languages. Same rig, same 48 clips as
[there](voice-transcription.md#measured-2026-12-17) (`tools/transcription-bench`, `bench-tinyasr.html`). The decision:
[tinyasr-or-whisper](../decisions/2026-12-31/tinyasr-or-whisper.md).

**Facts of the source** (read 2026-12-31): repository `github.com/dkaraush/tinyasr` at `c2e03f26`,
models at `huggingface.co/TelegramMessenger/TinyASR` (`0b8ad96c`). **Licence: Apache-2.0**, in the
`LICENSE` file of both, in `Cargo.toml` and in the model card; the README extends it to the model
files. Secondary sources saying GPL-3.0 are wrong at the source. The French pack is **`fr-de`**
(French and German, one file, the language is passed as `fr`): 32,274,593 bytes gzipped, SHA-256
`bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226` (computed here; the project
publishes no hash). Plain files in the git tree, so pinnable and servable from our origin like the
Whisper kit: kit = pack 32.3 MB + Silero VAD 1.9 MB + punctuation model 0.7 MB + one 0.9 MB
`.wasm` = **about 36 MB, against 266 MB**. The demo page is on github.io and would never be used.

| 48 clips, French | WER | s per note (mean 13.4 s) | Peak memory | Download |
| --- | --- | --- | --- | --- |
| **TinyASR, Chrome 158 WASM, 1 thread, relaxed SIMD** | **8.1 %** (MLS 8.3, FLEURS 8.0) | **1.3** (0.10 x audio) | wasm 117 MB, tab +122 MB | 36 MB |
| TinyASR through Opus 24 kb/s | 8.8 % | 1.3 | | |
| TinyASR, **Mi 9T (Android 10), native aarch64, 1 thread** | 8.7 % | 1.3 (0.10) | 135 MB RSS | |
| same, 4 threads | 8.7 % | 1.0 (0.07) | 150 MB RSS | |
| whisper-small q8, same Chrome, same harness (16 clips) | 12.2 % (MLS 13.5, FLEURS 10.5) | 10.5 (0.75) | tab +1,238 MB | 266 MB |
| TinyASR on those same 16 clips | 7.0 % (MLS 7.4, FLEURS 6.5) | | | |

Streaming (the session API, 100 ms pushes): **WER 9.6 % in Chrome, 9.8 % on the Mi 9T**, 0.55 x audio
in both on one thread, so it keeps up; a first partial after a median 1.2 s of speech heard; a single
push can block for 0.9 s, so it runs off the UI thread. Whisper cannot stream.

Limits: read speech, a desktop CPU, one phone natively and none in a phone browser. Whisper-small ran at
10.5 s a note here against 34 s on 2026-12-17 (same model, machine idle now, newer lockfile): the speed
gap narrowed, the 12 % reproduced. TinyASR trained on YouTube audio (YODAS, CC BY 3.0); a leak into
MLS or FLEURS cannot be excluded, so its 8 % is an upper bound on trust. A spontaneous voice note stays
the reading owed. Telegram's own FLEURS French figure is 8.8 %, which these 8.1 % agree with.

## What shipped in 1.12.6

The owner (2026-12-31) took the swap as an exception to the 3 January freeze. Kit **v3**, engine `tinyasr`:

- **Kit** (`assets.manifest.json`, 6 files, **68.9 MB in all but about 36 MB per language**, each pinned by size and SHA-256 and re-verified
  against the upstream bytes on 2026-12-31): the `fr-de` pack (French), the `en-es-it-pt` pack (English;
  no single pack holds both French and English, hence 68.9 MB and not 36), the Silero VAD, the
  punctuation model, and both WebAssembly builds (relaxed SIMD, chosen only when the browser validates
  it, else plain SIMD). Fetched from the pinned commits of the upstream repositories at build time
  (`tools/transcription-assets`, `github` and `huggingface` sources), served from our own origin at
  `/transcription/v3/` with no access log: no third party learns who transcribes (charter principle 1).
  The packs stay gzipped in the kit (the pinned bytes are upstream's); the worker inflates them.
- **Engine** (`tinyAsrEngine.ts`, in the worker): the file API, fed 5 s at a time, so the text grows and the
  progress bar moves; the pack follows the language the page passes (`fr` or `en`; any other is a
  typed `runtime` failure, never a guess). Same events as the whisper engine, so the page is unchanged.
  The memory floor drops from 4 GiB to 1 GiB reported (a run holds about 120 MB). A French user downloads
  only the pack of the language in use: `assetsForLanguage` scopes the status, the consent size and the download to the shared files (VAD, punctuation, wasm) plus that pack, so French is about 36 MB. Switching language later fetches the other pack (32 MB) after a fresh consent; both packs are kept, the removal action frees all of them, and every file stays pinned by SHA-256.
- **Rollback**: `tools/transcription-assets/rollback/whisper-small-v2.manifest.json` is the whisper
  manifest (`engine: whisper`, kit `v2`). Copying it over `assets.manifest.json` makes the worker load the
  whisper engine (a separate lazy chunk) and the image serve the 266 MB kit again; also raise
  `MIN_DEVICE_MEMORY_GB` to 4. It is NOT offered to users, and is deleted with the whisper engine once
  the phone readings pass.
- **The native engine** is built in the same release: TinyASR inside `tauri-plugin-speech`, for the phones
  whose platform has no recogniser that reads a file (Android below 13), with the pack downloaded and
  hash-checked from Rust. The design, the choices and what was and was not proven are on
  [voice-transcription-native](voice-transcription-native.md#tinyasr-as-the-phone-engine-where-the-system-has-none-since-1126).
