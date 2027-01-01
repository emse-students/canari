# The owner's answers of 2026-12-31 (evening): TinyASR in 1.12.6, a Mac runner does not hold a stable, a blocking bug gets an off-calendar fix

Charter principles 1 (your messages are yours), 2 (the essential is never lost) and 7 (simplicity), [principes](../../../principes.md). One file for the evening's answers, they were given together. (The day-file form `owner-decisions-of-<date>.md` ended on 2026-12-09, [README](../README.md); this is the one-file-per-day record the `2026-12-12` page uses.)

1. **TinyASR replaces whisper-small if it measures at least as well in French: YES, in `1.12.6`, an exception to the
   3/01 freeze.** It did: 8.1 % of words wrong against 12.2 %, 36 MB against 266 MB, Apache-2.0
   ([measurement](../../frontend/voice-transcription-tinyasr.md), [decision](tinyasr-or-whisper.md)). The model swap
   ships on the web, and on the phones if the engine runs inside the Tauri shell; whisper-small stays only as the
   manifest rollback. Entry: [voice-note-transcription-on-device](../../backlog.d/voice-note-transcription-on-device.md).
2. **A desktop macOS build that fails for runner capacity does not hold a stable.** The Mac app is rebuilt afterwards
   (the stable ships the stores and the server; the desktop leg follows). A failure for any OTHER reason (a signing
   or notarisation error) is not covered: it is a defect to fix. Mechanism:
   [desktop-app](../../desktop-app.md#signing).
3. **During the owner's two-day absence, a blocking user bug (login, messages, payment) may get an off-calendar fix
   alpha, read on the Mi 9T, and a stable if it is severe.** The one-stable-a-week rhythm and the freeze yield to a user
   who cannot sign in, send or pay; everything else waits for its tier ([roadmap](../../roadmap.md)).
