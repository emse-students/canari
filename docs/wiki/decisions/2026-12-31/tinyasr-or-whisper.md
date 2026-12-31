# Voice-note transcription: TinyASR against whisper-small (2026-12-31)

The measurement, then (same day) the owner's swap: the web engine is TinyASR from 1.12.6, kit v3 ([what shipped](../../frontend/voice-transcription-tinyasr.md#what-shipped-in-1126)); whisper-small is the manifest rollback. The native engine is the next slice. The numbers
and the licence fact are on
[voice-transcription-tinyasr](../../frontend/voice-transcription-tinyasr.md).
Charter principle 1 (nothing leaves the device) holds for every option below; so does the rule that the
kit is served from our own origin and checked per file by SHA-256.

## What was found

- **Better and 7 times smaller on the same clips**: 8.1 % of words wrong against 12.2 % (7.0 against
  12.2 on the 16 clips both ran), 36 MB against 266 MB, 1.3 s a note against 10.5 s, 0.12 GB of memory
  against 1.2 GB. Whisper-small's 12 % reproduced, so the rig is the same.
- **Apache-2.0** at the source (`LICENSE`, `Cargo.toml`, the model card). Hash-pinnable and
  self-hostable: plain files, `fr-de` for French (and German).
- **It streams** (partial text while speaking, 9.6 % final WER), and **it runs on a phone below Android
  13**: the crate built for `aarch64`, `armv7` and `x86_64` Android with the NDK in under a minute (no
  dependency, no C), and a 1.3 MB test binary ran on the Mi 9T (Android 10) at 0.10 x audio, 135 MB.
  The system recogniser cannot do that there. It is a plain Rust library; the speech plugin's
  `transcribe` command already receives the note as WAV bytes in Rust, so the engine is one call in
  `commands.rs`, with no Kotlin class, no Swift file and no new App Store purpose string.
- **Not shown**: a spontaneous voice note (still the reading owed), a phone browser, the crate inside an
  actual Tauri Android build, iOS, the pack's training-data overlap with the test clips.

## Decisions of the lead (owner away, reversible), 2026-12-31

- The **1 GiB reported-memory floor** (was 4 GiB) is accepted: the measured peak is about 122 MB of tab memory.
- The kit downloads **one pack per language** (about 36 MB for French), a second pack only after a fresh consent.
- The native engine is a separate 1.12.6 slice, built after the web swap ([native](../../frontend/voice-transcription-native.md#tinyasr-as-the-phone-engine-where-the-system-has-none-since-1126)).

## Recommendation (all reversible)

1. **Swap the web model to the TinyASR `fr-de` kit.** Better, 7 times lighter, faster, streaming: it
   removes the 4 GiB memory floor, the 266 MB consent and the per-image cost of the dark kit. The
   follow-up pull request (target `1.12.6`) changes: `assets.manifest.json` (new `version`, the five
   files, sizes and SHA-256 pinned from the commit named above), `tools/transcription-assets` (fetch the
   files from the pinned repository commit, verify, stage), a worker engine beside `whisperEngine.ts`
   (load wasm, `tinyasr_file_*` or session calls, chunking no longer needed), the consent text and size,
   the readings. The Whisper engine stays one manifest swap away until the phone readings pass.
2. **Add TinyASR as the NATIVE engine in `tauri-plugin-speech`, after (1).** One engine and one set of
   numbers on web, Android (including 10) and iOS, instead of two platform recognisers with their own
   language packs and permission. Open design question, recommended answer first: the 32 MB pack is
   **downloaded after consent, hash-checked, never bundled** (the APK and IPA stay as they are);
   bundling is the alternative.
3. **Keep whisper-small until (1) passes on a phone.** Not recommended to keep it afterwards.

Not in this note: other languages (the 75 packs exist; the app offers fr and en, and `en-es-it-pt` is 32 MB).

## Owner decision of 2026-12-31 (relayed by the lead), and what the measurement says

**If TinyASR measures at least as well as whisper-small q8 in French, the swap ships in 1.12.6 as an
exception to the 3 January freeze (web, and native through the Tauri shell if the crate runs there,
which gives Android below 13 a transcription). If it measures worse, nothing changes.**
The measurement is on the page above: 8.1 % against 12.2 %, so the condition is met on read speech.
The follow-up pull request is therefore targeted at `1.12.6`, web first, native second. What it still
owes before the switch moves: the phone-browser and spontaneous-note readings, and a run of the crate
inside a real Tauri Android build (only a standalone binary ran on the Mi 9T). The web swap and the native engine are built in two
pull requests; the run inside a real Tauri Android build is the Mi 9T reading that remains.
