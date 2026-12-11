# CanaQuiz module

**Backlog entry (the product, the owner's decisions)**: [canaquiz](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md), [decisions of 2026-11-19](../../decisions/owner-decisions-of-2026-11-19.md).
**Server**: `apps/social-service/src/canaquiz/` (module, controller, service, entities, `canaquiz-question.ts`), migration `208_canaquiz.sql`.
**Frontend**: `src/lib/canaquiz/` (limits, validator, draft, api, reasons), `src/lib/components/canaquiz/QuizEditor.svelte`, `src/routes/canaquiz/`.
**Characters** (account-bound avatar, 2026-12-11): core-service `apps/core-service/src/users/canaquiz-character*.ts`, migration `048_canaquiz_characters.sql`; frontend `src/lib/canaquiz/character*.ts`, `CanaCharacter.svelte`, `CanaCharacterPicker.svelte`, `src/routes/canaquiz/character/`.
**Contracts read by both sides**: `libs/contracts/canaquiz-limits.json`, `libs/contracts/canaquiz-question.cases.json`, `libs/contracts/canaquiz-character.json`, `libs/contracts/canaquiz-character.cases.json`.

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

## Server-authoritative timing and scoring (slices 2 and 3, decided)

The server holds the question and its timer. Its clock times every answer, from the moment it opened the question to the moment it received the answer; a phone's clock is never trusted, so a slow link costs only its own transit time. A correct answer earns half the points and the other half decays with the time taken. Answers are idempotent by `(game, question, player)`. A player returning after the time is over gets 0 for that question. A guest reaches the WebSocket with a signed guest game token.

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

See the plan in the backlog entry. Slice 1 (authoring) is built and OFF everywhere but local; the integration spec needs `SOCIAL_IT_DATABASE_URL`.
