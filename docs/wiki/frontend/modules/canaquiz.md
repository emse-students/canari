# CanaQuiz module

**Backlog entry (the product, the owner's decisions)**: [canaquiz](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md), [decisions of 2026-11-19](../../decisions/owner-decisions-of-2026-11-19.md).
**Server**: `apps/social-service/src/canaquiz/` (module, controllers, services, entities, `canaquiz-question.ts`, the game files of slice 2), migrations `208_canaquiz.sql`, `211_canaquiz_games.sql` and `214_canaquiz_game_access.sql`.
**Frontend**: `src/lib/canaquiz/` (limits, validator, draft, api, reasons), `src/lib/components/canaquiz/QuizEditor.svelte`, `src/routes/canaquiz/`.
**Characters** (account-bound avatar, 2026-12-11): core-service `apps/core-service/src/users/canaquiz-character*.ts`, migration `048_canaquiz_characters.sql`; frontend `src/lib/canaquiz/character*.ts`, `CanaCharacter.svelte`, `CanaCharacterPicker.svelte`, `src/routes/canaquiz/character/`.
**Contracts read by both sides**: `libs/contracts/canaquiz-limits.json`, `libs/contracts/canaquiz-question.cases.json`, `libs/contracts/canaquiz-character.json`, `libs/contracts/canaquiz-character.cases.json`.

**Decisions of the night of 2026-12-10 (the live game, the look, the modes)**: [canaquiz-live-game-decisions](../../decisions/2026-12-10/canaquiz-live-game-decisions.md).

CanaQuiz is a live quiz of our own design: a host runs it, players answer from their phones. It follows the charter ([principes](../../../principes.md)): no team, no re-engagement push (principle 3), nobody shown last.

## Where the feature lives, and why

It lives in the existing NestJS `social-service`, and its live state will ride the existing Redis to chat-gateway WebSocket fan-out, not a new service. A quiz is authored data (tables next to forms, with the same authority rules), and a game is a short-lived room whose state the server alone holds; both are what social-service and the gateway already do for forms, lives and the minesweeper. A new service would add a deploy unit, an auth boundary and a second place to carry the guest identity of `/f/:id`, for no capacity gain: the first limit is measured in slice 6, and only a measured limit justifies splitting. The feature is behind `CANAQUIZ_ENABLED`, a deploy-lock env var modelled on `LIVE_ENABLED`: while it is not exactly `true` every route answers 404 and the app draws "not open yet".

## Authority (slice 1)

The forms authority, reused with no new permission flag (`managesForm` and `rewritesForm` in `form-ownership.ts`, through `AssociationsService.mayAct` with MANAGE_FORMS):

- a personal quiz is the author's alone;
- an association quiz is created and rewritten by members holding MANAGE_FORMS;
- a platform admin or a parent BDE never rewrites a quiz they do not hold (`withoutGoverningBde`);
- the list is my personal quizzes plus those of the associations where I hold MANAGE_FORMS;
- a stranger reading or rewriting a quiz gets 404, not 403 (no probing of ids); only one who manages it without the right to rewrite (a platform admin, a parent BDE) gets the typed 403 `CANAQUIZ_REWRITE_OWNER_ONLY`;
- a global admin may delete any personal quiz (and any association quiz), as for forms.

Refusals are typed (`{code, reason, index?, message}`); clients word them through Paraglide and the server never branches on a message. An edit carries the `revision` it was opened on: the guard is written in the UPDATE (`WHERE id AND revision AND deletedAt IS NULL`), and zero rows is a 409 `CANAQUIZ_REVISION_CONFLICT`. A delete is a soft delete (`deletedAt`).

## One validator, two implementations

`canaquiz-question.ts` (server) and `validate.ts` (editor) judge a question the same way, in the same order. Both specs run `canaquiz-question.cases.json` (a string `<x*N>` stands for N letters x) and both assert their constants equal `canaquiz-limits.json`, so the two cannot drift. The editor cannot read the server's refusal `index` (the refusal helper exposes status, code and reason only); its own validator runs first and names the question, so a server refusal after it shows the generic reason.

Typed answers compare after lowercasing, removing punctuation and symbols and collapsing spaces; accents stay significant.

## Server-authoritative timing and scoring (decided; built in slice 2, see above)

The server holds the question and its timer. Its clock times every answer, from the moment it opened the question to the moment it received the answer; a phone's clock is never trusted, so a slow link costs only its own transit time. A correct answer earns half the points and the other half decays with the time taken. Answers are idempotent by `(game, question, player)`. A player returning after the time is over gets 0 for that question. A guest reaches the WebSocket with a signed guest game token.

## The live game (slice 2, built)

Server only: `canaquiz-game.service.ts` (state machine, timer, answers), `canaquiz-game.controller.ts`, the pure `canaquiz-scoring.ts` (`scoreAnswer`, `judgeAnswer`) and `canaquiz-ranking.ts` (`rankPlayers`, `standingOf`), `canaquiz-events.ts` (the clock and the event port), migration `211_canaquiz_games.sql`. The decisions behind the look and the client are in [canaquiz-live-game-decisions](../../decisions/2026-12-10/canaquiz-live-game-decisions.md).

**Tables.**

- `quiz_games`: `quizId`, `hostId`, `code` (6 digits, a partial unique index among games that are not `finished`, so a finished game frees its code), `mode`, `status`, `currentIndex` (-1 in the lobby), `questionOpenedAt` and `questionClosesAt` (the SERVER's clock; closesAt is null for a slide), `questions` (a jsonb SNAPSHOT taken at creation with the time limit resolved: editing or retiring the quiz never changes a game in play), `finishedAt`, `createdAt`, `updatedAt`.
- `quiz_players`: `gameId`, `userId` (nullable: a guest has none, slice 3), `pseudonym`, running `points` and `streak`, `joinedAt`; unique `(gameId, userId)` where `userId` is not null.
- `quiz_answers`: one row per `(gameId, questionIndex, playerId)` (the idempotence key), `answer`, `correct` (null for a poll), `points`, `elapsedMs`, `answeredAt`.
- Retention (slice 4) is one statement: delete `quiz_games` whose `finishedAt` (or `createdAt` when never finished) is older than 30 days; the two child tables cascade (specced).

**State machine** (`status`):

```
lobby --start--> question --(timer, or host next)--> reveal --next--> ranking --next--> question ...
                    \--(slide: next)--------------------------------------------------> question | finished
reveal of a poll --next--> question | finished (a poll has no ranking)
any live state --end--> finished (an open scored question is closed and counted first)
```

A slide has no timer and no answer. After the last question `next` finishes the game. `next` MUST carry `from` (the state the host's screen showed): if the server moved on meanwhile, the click is refused with 409 `CANAQUIZ_BAD_STATE`, so a timer firing between the click and the server never skips a reveal nobody looked at. Typed refusals: `CANAQUIZ_BAD_STATE`, `CANAQUIZ_QUESTION_CLOSED`, `CANAQUIZ_ANSWER_INVALID`, `CANAQUIZ_CODE_UNKNOWN`, `CANAQUIZ_NOT_A_PLAYER`, `CANAQUIZ_EMPTY_QUIZ`, `CANAQUIZ_JOIN_LIMITED` (429).

**The timer is the server's, and lazy.** `settle(gameId)` closes the open question when `clock.now() > questionClosesAt`; every read and every answer calls it first, and nothing else calls it: no server timer exists (slice 3 chose state over a clock). The clock is injected (`CanaquizClock`): no code path reads a phone's time, and the specs drive a fake clock.

**Scoring** (`scoreAnswer`): a correct answer on a scored question earns `points / 2` flat plus `points / 2 * (1 - elapsed / limit)`, where `elapsed` is the server's time from the question's opening to the answer's receipt, rounded; 1000 points give 1000 at once, 750 at half the time, 500 at the limit. An answer after the limit is refused (409 `CANAQUIZ_QUESTION_CLOSED`) and earns 0. A multiple choice with several correct answers is all or nothing. A typed answer is compared with `normalizeTypedAnswer` of slice 1 (lowercase, no punctuation or symbols, collapsed spaces, accents significant): ONE implementation, authoring and play.

**Idempotence.** `INSERT ... ON CONFLICT DO NOTHING` on `(game, question, player)`: a second answer, even a different one, or a concurrent double send, changes nothing and returns `duplicate: true`. A close and an answer are serialised by the game's row lock (a close takes it for update, an answer for share).

**Authority.** Creating a game and every host action need the organiser's own members, or the personal owner (`rewritesForm`: a regulator does not run a quiz it does not hold); anyone else gets 404, as in slice 1. Reading a game's state needs to be its host or one of its players, else 404. Every route is 404 unless `CANAQUIZ_ENABLED` is exactly `true`. The join code is drawn with a CSPRNG (never sequential) and a collision retries; a game untouched for 12 hours is closed when the next one is created, so abandoned codes are freed. Guessing a code is bounded per member: 10 failed joins inside a sliding minute (on the injected clock, held in the process) and the next attempt is a typed 429 `CANAQUIZ_JOIN_LIMITED` until the window slides; good joins and rejoins never count. The guest equivalent is keyed per client address (slice 3, below). **Joining mid-game stays allowed**: a late player scores from the question open at that moment and has no answer to the earlier ones. A join looks only at games that are not finished, so a finished game holding the same code never shadows a live one.

**Ranking, gaps and streaks (slice 2).** After each scored question the ranking payload is the top 5 (`rank`, name, points, streak; **min(5, players - 1) entries when the game has 5 players or fewer, so the last player is never listed, and with 2 players only the leader**, the same rule shortens the podium to min(3, players - 1)) plus, for the caller, `{rank, points, streak, gapUp, leadOver}`:

- `gapUp`: the player just above (nearest strictly ahead) and the points to catch them ("a 120 points de Clara"); null for a leader.
- `leadOver`: for a leader only, the lead over the second ("120 points d'avance sur Hugo"; 0 when tied, null when alone).
- Equal points share a rank (1, 1, 3). **Nobody is ever designated last**: no total, no "last", never a gap DOWN; **`playerCount` is sent only in the lobby and to the host** (a player outside the lobby gets null, since `rank == playerCount` would say "last"); the last player gets a `gapUp` like anyone else, and the client decides what to draw from the rank alone ([charter](../../../principes.md), principle 6).
- **Streak**: consecutive correct answers on SCORED questions, held per player in `quiz_players.streak`, moved when a scored question closes (a correct answer adds one; a wrong or MISSING answer resets it); a poll or a slide never touches it. It rides the reveal payload (`me.result.streak`, and every player's in the `question.revealed` event) and the ranking payload.

**Events for the gateway.** Each transition commits first and then publishes through the `CanaquizEvents` port: `player.joined`, `question.opened`, `question.revealed` (per-player gained, correct, streak), `ranking.published`, `game.finished`. Slice 3 binds the Redis fan-out (below). A failing subscriber is logged and never undoes a transition.

**Routes** (all under `/canaquiz`): `POST quizzes/:id/games` (host; body `mode`), `POST games/join` (`code`, `pseudonym`), `GET games/:id/state`, `POST games/:id/start|next|end`, `POST games/:id/answer` (`questionIndex`, `answer`: `{choices}`, `{value}` or `{text}`). Guests use the public routes of slice 3.

**Specced.** Units: `canaquiz-scoring.spec.ts`, `canaquiz-ranking.spec.ts`. Integration (needs `SOCIAL_IT_DATABASE_URL`): `canaquiz-game.integration.spec.ts`, a two-player game on a fake clock covering the timer, the idempotence, the streaks across a poll and a slide, the gaps, the authority and the cascade.

## Players and realtime (slice 3, server and gateway built)

UI is the second pull request of the slice. Decisions: no timer anywhere, everything derives from state.

- **Options at launch**, stored on `quiz_games` (migration 214, additive): `guestsAllowed`, `pseudonyms` (every player types one), `joinsClosed` (the host's lobby close, `POST games/:id/joins {open}`, refuses NEW players only: a returning player is never locked out).
- **Guest.** `POST /api/public/canaquiz/games/join` (`code`, `pseudonym`) answers `{gameId, playerId, token}`; `GET .../games/:id/state` and `POST .../games/:id/answer` carry `Authorization: Bearer <token>`, and the token's `gid` must equal the game. The token is an HS256 JWT with claims `type: "quiz_guest"`, `sub: "qg:<playerId>"`, `gid`, `exp` = now + the stale-game window (12 h), **signed with a key DERIVED from `JWT_SECRET`** (HKDF-SHA256, salt `canari-quiz-guest`, info `quiz-guest/v1`, 32 bytes), never with `JWT_SECRET` itself (the pattern of `usage.rs` and media's `erased-owners`). That is what keeps the two kinds apart STRUCTURALLY: a guest token fails the signature check of every account verifier, and an account's access or refresh token fails the guest check, whatever each verifier thinks of the `type` claim. On top of that, core-service's verifier (`/auth/verify` and the session routes) and its account throttler accept a token only when `type` is absent or `access` (an allowlist, `access-token-type.ts`; a denylist of `refresh` let a guest token through to be stopped only by its missing `sid`), like media-service and the gateway. Both sides read `libs/contracts/canaquiz-guest-token.json` (kind, subject prefix, key salt and info, and a test vector of the derivation); a production image has no `libs/`, so the TypeScript module keeps literals and its spec asserts they equal the file. The routes sit under the existing nginx `/api/public/` location (trust headers stripped). **That location's CORS preflight allows only GET and OPTIONS, so guest play is SAME-ORIGIN (the web app) only; the native app plays as a member.**
- **Guest brake**: 60 failed joins a minute per client address (`visitor:<ip>`), members 10 per user, both typed 429 `CANAQUIZ_JOIN_LIMITED`.
- **Abuse bounds on successful guest joins** (owner, 2026-12-14: no visible player ceiling, so these are abuse bounds and say so): one valid code must not let a script mint players and tokens without end. Per client address, 120 joins a minute (a class scanning a QR code joins within seconds; 120 is 2 a second) and 300 joins per game (a lecture hall behind one NAT); and 1 000 guests per game, under the gateway's guest socket pool of 2 000 so one game alone can never fill it. All three are a typed 429 `CANAQUIZ_GUEST_JOIN_LIMITED` (`canaquiz-guest-bounds.ts`, constants in `canaquiz-game.constants.ts`); the per-game count is read from the database (it survives a restart), the per-address ones live in the process on the injected clock and are swept (a stale game's counters go with it).
- **Guest sockets have their own pool** in the gateway: `MAX_GUEST_CONNECTIONS` = 2 000, counted APART from the 1 000 member sockets in `AppState::admit`, so a guest can never take a member's place and a full member process refuses no guest. 2 000 is about the whole school's students on one process: no real event nears it, and it bounds the guests' descriptors and 64-frame queues. A refusal is the same pre-upgrade `503`.
- **Slice-4 items, written down rather than built**: (1) the guest socket does not yet close when the pass expires or the game ends; the 12 h window and the heartbeat bound a leaked socket today, and the clean fix is an event from the game state (a `canaquiz.game` `finished` frame closing the guest's sockets), not a timer. (2) A guest's `qg:` sockets are not yet swept with the game.
- **WebSocket.** chat-gateway `decode_socket_claims` accepts either an access token (member) or a guest token on `/api/ws` (`?token=`). A guest connection is RECEIVE-ONLY: no presence row, a data frame is warned and closed, the place is freed. A refresh token, a guest-shaped token signed with the account key, or a guest token whose subject is an account, is a 401. Guest connections are keyed `qg:<playerId>:<device>`, so the usual `"{userId}:"` fan-out reaches them with the recipient `qg:<playerId>`.
- **Frames are signals, not data**: `canaquiz.game` = `{gameId, event, index?}` and nothing else (no result, no name). A client refetches ITS OWN scoped state on a frame, which settles "question.revealed scoping": nobody is ever sent another player's results. Recipients: the host and every player; `player.joined` goes to the host only. The server runs no timer: a client refetches at `closesAt` (read against `serverNow`), and that read settles the question lazily and publishes `question.revealed`.
- **Reconnect rule**: a member rejoining gets the same player (no new `player.joined`), a guest keeps their token; a player who returns after the time is over gets 409 `CANAQUIZ_QUESTION_CLOSED`, 0 for that question, the score kept.
- **Characters**: `GameState.characters` (top players, me, and the lobby for the host) read through `CanaquizDirectory` (`quiz_players` joined to core-service `canaquiz_characters`). A guest or a member who chose none has none, and the client draws a default from the player id.
- **Specced**: `canaquiz-guest-token.spec.ts`, `canaquiz-guest-bounds.spec.ts`, `canaquiz-gateway-events.spec.ts`, `canaquiz-guest.controller.spec.ts`, the slice-3 block of the integration spec, and the gateway tests in `handlers.rs` and `models.rs`.
- **Guest sockets**: each guest subject (`qg:`) holds at most 2 sockets (`MAX_CONNECTIONS_PER_GUEST`; the member cap of 32 would let one address with 63 joins x 32 chosen `device_id`s fill the pool). The 2,000-socket guest pool is still GLOBAL: one address hosting its own games could fill it in about 17 min; closing a game's guest sockets on the game's end event is the slice-4 item.
- **Guest join window**: the per-address-per-game count opens at the game's FIRST join seen by this process and ends with the game (12 h at most); it is a count for the game, not a rate. Joins of one game run count, admit and save one at a time in this process, so concurrent joins cannot overshoot the per-game bound, and a failed save gives its counted unit back.
- **Scaling note for slice 6**: gateway fan-out is players x connections per event, and every event triggers one state refetch per player; that is the first thing to measure. The fan-out in `subscribers.rs` also scans every connection key with `starts_with(prefix)` UNDER the connection-map mutex: with 1,000 guests an event costs about 1,000 prefix scans over 1,000 keys per game event of the room, about 3M scans per round of three events, all holding the lock that admissions and closes need. Not fixed in slice 3; an index by subject is the slice-6 fix.
- **Data**: a guest is a pseudonym and nothing else; the slice-4 sweep removes it with the game.

## Settled design choices (reversible)

- MANAGE_FORMS is reused, no new permission flag.
- The switch is a deploy env var, not a core `platform_config` switch: the routes do not exist while it is off.
- The shared contract JSON, not two hand-copied lists.

## Characters

Owner, 2026-12-10: a player picks a character, drawn in the style of Le Pic (flat polygons, a lit half and a shaded half, whimsical), and it is **bound to the account**, so it is the same on every device and survives a reinstall. Charter: principle 1 (it is the member's own choice, kept for them, never read for anything else), principle 3 (nothing is sold or pushed by it), principle 7 (simplicity: seven small integers).

- **What is stored.** The spec is seven catalogue indices: `skin`, `hair`, `hairColor`, `hat`, `outfit`, `outfitColor`, `accessory`. Never a picture, never a colour value. Sizes (8, 7, 8, 13, 10, 6, 9) live in `libs/contracts/canaquiz-character.json`; an index is an identity, so an option is only ever APPENDED (grow the size, add the art and both message files, never reorder).
- **Where.** core-service, which owns the account and the profile boundary: table `canaquiz_characters` (`"userId"` primary key, `"spec"` JSONB constrained to an object, `"updatedAt"`), migration 048, additive, no foreign key, deleted by `CORE_ERASURE_STATEMENTS` with the account. Modelled on `avatar_choices`.
- **Routes** (nginx guard): `GET /users/me/canaquiz-character` (the caller's own, `{ character: null }` when none chosen), `PUT /users/me/canaquiz-character` (replace), `GET /users/canaquiz-characters?ids=` (batch, at most 100 ids, malformed ids dropped). A character is readable by whoever `UsersService.profilesOpenTo` lets read the owner's display name: the same boundary, nothing wider. There is no write-by-id route.
- **One validator, two implementations.** `validateCharacter` exists in core-service and in `src/lib/canaquiz/character.ts`; each reads the sizes from the contract (asserted equal in both specs) and runs `canaquiz-character.cases.json`. A refusal is typed: HTTP 400 `{code: "CANAQUIZ_CHARACTER_INVALID", reason, field, message}`, the reason one of `not_an_object`, `unknown_field`, `missing_field`, `not_integer`, `out_of_range`. A stored spec that no longer validates (a catalogue that shrank) reads as none, with a warning. The PUT body is typed `unknown` and checked by hand (the refusal is typed, and `unknown_field` is reachable, which the global whitelist would hide), hence its line in `request-body-leaves.baseline.json` `untyped`: seven integers, bounded by the validator.
- **Art.** `characterArt.ts` ports the validated mock-up (rounded skull, hats raised by 9 units). Every colour is a fixed `--color-cq-*` token in `app.css` next to `--color-pic-*`, no hex in the component; skins, hair and outfit colours are the same in both themes. Only outfit 3 takes the outfit colour, as in the mock-up. The propeller hat spins through `.cq-prop`, switched off under `prefers-reduced-motion`. `CanaCharacter` is aria-hidden by default and takes a Paraglide label when it stands alone. The four moods (happy, joy, think, worried) are for the game screens; the picker shows joy after "Au hasard".
- **Picker.** `/canaquiz/character`, reached by "Mon personnage" on the quiz list: a preview, one row per slot with previous and next, "Au hasard", save. It is behind the same availability check as the rest of the page; the cosmetic routes themselves are not gated (the data is harmless and ungated reads keep the character stable if the switch flips). The core-service character endpoints are NOT behind `CANAQUIZ_ENABLED`: the data is cosmetic and bounded by the profile cohort, and only the UI is gated. When the availability probe itself fails, the page shows an error with a retry, never the picker.
- **Not yet.** Players' characters are not drawn in a live game: that waits for slices 2 and 3, where a player list exists.

## Slices

See the plan in the backlog entry. Slices 1 (authoring), 2 (the live game, server) and 3 (players and realtime, server and gateway, then UI) are built and OFF everywhere but local; the integration specs need `SOCIAL_IT_DATABASE_URL`.
