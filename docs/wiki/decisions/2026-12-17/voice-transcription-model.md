# Voice-note transcription on the web: the model, the language, the switch (2026-12-17)

Taken by the worker that measured it, all REVERSIBLE; the numbers are on
[voice-transcription](../../frontend/voice-transcription.md#measured-2026-12-17).

1. **`whisper-base` quantised is the first model**, not `tiny` (about 59 % of words wrong) and not
   `small` (about 12 %, but 249 MB and 35 s a note). Reversible: the model is a manifest entry.
   **The size-versus-quality call is the owner's** and is asked in the page.
2. **The model is told the interface language** (`fr`, else `en`). The measurements forced French. A
   per-note picker or detection is a later question; reversible.
3. **The kit is served from this origin and checked per file by SHA-256 before it is cached**:
   charter principle 1 (no third party learns who transcribes). Not reversible in spirit, and not
   to be "fixed" with a mirror.
4. **`VOICE_TRANSCRIPTION_COMPILED` is `false`** until the image serves the kit: a button that
   downloads into a 404 is worse than no button. The condition that flips it is in `features.ts`.
5. **A phrase said four or more times in a row is a model loop and is collapsed to one**
   (`collapseRepetitions`); three are kept. Measured to remove the failure without touching a clean run.
6. **WebGPU is not shipped**: the shipped model is quantised and the GPU runtime runs quantised
   operators on the CPU anyway (measured). One runtime, the CPU one, also keeps the kit at 94 MB.
7. **Not offered on the native shells until the system-recogniser plugin exists.**

## 2026-12-19: the accurate model, the kit hosted, native left for its own pull request

- **`whisper-small` q8 replaces base** (owner: "the accurate model"; 12 % of words wrong against 28 %,
  266 MB against 94 MB, charter principle 1 untouched). Items 1 and 4 above are amended accordingly.
  A browser reporting under 4 GiB of memory is told so rather than crashed. Reversible: a manifest swap.
- **The pipeline hosts the kit** (`build.yml`, `Dockerfile.frontend`, `/transcription/` with
  `access_log off`: who downloads the model is who transcribes, principle 1). The switch stays `false`
  until a phone reading passes: the lead flips it.
- **Native is not in this first version**: the measurement decided the web ships first, and unrun
  Kotlin and Swift plus a new App Store purpose string do not belong in a release nobody has read on a
  phone. Reversible; it is the next pull request.
- **The kit ships dark, and what that costs** (review of 2026-12-19): the image carries 266 MB the
  action does not yet use, because the flip waits for a dev alpha to serve `/transcription/v1/` with
  200s. It is staged in the image's own build (not the 7-day artifact), cached by manifest hash, with
  a fixed epoch and mode so the layer digest is the same every release (asserted by
  `tools/transcription-assets/kit.test.mjs`). Reversible: dropping the COPY and the step removes it.
  Principle 7 (simple) pays for principle 1 (nothing leaves, no third-party host).
