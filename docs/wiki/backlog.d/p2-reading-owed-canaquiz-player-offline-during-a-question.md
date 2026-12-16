## P2 - Reading owed - CanaQuiz: a player drops its network during a question and sees the question again

target: 1.11.1
reading-bucket: C
reading-when: next-alpha
reading-procedure: On dev with a host and a member player in Chrome (screen + phones mode), emulate offline on the player while its WebSocket stays open, let the host open the next question, then go back online. PASS: the player screen shows the open question within a moment of `[CONNECTIVITY] server reachable again` (log line `reading the state again`), without waiting for the reveal. Then play the game to the podium, the full read the owner asked for before CanaQuiz opens in production.

Built: a `GameSession` whose last state read died on the transport re-reads once when the connectivity layer proves the server reachable again ([canaquiz](../frontend/modules/canaquiz.md#a-failed-state-read-is-read-again-when-the-server-answers-again)). Unit tests drive both the reachability return and the gateway-socket reopen; the browser reading closes the loop on dev. Owner ruling 2026-12-16: CanaQuiz opens in production in `1.11.1` once this reading and a full game are read ([decision](../decisions/2026-12-16/a-canaquiz-reading-defect-moves-to-1-11-1.md)).
