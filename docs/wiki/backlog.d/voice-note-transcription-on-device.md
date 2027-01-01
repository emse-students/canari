## Voice-note transcription: web engine shipped, the phone engine for old Android is in review, two readings left

target: 1.12.6

The transcription runs ON THE DEVICE and nowhere else ([decision](../decisions/2026-12-16/video-encode-quality.md)),
charter principle 1 ([principes](../../principes.md)). **The web engine is Telegram's TinyASR since
`1.12.6`** (owner, 2026-12-31, an exception to the freeze: 8.1 % WER against 12.2 %, kit `v3`, about 36 MB per language
against 266 MB, Apache-2.0; [what shipped](../frontend/voice-transcription-tinyasr.md#what-shipped-in-1126),
[decision](../decisions/2026-12-31/tinyasr-or-whisper.md)). whisper-small is the manifest rollback only
(`tools/transcription-assets/rollback/`), not offered to users. The phones use the system recogniser
([native](../frontend/voice-transcription-native.md): Android 13+ and iOS). The switch
`VOICE_TRANSCRIPTION_COMPILED` is ON since `1.12.5-alpha.3`; if a reading fails the lead flips it back
before the stable.

**Readings owed (the lead takes them the day the alpha is installed)**

a. **Web on a phone browser with TinyASR** (Chrome Android, Safari iOS): the 36 MB download (French pack; the English pack is fetched on its own after a fresh consent), a short and a
   long note in French and an English one (the other pack), memory (does the tab survive), a spontaneous
   note's accuracy (the bench was read speech), cancel, offline after the download, removing the model, a
   note deleted for everyone loses its text; Safari: a webm note is refused as `decode`, an m4a is
   transcribed. Dev answers 200 for each of the 6 files under `/transcription/v3/` (HEAD, after the alpha).
b. _PASSED 2026-12-31 on `1.12.5-alpha.6` (Mi 9T, Android 10): a fresh voice note shows play, speed and download only, no
   "Transcrire" while the native engine is not built. Dropped from the list; it holds again only if the native engine lands._
c. **iPhone 12 (taken on 2027-01-02, when the bench iPhone is plugged back in, owner 2027-01-01)**: the speech permission sheet shows the purpose
   text once; a short and a long note transcribe in airplane mode.

**Left to build (the one slice not in the merged pull request; it is in review as #5599, and adds one Mi 9T reading that can only be taken once an alpha carries it, see the ceiling question in [open-questions](../open-questions.md#decision-owed---how-a-reading-that-waits-on-absent-hardware-counts-against-the-reading-ceiling-parked-2027-01-01))**: TinyASR as the NATIVE engine in
`tauri-plugin-speech`'s `transcribe` (`commands.rs`), so Android below 13 gets the action and one engine
serves web and phones. Not built because none of it can be proven by this repo's checks: the crate as a
dependency (Rust 1.97 here, plugin `rust-version` 1.77.2 to raise), a pack download with SHA-256 check from
Rust on two TLS stacks (recommended: downloaded after consent, hash-checked, never bundled, served from our
origin like the web kit), the availability answer changed on both platforms, and a run inside a real
Tauri Android build (only a standalone binary ran on the Mi 9T, 8.7 % WER, 0.10 x audio, 135 MB). Start
from the [decision](../decisions/2026-12-31/tinyasr-or-whisper.md); its reading is the Mi 9T showing and
transcribing a note, with the network off.

**Then:** when readings a and c pass (and the native slice, if built, passes its own reading), delete the whisper engine and the rollback manifest, and delete this
entry; if (a) fails, roll back by the manifest swap and flip `VOICE_TRANSCRIPTION_COMPILED` back to `false`
before the stable. The `triggerModelDownload` offer for an uninstalled system pack is a later slice,
decided after reading (c).
