# CanaQuiz module

**Backlog entry (the product, the owner's decisions)**: [canaquiz](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md), [decisions of 2026-11-19](../../decisions/owner-decisions-of-2026-11-19.md).
**Server**: `apps/social-service/src/canaquiz/` (module, controller, service, entities, `canaquiz-question.ts`), migration `208_canaquiz.sql`.
**Frontend**: `src/lib/canaquiz/` (limits, validator, draft, api, reasons), `src/lib/components/canaquiz/QuizEditor.svelte`, `src/routes/canaquiz/`.
**Contracts read by both sides**: `libs/contracts/canaquiz-limits.json`, `libs/contracts/canaquiz-question.cases.json`.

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

## Slices

See the plan in the backlog entry. Slice 1 (authoring) is built and OFF everywhere but local; the integration spec needs `SOCIAL_IT_DATABASE_URL`.
