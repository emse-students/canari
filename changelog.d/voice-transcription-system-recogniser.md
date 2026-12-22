### Added - "Transcrire" on the phones' own offline recogniser, written and switched off

A new native plugin (`tauri-plugin-speech`) transcribes a voice note with Android's on-device recogniser (Android 13+) or iOS's `SFSpeechRecognizer` in on-device mode: the sound stays on the phone, a missing language pack is a message and never a fallback to a server, and the action is absent where the phone cannot do it. It ships dark behind the same switch as the web build until a phone reading ([design](docs/wiki/frontend/voice-transcription-native.md)).
