# CanaQuiz: the live game is built, and how it looks and feels (owner, 2026-12-10, night)

The live game is built now (slices 2 and 3 of the [backlog entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md)), target `1.10.2`, behind the deploy switch `CANAQUIZ_ENABLED` (OFF everywhere but local). The playable mock-up the owner approved is the visual target. Mechanism: [canaquiz](../../frontend/modules/canaquiz.md).

1. **Slices 2-3 are built, in that order.** Slice 2 is the server only (game, timer, answers, scoring, ranking payload); slice 3 the phone and screen clients with the realtime fan-out.
2. **Characters in Le Pic's style, bound to the account (server-side).** A player picks a character BEFORE typing a pseudonym; the choice lives with the account on the server, not on one device (slice 3; the player model already holds a nullable `userId` and a pseudonym, so a guest has a pseudonym only).
3. **Answer tiles are four colours with four shapes** (triangle, diamond, circle, star). Owner: colours and shapes are nobody's property. The shape is what makes an answer readable without the colour.
4. **Light and dark themes**, like the rest of the app.
5. **Between questions a LIVE ranking** (charter principles 1 to 3 hold: no team, no re-engagement push, nobody shown last): gains pop, scores count up, rows overtake each other, bars are proportional to points (the leader full width, a floor at half width). Each player sees the gap to the player just ahead ("a 415 points de Tom B."), or the lead over the second for the leader, and their streak of consecutive correct answers. **The gap is always toward the one ahead and no total is sent**: the server computes the standing of each player ([canaquiz](../../frontend/modules/canaquiz.md#the-live-game-slice-2-built)), so a client cannot draw "last" from what it receives (principle 6, kindness).
6. **Three display modes**: projector only, projector + phones (the question on both), phones only.
7. **A podium with confetti** closes the game.

**Lead decisions of the slice 2 review (2026-12-11, reversible):**

- **Nobody is shown last, even by arithmetic.** The head count reaches players only in the lobby (the host always has it), and the screen's top list is min(5, players - 1) entries when the game has 5 players or fewer (the podium min(3, players - 1)): the last player is never listed; with 2 players the screen shows only the leader. Principle 6 (kindness). **Best effort, said plainly:** with 5 players or fewer the list shows n-1 entries, so the last player CAN still be inferred by elimination (everyone else is on screen); hiding them is best effort there, and above 5 players the list is a strict top 5. The client must therefore never render "last" for a player's own rank. The server behaviour is not changed.
- **Joining mid-game stays allowed**: the late player scores from the current question. Guessing codes is braked per member (10 failures a minute, typed 429); the guest equivalent and a host-controlled lobby close are owed by slice 3.
- **`quiz_games.quizId` is ON DELETE RESTRICT on purpose**: quizzes are soft-deleted, so a played game keeps its quiz.

Addendum 2026-12-15: the switch is now ON on dev (pinned `true` in `docker-compose.dev.yml`) so the lead can read the live game there; production stays OFF.

Not CanaQuiz: the group-call key rollover also ships in `1.10.2` (owner); it belongs to the calls decisions, not to this page.
