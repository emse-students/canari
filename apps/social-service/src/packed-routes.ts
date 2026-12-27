import {
  ANSWER_MAX_SELECTIONS,
  ANSWER_MAX_TEXT_LENGTH,
  FORM_MAX_QUESTIONS,
  GRID_MAX_ROWS,
  PRODUCT_GRID_MAX_CELLS,
} from './forms/answer-bounds';
import { MAX_SPACE_ITEMS } from './bookings/dto/space.dto';
import type { PackedRoute } from './packed-body';

/**
 * The routes of this app that may carry a packed body (packed-body.ts), and the two bounds each one
 * gets: the most leaves of the unpacked body and the most characters of the packed text. The WAF no
 * longer bounds them, and the middleware runs before any guard or throttle (the public submit is
 * unauthenticated), so every number below is derived from the validators' own constants, imported so
 * it moves with them. A legitimate body above its bound is refused with a 400, where the WAF refused
 * it with a 403 before: no regression, and the answer is logged.
 *
 * CHARACTERS: a leaf costs {@link CHARS_PER_LEAF} on average in the text (quotes, its key or comma,
 * an id), plus the few leaves that may be a long text (an answer or a label, up to
 * `ANSWER_MAX_TEXT_LENGTH`) counted at their full length.
 */
const CHARS_PER_LEAF = 80;
const charsFor = (leaves: number, longTexts: number) =>
  leaves * CHARS_PER_LEAF + longTexts * ANSWER_MAX_TEXT_LENGTH;

/**
 * A SUBMISSION (member, guest, answer edit). The theoretical worst case of `IsValidAnswers` is
 * `FORM_MAX_QUESTIONS` questions each answered with the largest value, a survey grid of
 * `GRID_MAX_ROWS` rows each ticking `ANSWER_MAX_SELECTIONS` (2500 leaves), i.e. about 250000 leaves,
 * and no real form comes near it (no human fills 100 grids). The bound is the REALISTIC worst case
 * those constants describe: every question a multi-select ticking `ANSWER_MAX_SELECTIONS`, the
 * comment/"Autre" texts beside each (at most twice the questions, `IsValidAnswers`), ONE survey
 * grid, ONE priced grid, and 20 leaves for the other fields of the body. A submission above it is
 * refused, never truncated.
 */
const SUBMIT_MAX_LEAVES =
  FORM_MAX_QUESTIONS * ANSWER_MAX_SELECTIONS +
  2 * FORM_MAX_QUESTIONS +
  GRID_MAX_ROWS * ANSWER_MAX_SELECTIONS +
  PRODUCT_GRID_MAX_CELLS +
  20;
const SUBMIT_MAX_CHARS = charsFor(SUBMIT_MAX_LEAVES, 3 * FORM_MAX_QUESTIONS);

/**
 * A FORM DEFINITION (create, update, draft save). The DTO's own array ceilings
 * (`FORM_ITEMS_BODY_MAX`, `FORM_ITEM_OPTIONS_BODY_MAX`, `FORM_ITEM_ROWS_BODY_MAX`) are safety bounds
 * far above any real form, and measuring them gives a worst case no editor approaches (the
 * `over` entries of `request-body-leaves.baseline.json`); the bound HERE is the tighter one the
 * answer side implies: at most `FORM_MAX_QUESTIONS` questions, each with the 20 scalar fields of an item, at
 * most `ANSWER_MAX_SELECTIONS` options of 4 leaves (more options than a person may tick is not a
 * form) and at most `GRID_MAX_ROWS` rows, plus 100 leaves for the form itself. Four long texts per
 * question (label, description, hint, ...).
 */
const ITEM_SCALAR_LEAVES = 20;
const OPTION_LEAVES = 4;
const DEFINITION_MAX_LEAVES =
  FORM_MAX_QUESTIONS *
    (ITEM_SCALAR_LEAVES + ANSWER_MAX_SELECTIONS * OPTION_LEAVES + GRID_MAX_ROWS) +
  100;
const DEFINITION_MAX_CHARS = charsFor(DEFINITION_MAX_LEAVES, 4 * FORM_MAX_QUESTIONS);

/**
 * A SPACE SETTINGS EDIT (`PATCH bookings/spaces/:id`): the same question shape as a form's, at most
 * `MAX_SPACE_ITEMS` of them (the DTO's own cap), plus 100 leaves for the settings and the poster.
 */
const SPACE_UPDATE_MAX_LEAVES =
  MAX_SPACE_ITEMS * (ITEM_SCALAR_LEAVES + ANSWER_MAX_SELECTIONS * OPTION_LEAVES + GRID_MAX_ROWS) +
  100;
const SPACE_UPDATE_MAX_CHARS = charsFor(SPACE_UPDATE_MAX_LEAVES, 4 * MAX_SPACE_ITEMS);

const id = '[^/]+';

export const PACKED_ROUTES: readonly PackedRoute[] = [
  {
    method: 'POST',
    path: /^\/api\/forms$/,
    maxLeaves: DEFINITION_MAX_LEAVES,
    maxChars: DEFINITION_MAX_CHARS,
  },
  {
    method: 'PATCH',
    path: new RegExp(`^/api/forms/${id}$`),
    maxLeaves: DEFINITION_MAX_LEAVES,
    maxChars: DEFINITION_MAX_CHARS,
  },
  {
    method: 'PUT',
    path: new RegExp(`^/api/forms/${id}/draft$`),
    maxLeaves: DEFINITION_MAX_LEAVES,
    maxChars: DEFINITION_MAX_CHARS,
  },
  {
    method: 'POST',
    path: new RegExp(`^/api/forms/${id}/submit$`),
    maxLeaves: SUBMIT_MAX_LEAVES,
    maxChars: SUBMIT_MAX_CHARS,
  },
  {
    method: 'PUT',
    path: new RegExp(`^/api/forms/${id}/submissions/${id}/answers$`),
    maxLeaves: SUBMIT_MAX_LEAVES,
    maxChars: SUBMIT_MAX_CHARS,
  },
  {
    method: 'POST',
    path: new RegExp(`^/api/public/forms/${id}/submit$`),
    maxLeaves: SUBMIT_MAX_LEAVES,
    maxChars: SUBMIT_MAX_CHARS,
  },
  // The space creation: the DTO worst case of the `request-body-leaves` baseline (200 availability
  // lines + 50 questions = 1930 leaves); about 250 of them may be long texts.
  {
    method: 'POST',
    path: /^\/api\/bookings\/spaces$/,
    maxLeaves: 1930,
    maxChars: charsFor(1930, 250),
  },
  // The settings of a space with its questions: a client packs every bookings write above the
  // budget, so this route needs its entry or a long question list is refused as an unknown route.
  {
    method: 'PATCH',
    path: new RegExp(`^/api/bookings/spaces/${id}$`),
    maxLeaves: SPACE_UPDATE_MAX_LEAVES,
    maxChars: SPACE_UPDATE_MAX_CHARS,
  },
  // The availability: 200 lines x 4 leaves + 100 exceptions x 2 = 1000 leaves (baseline), all short.
  {
    method: 'PUT',
    path: new RegExp(`^/api/bookings/resources/${id}/availability$`),
    maxLeaves: 1000,
    maxChars: charsFor(1000, 0),
  },
];
