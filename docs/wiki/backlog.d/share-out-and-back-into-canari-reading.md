## Reading owed - an attachment shared out of Canari and back into Canari (2026-12-03)

target: 1.8.6

Built 2026-12-03 ([sharing](../frontend/sharing.md#a-message-shared-out-and-back-into-canari-2026-12-03), `ShareRules.isOwnSharedOutFile`). The JVM suite proves the allowlist; the reading is the round trip on a phone.

**What to read**, on the Mi 9T with the pre-release that carries the fix:

1. Long-press a voice note, "Partager", pick a Canari conversation suggestion in the system sheet: the composer of that conversation holds the audio, no red toast, and logcat says `share ... ready: 1 file(s) ... 0 refused`.
2. The same with a picture and a PDF, picking the plain "Canari" target this time (the "Envoyer à..." picker opens first).
3. A share from another app (Files, Photos) still lands as before.

**What closes it**: items 1 to 3 pass on the Mi 9T. iOS needs no reading: the same round trip already worked on the iPhone 12 on `1.8.6-alpha.2` (an image and a voice note, 2026-12-03). A failure names the item.
