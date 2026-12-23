# CanaQuiz: the reliability pass of 2026-12-23

Split from [canaquiz](canaquiz.md) to stay under the page budget.


- **The screen stays on** from the lobby to the last ranking, on the host's projector page, a member's phone and a guest's phone (`gameScreenHold.ts`, owner `canaquiz` of `screenAwakeHolder`, which picks the Wake Lock or the iOS idle timer by platform; the native handler takes any owner string). A dimmed projector or a locked phone drops out of the game. Released on a finished game, a removed player and on leaving the page; asked again on every return to a visible page.
- **A lost connection is visible.** When the last state read failed while a state is already on screen, the host bar and the phones show "Connexion perdue" (`GameSession.offline`: a failed read that is NOT a refused pass, which shows the ended or removed state instead); the resume is the existing one (reachability returning, socket reopen), never a clock.
- **A guest closes its own socket** once its state is terminal (finished, removed, pass refused), so it never occupies the gateway's 2 000-socket guest pool until the 12 h pass runs out. **Its reconnect waits 2 s, 4 s, ... 30 s** (`guestReconnectDelay`) and an open resets it: a refused socket (pool full, 503) is no longer asked for every 2 s forever.
- **The host's "stop" leaves only when the server accepted it** (`command` now answers true or false): before, a refused end sent the host to the quiz list while the game kept running.
- Tests: `gameSession.svelte.test.ts` (socket closed on finish and on refusal, the backoff and its reset, a pending reconnect cancelled by `close()`, a refused pass is not "offline"), `gameScreenHold.test.ts`, `gameScreenWiring.test.ts` (the three pages hold and release the screen), `hostStop.test.ts` (a refused end keeps the host on the game).
- **Readings owed** (dev, two browsers): host on one, member on the other, cut the network of one then restore it (banner, then back to the right question); watch that the host screen does not dim over a long question; end a game from the host while a guest is open and check the guest socket closes (network tab).

