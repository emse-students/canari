### Added - "Transcrire" on voice notes, on the device only (web build, switched off until the model is hosted)

A voice note can be transcribed by a small speech model that the browser downloads once, after the user's yes naming its exact size, from our own origin and checked by hash, and runs locally in a worker: neither the sound nor the text leaves the device. Measured on French speech first (the small model that fits the size is readable as a gist, not as a quote); the model is not served yet, so the action stays hidden ([voice-transcription](docs/wiki/frontend/voice-transcription.md)).
