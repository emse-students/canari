### Changed - the transcription kit ships its third-party attribution

The kit served at `/transcription/v3/` now carries `NOTICE` (TinyASR, Apache-2.0; Silero VAD, MIT, with its permission text) and the full `LICENSE-Apache-2.0`; both are built by `tools/transcription-assets/build.mjs` and pinned by size and SHA-256 under `notices` in the manifest (never downloaded by the client). Decision taken by the lead during the owner's absence, 2027-01-01, reversible: files in the kit rather than an in-app licences page ([TinyASR](docs/wiki/frontend/voice-transcription-tinyasr.md)).
