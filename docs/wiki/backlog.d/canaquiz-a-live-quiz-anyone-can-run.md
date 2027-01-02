## CanaQuiz live quiz: the game is built, it is still too slow with 100 players and needs phone and projector readings

target: 1.12.6

Designed with the owner on 2026-11-19 ([decisions](../decisions/owner-decisions-of-2026-11-19.md)). **Built:** slices 1 to 4 (moderation, results, the ordering, slider, word cloud, open answer, scale, pin, drop-pin and brainstorm types, the account-bound characters, the question image and one image per answer choice) and the load tool of slice 5 ([module page](../frontend/modules/canaquiz.md), [pin and brainstorm](../frontend/modules/canaquiz-pin-brainstorm.md), [load tool](../../../tools/canaquiz-load/README.md)). The pin circle, the brainstorm steps and the load steps were decided on the recommended option by the lead during the owner's absence, 2026-12-31 ([decision](../decisions/2026-12-31/canaquiz-pin-and-brainstorm.md)). **Load run taken 2026-12-31** ([measurement](../frontend/modules/canaquiz-load-run.md)): the first limit is the answer path (answers serialised on the game row lock, p95 3.8 s at 50 players, 16.7 s at 100); the settle fix (#5586) did not move it (2027-01-01 re-run: p95 4.0 s at 50, 15.7 s at 100), a second fix takes no lock on the game row in the answer path (a shared advisory fence and held migration 274) and is owed, after the next fix, a RE-RUN of the 50 and 100 steps, a 250 re-run to explain 120 refused connections, and the 500 step with the per-address join bound lifted. **Host page on a phone: fixed and READ on the Mi 9T, 2027-01-01 (1.12.6-alpha.3), PASS** (scroll, safe areas, wrapping bar, zero-vote copy; the stale "next" looked consistent but is not proven: [page](../frontend/modules/canaquiz-pin-brainstorm.md#the-host-page-on-a-phone-read-on-the-mi-9t-2027-01-01)). **Load after the answer fence, read 2027-01-01 on dev:** 50 players p50 2.52 s, p95 7.00 s, no failure; 100 players p50 4.61 s, p95 9.99 s with 2 transport failures (the socket closed on the answer POST): better, but still over the 2 s bar, so the answer path is not done. A THIRD fix makes an answer one statement (migration 275, in 1.12.6-alpha.4, not yet re-measured). A FOURTH loads a game once for all the screens asking at once (600 statements to 8 per transition at 100 players, [measured locally](../frontend/modules/canaquiz-load-run.md#state-reads-one-load-for-the-whole-room-2027-01-02)). **Reading owed on dev:** `load.mjs --steps 50,100` on a pre-release carrying both, for the answer p95 and the new state p95. **Follow-up, only if the re-run shows it:** the same foreign-key drop for the brainstorm tables `quiz_ideas` and `quiz_idea_votes`. **Left, readings only:** those re-runs, the readings that close it (the question and answer images, a pin question and a brainstorm on a phone and on the projector, the erased author's quiz), a look at the art on a phone, and the production switch (below).
It is a live quiz built the Canari way: a host runs it, the players answer from their phones, they
score on correctness and speed, and a ranking shows between the questions. **It is our own
design**: no other product's name, branding, layout or look is reused.

**Who runs it, and who plays: the same rules as a form** ([forms](../frontend/modules/forms.md)).

- Any member can create a CanaQuiz, either as a personal one or for an association they manage,
  with the same authority rules as a form.
- A quiz is either PUBLIC, so guests with no account join with its code or QR code, as on `/f/:id`,
  or RESTRICTED to the platform's members.
- A switch lets every player choose a pseudonym. Otherwise a member plays under their display
  name, and a guest always types a pseudonym.
- **No teams, ever.** The owner's words: *"Pas du tout. Pas d'équipe."*
- **No visible ceiling on the number of players.** The owner's words: *"Aucune limite"*. As with
  lives, the capacity is raised in measured steps, and the build owes a load measurement that
  names the first limit hit.

**Question types** (the owner's list, under our own names). Each scored question is worth 0, 1,000
or 2,000 points, chosen by its creator. Each question can carry an image, and has a time limit
set per question or for the whole quiz.

| Type | How a player answers | Scored |
| --- | --- | --- |
| Multiple choice | 2 to 6 answers (text or image); one or several correct; single or multi-select | yes |
| True / false | two fixed answers, one correct | yes |
| Typed answer | short text (20 characters) against up to 4 accepted answers; case, repeated spaces and punctuation are ignored; the host may accept another answer live | yes |
| Ordering | put 3 or 4 items in the right order | yes |
| Slider | a number on a range; a margin decides how close earns points (accuracy 80 %, speed 20 %) | yes |
| Pin on an image | tap the correct area of an image; the creator draws the area | yes |
| Poll | choose one or several answers; no right one | no |
| Word cloud | a word or a short phrase (20 characters); frequent answers are drawn larger | no |
| Open answer | up to 250 characters, shown on the host's screen | no |
| Brainstorm | up to 5 ideas each, grouped, then voted on; the 3 most voted ideas earn their authors points | votes only |
| Drop a pin | everyone pins an image; all pins show together | no |
| Scale | a 1-5 agreement scale, or a custom 0-10 scale with labels; a recommendation (NPS) variant | no |
| Slide | a text or image page between questions, not a question | no |

**Scoring.** A correct answer earns half the points, and the other half goes down with the
time taken to answer. **The server's clock times every answer**, from the moment it opened the
question to the moment it received the answer. A phone's clock is never trusted, so a slow link
costs only its own transit time.

**Screens.** The host chooses at launch between two modes:

- a PROJECTED web screen shows each question, while the phones show only the answer controls;
- or everything is shown on the phones, which suits a game played remotely.

Between questions, the projected screen shows the top 5 and each player sees their own rank and
points on their phone. A podium closes the game. Nobody is ever shown as last (kindness principle,
[charter](../../principes.md)).

**Moderation.** Free text reaches the big screen: word cloud, open answers, brainstorm ideas and
pseudonyms. Everything shows at once, and **the host hides any of it with one gesture**, or removes
a player from the game. Hidden text never appears in the results.

**Brainstorm grouping.** The server groups ideas that are identical or nearly identical, ignoring
case, accents and small typos, **with no AI and no third party** (independence principle). The
host can then fix the groups by hand.

**Results.** The host sees the per-question detail and the full ranking, and can export them as a summary PDF.
**The results are deleted after 30 days**, through a retention sweep like the other retention
durations. The quiz itself stays and can be run again. The Art. 30 register is updated for the new
processing ([register](../compliance/register-of-processing.md)).

**Attention (principle 3).** A game is started by a person and played while it lasts. It sends no
re-engagement push, and a player is notified only of a game they joined.

**Building blocks already in Canari:**

- the form editor and its question model;
- the public form's guest identity;
- the WebSocket gateway, for the live state;
- the lives' "no visible ceiling" stepping;
- the minesweeper's ranking.

**Slicing plan** (each slice names its tests):

4. **The question types**: all built (pin, drop pin and brainstorm are the last, see the page above).
5. **Load measurement.** Taken once (reading 1, 2026-12-31, [result](../frontend/modules/canaquiz-load-run.md)); the fixes are built, the re-run on dev is the reading owed, and one projector reading with a full room (the reveal and the ranking appear at once).

**Closed when** a game with each question type has been played end to end on dev:
- by a member and by a guest;
- in projected mode and in phones-only mode;
- with the ranking, the hide gesture and the 30-day sweep each read.
