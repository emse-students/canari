# transcription-bench - how well does a small Whisper model write French down, in a browser?

Runs the candidate on-device models (`onnx-community/whisper-tiny`, `-base`, `-small`, quantised and
half precision) over FREELY LICENSED French speech inside a real Chrome, with the same runtime the
app ships (`@huggingface/transformers`, WebAssembly on one thread, or WebGPU), and reports the word
error rate and the speed. The numbers and the decision they led to:
[voice-transcription](../../docs/wiki/frontend/voice-transcription.md#measured-2026-12-17).

```sh
# 1. inputs: 48 clips (MLS and FLEURS, both CC BY 4.0) and the models, into an EMPTY folder
bun tools/transcription-bench/prepare.mjs --work F:/scratch/asr
# 2. the page, served with COOP/COEP (a threaded runtime needs them; the app has neither, so run
#    the headline numbers with threads=1)
bun tools/transcription-bench/server.mjs --work F:/scratch/asr
# 3. in Chrome, one run per URL; the result is written to <work>/results/<name>.json
#    http://127.0.0.1:8765/?model=whisper-base&dtype=q8&device=wasm&threads=1&name=base-q8-1t
#    other knobs: set=wav_opus (Opus 24 kb/s), stride=3 (every third clip), n=<count>,
#    device=webgpu, queue=<JSON list of further query strings> to chain runs
# 4. the table
bun tools/transcription-bench/wer.mjs F:/scratch/asr/results --collapse
```

Needs ffmpeg, tar and a Chrome. `frontend/` must have its dependencies installed (the page loads the
library from `frontend/node_modules`). Words are compared lower-cased, without accents or
punctuation, with digits spelled out in French on the hypothesis side (a model writes "8", the
reference says "huit"). Never put a person's voice note in the clip set: the clips are public
read speech, the audio is deleted with the folder.

Limits, stated where the numbers are used: read speech is easier than a spontaneous voice note, the
Opus pass approximates a recorder but is not a phone microphone, and a bench machine's CPU is not a
phone's.

**TinyASR** (Telegram, Apache-2.0): `bench-tinyasr.html` runs its WebAssembly build over the same clips
(`server.mjs --tinyasr <dir>` with the `*.wasm` from `github.com/dkaraush/tinyasr/web` and
`models/{fr-de.tzf,silero_vad.onnx,tinypar.tpar}.gz` in `<dir>/models`), then
`http://127.0.0.1:8765/tinyasr.html?mode=file|stream&set=wav|wav_opus&name=...`; same `wer.mjs`.
The native Android run was a throwaway Rust binary over the crate's `Transcription` and `Session`.
Numbers: [voice-transcription](../../docs/wiki/frontend/voice-transcription-tinyasr.md).
