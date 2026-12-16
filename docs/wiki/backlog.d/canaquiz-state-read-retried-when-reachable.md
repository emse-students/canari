## P2 - CanaQuiz: a game state read that failed on transport is retried when the server is reachable again

target: 1.11.1

**Found** on the dev reading of `1.11.0-alpha.4` (2026-12-16, [canaquiz](../frontend/modules/canaquiz.md#the-dev-readings-2026-12-16)): a member player's browser went offline for 90 s while its WebSocket stayed open (Chrome's offline emulation; on a phone, a radio blip shorter than the socket's heartbeat does the same). The `question.opened` frame arrived, `GameSession.refresh('frame')` failed with a `TransportFailureError`, and when the app logged `[CONNECTIVITY] server reachable again` nothing asked again: the screen stayed on the previous ranking until the next frame (the question's reveal, 90 s later). The player missed the whole question.

**Fix:** the session already records `failed` (durable state, not a clock). When the app's connectivity layer says the server is reachable again (the probe that already logs it), an open session whose last read failed on transport refetches once. No timer, no polling. Test in `gameSession.svelte.test.ts`, then read it on dev by dropping a player's network during a question.
