### Changed - the transcription kit ships its third-party attribution

The kit served at `/transcription/v3/NOTICE` now credits TinyASR (Apache-2.0) and Silero VAD (MIT); the file is built by `tools/transcription-assets/build.mjs` and pinned by size and SHA-256 under `notice` in the manifest (never downloaded by the client). Decision taken by the lead during the owner's absence, 2027-01-01, reversible: a NOTICE in the kit rather than an in-app licences page ([TinyASR](docs/wiki/frontend/voice-transcription-tinyasr.md)).
