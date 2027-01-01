## P2 - Reading owed - iPhone: a notification before the first unlock must not sign the user out

target: 1.12.6

_2027-01-01 (owner): the bench iPhone is plugged back in on 2027-01-02; this reading is taken that day on the current 1.12.6 pre-release ([decision](../decisions/2027-01-01/the-owner-answers-of-2027-01-01.md))._

reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone, signed in with the refresh credential stored (`auth-native.json`), reboot it and DO NOT unlock. Send a VoIP/background push that launches the app (a call or wake from a second account). Then unlock and open Canari: the session is still there (no sign-in screen, no "session expired"). In the app log the pre-unlock launch shows `refresh✗not sent - the carried credential is not readable now` (no `session dead`, no `logout`), and the log after the unlock shows a normal `refresh✓`. PASS deletes this entry. A sign-in screen after the unlock, or `auth-native.json` holding no `refresh_token`, means the probe (`native_credential_probe`) answered `absent` while the file was locked: read the `[NATIVE_CRED]` lines.

Why: `tauri-plugin-store` swallows a failed load into an empty map cached for the process, which reads like a sign-out; the probe tells absent from unreadable at the source and the store is never opened or saved over an unreadable file ([sessions](../sessions.md#the-credential-a-client-carries-itself)). Rust compiles in CI; nothing proves the locked-file behaviour but this reading.
