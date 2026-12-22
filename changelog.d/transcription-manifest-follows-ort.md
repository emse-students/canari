### Fixed - the transcription kit follows the runtime a dependency bump installs

The on-device transcription kit pins `onnxruntime-web` 1.31.1 (kit `v2`); a bump that leaves its manifest behind now fails its own pull request instead of the release, as it did for `1.12.2-alpha.2` ([voice-transcription](docs/wiki/frontend/voice-transcription.md)).
