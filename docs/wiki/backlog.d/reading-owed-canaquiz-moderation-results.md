## P2 - Reading owed - CanaQuiz standing lines, mid-game removal and member resync on dev

target: 1.11.0
reading-bucket: E
reading-when: next-alpha
reading-fixtures: dev with CANAQUIZ_ENABLED on, one host and at least three players on phones (one a member), one phone able to lose and regain its network
reading-procedure: on dev, (1) play a game of at least three players and read the standing lines on a phone mid-game: "a N points de X" shows the gap itself (a player 650 behind is told 650, not 650 minus their own total) and a leader's "N points d'avance" shows the lead; (2) finish the game: the player who finished LAST is never told "Tu es sur le podium !", the podium players are; (3) mid-game, open the host's "Joueurs" toggle, remove a player with the confirmation: ranks close up, the removed phone shows only that it was removed; (4) the host's "N reponses" counter climbs while players answer, before the reveal; (5) put a member's phone in airplane mode during a question, answer on the other phones, restore the network: that phone catches up by itself, no manual refresh; PASS = all five hold.

**Built** (#4922, #4926, the 2026-12-16 fix, [canaquiz](../frontend/modules/canaquiz.md#results-and-the-30-day-sweep-slice-4-second-half), entry: [canaquiz-a-live-quiz-anyone-can-run](canaquiz-a-live-quiz-anyone-can-run.md)).

**PASSED on 2026-12-16 on dev alpha.3** (the lead): hiding a pseudonym, hiding a typed spelling during its reveal, the Results page, the summary PDF. The defects that reading found (the standing gap subtracted twice, the last player told "podium", no mid-game removal gesture, a member screen not resyncing, the host counter stale) are fixed in this entry's pull request and read again above; the owner ruled that a defect found on a dev reading moves to `1.11.1` and does not block the `1.11.0` stable ([decisions](../decisions/2026-12-16/a-canaquiz-reading-defect-moves-to-1-11-1.md)); `plan.mjs` however allows a reading only on the earliest tier (gate 9), so this entry stays at `1.11.0` until the lead takes it on the next alpha or rules otherwise. Production keeps CanaQuiz closed in 1.11.0.
