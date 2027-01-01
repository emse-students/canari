## P2 - Reading owed - iOS: a push before the first unlock does not end the session

target: 1.12.6
deferred: 2026-12-27 owner-decision: owner, 2026-12-27, "Reporter encore a la 1.12.5" (not a regression).
deferred: 2026-12-27 hardware-absent: the bench iPhone is not detected over USB, so no iOS reading can be taken.
deferred: 2026-12-31 hardware-absent: the bench iPhone is still not detected over USB on 2026-12-31 (usbmux lists no device), and the stable moves to 2027-01-01 by owner decision; no iOS reading can be taken before it.

_2026-12-27: moved to `1.12.5` owner, 2026-12-27: "Reporter encore à la 1.12.5" (the bench iPhone is not detected). Not a regression._

Deferred from 1.12.3 (owner, 2026-12-23): the bench iPhone was not reachable over USB; not a regression.

_2026-12-21: retargeted from `1.12.1` by the owner: the bench iPhone was off that evening and the stable shipped read on the Mi 9T and dev ([decision](../decisions/2026-12-21/stable-1-12-1-without-the-iphone.md)). Not a regression._

_2026-12-23: deferred again, to `1.12.3`, by the lead: the bench iPhone was still not connected ([decision](../decisions/2026-12-23/stable-1-12-2-deferred-readings.md)). Not a regression._
reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone, signed in with the refresh credential stored (`auth-native.json`), reboot it and DO NOT unlock. Send a VoIP/background push that launches the app (a call or wake from a second account). Then unlock and open Canari: the session is still there (no sign-in screen, no "session expired"). In the app log the pre-unlock launch shows `refresh✗not sent - the carried credential is not readable now` (no `session dead`, no `logout`), and the log after the unlock shows a normal `refresh✓`. PASS deletes this entry. A sign-in screen after the unlock, or `auth-native.json` holding no `refresh_token`, means the probe (`native_credential_probe`) answered `absent` while the file was locked: read the `[NATIVE_CRED]` lines.

Why: `tauri-plugin-store` swallows a failed load into an empty map cached for the process, which reads like a sign-out; the probe tells absent from unreadable at the source and the store is never opened or saved over an unreadable file ([sessions](../sessions.md#the-credential-a-client-carries-itself)). Rust compiles in CI; nothing proves the locked-file behaviour but this reading.
