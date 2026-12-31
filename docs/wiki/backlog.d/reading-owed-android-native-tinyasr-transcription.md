## Reading owed - TinyASR as the phone engine on the Mi 9T (Android 10): the action appears, the pack downloads, a note transcribes with the network off

target: 1.12.6
deferred: 2026-12-31 waits-on-entry:voice-note-transcription-on-device.md: the native engine ships with the 1.12.6 TinyASR work (an owner exception to the freeze), so no earlier alpha carries it

reading-bucket: D
reading-when: next-alpha
reading-procedure: On the Mi 9T (Android 10, no system recogniser that reads a file) with the alpha installed and `VOICE_TRANSCRIPTION_COMPILED` on: `adb logcat -s SpeechPlugin` and the app log show `speech: engine for this phone is Some(Tinyasr)`; a voice note shows "Transcrire"; tapping it asks the consent naming about 36 MB, shows a progress bar, then transcribes a short French note (right words, punctuation) and a minute-long one in seconds (the bench measured 0.10 x audio); a second note needs no download. Then airplane mode on and a third note transcribes (nothing leaves the phone: no request in the dev server log for the note). "Supprimer le modele" frees the space and the next note asks the consent again. Cancel during the download leaves no half file (the next try resumes at the next file). PASS on all deletes this entry; a refusal text, a wrong engine in the log or a crash fails it.

Built in [the pull request that put TinyASR in the plugin](../frontend/voice-transcription-native.md#tinyasr-as-the-phone-engine-where-the-system-has-none-since-1126): the engine is chosen by the plugin (the system recogniser where the platform has one, TinyASR where it has none), the pack is downloaded from our origin and checked by SHA-256 in Rust, and the engine ran on the host with the real packs and on a real clip. **What was NOT proven by the checks**: a run inside a real Tauri Android build (the plugin compiles for `aarch64-linux-android`; only a standalone binary has run on the Mi 9T), and the download on a phone's TLS stack. This reading is the proof.
