import { BadRequestException, Logger } from '@nestjs/common';
import {
  CANAQUIZ_INVALID,
  CANAQUIZ_KINDS,
  CANAQUIZ_MAX_ACCEPTED_ANSWERS,
  CANAQUIZ_MAX_ANSWER_TEXT_LENGTH,
  CANAQUIZ_MAX_CHOICES,
  CANAQUIZ_MAX_IMAGE_ALT_LENGTH,
  CANAQUIZ_MAX_ORDER_ITEMS,
  CANAQUIZ_MAX_SCALE_LABEL_LENGTH,
  CANAQUIZ_MAX_SCALE_TOP,
  CANAQUIZ_MAX_PIN_RATIO,
  CANAQUIZ_MAX_SLIDER_SPAN,
  CANAQUIZ_MIN_PIN_RADIUS,
  CANAQUIZ_MIN_PIN_RATIO,
  CANAQUIZ_MAX_PROMPT_LENGTH,
  CANAQUIZ_MAX_QUESTIONS,
  CANAQUIZ_MAX_SLIDE_BODY_LENGTH,
  CANAQUIZ_MAX_TIME_LIMIT_SEC,
  CANAQUIZ_MAX_TYPED_ANSWER_LENGTH,
  CANAQUIZ_MIN_CHOICES,
  CANAQUIZ_MIN_ORDER_ITEMS,
  CANAQUIZ_MIN_SCALE_SPAN,
  CANAQUIZ_MIN_TIME_LIMIT_SEC,
  CANAQUIZ_POINTS_STEPS,
  CANAQUIZ_SCORED_KINDS,
  type CanaquizKind,
  type CanaquizReason,
} from './canaquiz.constants';

const logger = new Logger('CanaquizQuestion');

/** The one shape a question's `imageUrl` may take: the public route of a media id. */
export const CANAQUIZ_IMAGE_URL_RE =
  /^\/api\/media\/public\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The public URL a question stores for `mediaId`. */
export function canaquizImageUrl(mediaId: string): string {
  return `/api/media/public/${mediaId}`;
}

/** The media id a question's `imageUrl` names, or null when it names none. */
export function canaquizImageId(imageUrl: unknown): string | null {
  if (typeof imageUrl !== 'string') return null;
  const match = CANAQUIZ_IMAGE_URL_RE.exec(imageUrl);
  return match ? match[1] : null;
}

/**
 * Every distinct image id a list of questions cites: the question's own picture and the picture of
 * each answer choice (owner, 2026-12-29: one image per answer, the same upload and the same claim).
 */
export function canaquizImageIds(
  questions: ReadonlyArray<{ config: Record<string, unknown> }>
): string[] {
  const ids = new Set<string>();
  for (const q of questions) {
    const id = canaquizImageId(q.config?.imageUrl);
    if (id) ids.add(id);
    const answers = q.config?.answers;
    if (Array.isArray(answers)) {
      for (const a of answers) {
        const answerId = isRecord(a) ? canaquizImageId(a.imageUrl) : null;
        if (answerId) ids.add(answerId);
      }
    }
  }
  return [...ids];
}

/** A question as a client sends it: the kind decides what `config` must hold. */
export interface QuestionInput {
  kind?: unknown;
  prompt?: unknown;
  points?: unknown;
  timeLimitSec?: unknown;
  config?: unknown;
}

/** A question the rules accepted, normalised (trimmed text) and ready to store. */
export interface ValidQuestion {
  kind: CanaquizKind;
  prompt: string;
  points: number;
  /** Seconds the players get; `null`: the quiz's own default. Always `null` for a slide. */
  timeLimitSec: number | null;
  config: Record<string, unknown>;
}

/** The refusal of one question, carrying the rule it broke (`reason`) and where (`index`). */
export function questionRefusal(reason: CanaquizReason, index?: number): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    code: CANAQUIZ_INVALID,
    reason,
    ...(index === undefined ? {} : { index }),
    message: `CanaQuiz refused: ${reason}${index === undefined ? '' : ` (question ${index + 1})`}`,
  });
}

/**
 * How a typed answer is compared: case, repeated spaces and punctuation are ignored (the design,
 * `canaquiz-a-live-quiz-anyone-can-run`). Accents stay significant. The ONE normalisation: the
 * validator uses it to refuse an accepted answer that matches nothing or repeats another, and the
 * scorer of the live slice reads the same function, so what was refused at authoring is what is
 * compared at play.
 */
export function normalizeTypedAnswer(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s/g, ' ')
    .replace(/[\p{Cf}\p{Cc}\p{P}\p{S}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Drops the characters a screen does not draw or that reorder it: zero-width and other format
 * characters (ZWSP, the right-to-left override, ...) and control characters. Whitespace is turned
 * into a plain space first, so a tab or a newline separates words instead of gluing them.
 */
export function stripInvisible(text: string): string {
  return text.replace(/\s/g, ' ').replace(/[\p{Cf}\p{Cc}]/gu, '');
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The trimmed text, or `null` when it is not a string. */
const textOf = (v: unknown): string | null => (typeof v === 'string' ? v.trim() : null);

/** Judges a choice list (a multiple choice or a poll): 2 to 6 answers with text and an optional image. */
function choicesOf(
  config: Record<string, unknown>,
  withCorrect: boolean
): { text: string; correct?: boolean; imageUrl?: string }[] {
  if (typeof config.multi !== 'boolean' || !Array.isArray(config.answers)) {
    throw questionRefusal('config_invalid');
  }
  const answers = config.answers as unknown[];
  if (answers.length < CANAQUIZ_MIN_CHOICES || answers.length > CANAQUIZ_MAX_CHOICES) {
    throw questionRefusal('choices_count');
  }
  return answers.map((a) => {
    const text = isRecord(a) ? textOf(a.text) : null;
    if (!text || text.length > CANAQUIZ_MAX_ANSWER_TEXT_LENGTH)
      throw questionRefusal('choice_text');
    // At most one image per answer; its text (mandatory above) is its alternative.
    const imageUrl = isRecord(a) ? a.imageUrl : undefined;
    if (imageUrl !== undefined && imageUrl !== null && canaquizImageId(imageUrl) === null) {
      throw questionRefusal('image_invalid');
    }
    const image = typeof imageUrl === 'string' ? { imageUrl } : {};
    return withCorrect
      ? { text, correct: isRecord(a) && a.correct === true, ...image }
      : { text, ...image };
  });
}

/**
 * Judges ONE question against the rules of its kind and returns it normalised. Pure, and the first
 * broken rule wins, in the order of `canaquiz-question.cases.json`, which the editor's validator
 * also runs. Throws {@link questionRefusal}; `index` is added by {@link validateQuestions}.
 */
export function validateQuestion(input: QuestionInput): ValidQuestion {
  const kind = input.kind;
  if (typeof kind !== 'string' || !(CANAQUIZ_KINDS as readonly string[]).includes(kind)) {
    throw questionRefusal('kind_unknown');
  }
  const prompt = textOf(input.prompt);
  if (!prompt) throw questionRefusal('prompt_required');
  if (prompt.length > CANAQUIZ_MAX_PROMPT_LENGTH) throw questionRefusal('prompt_too_long');

  const scored = (CANAQUIZ_SCORED_KINDS as readonly string[]).includes(kind);
  const points = input.points;
  if (
    typeof points !== 'number' ||
    !CANAQUIZ_POINTS_STEPS.includes(points) ||
    (!scored && points !== 0)
  ) {
    throw questionRefusal('points_invalid');
  }

  const limit = input.timeLimitSec;
  if (limit !== null && limit !== undefined) {
    if (
      kind === 'slide' ||
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < CANAQUIZ_MIN_TIME_LIMIT_SEC ||
      limit > CANAQUIZ_MAX_TIME_LIMIT_SEC
    ) {
      throw questionRefusal('time_limit_invalid');
    }
  }
  const timeLimitSec = typeof limit === 'number' ? limit : null;

  if (!isRecord(input.config)) throw questionRefusal('config_invalid');
  const config = input.config;
  let normalised: Record<string, unknown>;
  switch (kind as CanaquizKind) {
    case 'multiple_choice': {
      const answers = choicesOf(config, true);
      const correct = answers.filter((a) => a.correct).length;
      if (correct === 0) throw questionRefusal('no_correct');
      if (config.multi === false && correct > 1) throw questionRefusal('one_correct_only');
      normalised = { multi: config.multi, answers };
      break;
    }
    case 'poll':
      normalised = { multi: config.multi, answers: choicesOf(config, false) };
      break;
    case 'true_false':
      if (typeof config.correct !== 'boolean') throw questionRefusal('config_invalid');
      normalised = { correct: config.correct };
      break;
    case 'typed_answer': {
      const accepted = Array.isArray(config.accepted) ? (config.accepted as unknown[]) : null;
      if (!accepted) throw questionRefusal('config_invalid');
      if (accepted.length < 1 || accepted.length > CANAQUIZ_MAX_ACCEPTED_ANSWERS) {
        throw questionRefusal('accepted_count');
      }
      const texts = accepted.map((a) => {
        const text = textOf(a);
        if (
          !text ||
          text.length > CANAQUIZ_MAX_TYPED_ANSWER_LENGTH ||
          !normalizeTypedAnswer(text)
        ) {
          throw questionRefusal('accepted_text');
        }
        return text;
      });
      if (new Set(texts.map(normalizeTypedAnswer)).size !== texts.length) {
        throw questionRefusal('accepted_duplicate');
      }
      normalised = { accepted: texts };
      break;
    }
    case 'ordering': {
      // The items are stored in the CORRECT order; the players are shown them shuffled
      // (`canaquiz-ordering.ts`).
      if (!Array.isArray(config.items)) throw questionRefusal('config_invalid');
      const items = config.items as unknown[];
      if (items.length < CANAQUIZ_MIN_ORDER_ITEMS || items.length > CANAQUIZ_MAX_ORDER_ITEMS) {
        throw questionRefusal('items_count');
      }
      const texts = items.map((it) => {
        const text = textOf(it);
        if (!text || text.length > CANAQUIZ_MAX_ANSWER_TEXT_LENGTH) {
          throw questionRefusal('choice_text');
        }
        return text;
      });
      // Two alike items could not be told apart on a phone, so which one goes first would be a coin toss.
      if (new Set(texts.map((t) => t.toLowerCase())).size !== texts.length) {
        throw questionRefusal('items_duplicate');
      }
      normalised = { items: texts };
      break;
    }
    case 'slider': {
      // Whole numbers only: a phone's thumb steps by one and a float answer is never compared.
      const { min, max, correct, margin } = config;
      if (![min, max, correct, margin].every((v) => Number.isInteger(v))) {
        throw questionRefusal('config_invalid');
      }
      const lo = min as number;
      const hi = max as number;
      if (hi <= lo || hi - lo > CANAQUIZ_MAX_SLIDER_SPAN) throw questionRefusal('slider_range');
      if ((correct as number) < lo || (correct as number) > hi) {
        throw questionRefusal('slider_correct');
      }
      if ((margin as number) < 0 || (margin as number) > hi - lo) {
        throw questionRefusal('slider_margin');
      }
      normalised = { min: lo, max: hi, correct, margin };
      break;
    }
    case 'pin': {
      // The correct area is a circle: centre and radius as shares of the image (the radius of its
      // WIDTH), and `ratio` (height over width) so the server can measure a distance without the
      // picture. The image is the base of the question, so it is mandatory.
      const { cx, cy, r, ratio } = config;
      if (![cx, cy, r, ratio].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw questionRefusal('config_invalid');
      }
      if (
        (cx as number) < 0 ||
        (cx as number) > 1 ||
        (cy as number) < 0 ||
        (cy as number) > 1 ||
        (r as number) < CANAQUIZ_MIN_PIN_RADIUS ||
        (r as number) > 1 ||
        (ratio as number) < CANAQUIZ_MIN_PIN_RATIO ||
        (ratio as number) > CANAQUIZ_MAX_PIN_RATIO
      ) {
        throw questionRefusal('pin_area');
      }
      if (canaquizImageId(config.imageUrl) === null) throw questionRefusal('pin_image');
      normalised = { cx, cy, r, ratio };
      break;
    }
    case 'drop_pin':
      // Everyone pins the image, so the image is the question and is mandatory.
      if (canaquizImageId(config.imageUrl) === null) throw questionRefusal('pin_image');
      normalised = {};
      break;
    case 'scale': {
      // A scale runs from 0 or 1 up to at most 10; an NPS scale is exactly 0 to 10. The labels
      // under the two ends are optional.
      const { min, max } = config;
      if (!Number.isInteger(min) || !Number.isInteger(max)) throw questionRefusal('config_invalid');
      const lo = min as number;
      const hi = max as number;
      const nps = config.nps === true;
      if (
        (lo !== 0 && lo !== 1) ||
        hi - lo < CANAQUIZ_MIN_SCALE_SPAN ||
        hi > CANAQUIZ_MAX_SCALE_TOP ||
        (nps && (lo !== 0 || hi !== 10))
      ) {
        throw questionRefusal('scale_range');
      }
      const labels = [config.minLabel ?? '', config.maxLabel ?? ''].map((l) => textOf(l));
      if (labels.some((l) => l === null || l.length > CANAQUIZ_MAX_SCALE_LABEL_LENGTH)) {
        throw questionRefusal('scale_label');
      }
      normalised = { min: lo, max: hi, minLabel: labels[0], maxLabel: labels[1], nps };
      break;
    }
    case 'open_answer':
    case 'word_cloud':
    case 'brainstorm':
      // Nothing to configure: the prompt is the question and the players type a word (a cloud and an open answer have no key).
      normalised = {};
      break;
    case 'slide': {
      const body = config.body === undefined ? '' : textOf(config.body);
      if (body === null || body.length > CANAQUIZ_MAX_SLIDE_BODY_LENGTH) {
        throw questionRefusal('slide_body');
      }
      normalised = { body };
      break;
    }
  }
  Object.assign(normalised, imageOf(config));
  return { kind: kind as CanaquizKind, prompt, points, timeLimitSec, config: normalised };
}

/**
 * Judges the optional image of a question (any kind): `imageUrl` must be the public route of a media
 * id, `imageAlt` an optional short text alternative. Only SHAPE is judged here; whose image it is
 * is the save's claim (`canaquiz-images.service.ts`). Checked after the kind's own rules.
 */
function imageOf(config: Record<string, unknown>): { imageUrl?: string; imageAlt?: string } {
  const url = config.imageUrl;
  if (url === undefined || url === null || url === '') return {};
  if (canaquizImageId(url) === null) throw questionRefusal('image_invalid');
  const alt =
    config.imageAlt === undefined || config.imageAlt === null ? '' : textOf(config.imageAlt);
  if (alt === null || alt.length > CANAQUIZ_MAX_IMAGE_ALT_LENGTH) {
    throw questionRefusal('image_alt_too_long');
  }
  return { imageUrl: url as string, ...(alt ? { imageAlt: alt } : {}) };
}

/**
 * Judges a quiz's whole question list: at most {@link CANAQUIZ_MAX_QUESTIONS}, each valid. The
 * refusal names the question's position (`index`, 0-based) so the editor can scroll to it. Every
 * refusal is logged with what broke, never with the question's text.
 */
export function validateQuestions(inputs: unknown): ValidQuestion[] {
  if (!Array.isArray(inputs)) throw questionRefusal('questions_not_list');
  if (inputs.length > CANAQUIZ_MAX_QUESTIONS) {
    logger.log(`[CANAQUIZ] save refused: ${inputs.length} questions`);
    throw questionRefusal('too_many_questions');
  }
  return inputs.map((q, index) => {
    try {
      return validateQuestion(isRecord(q) ? q : {});
    } catch (err) {
      if (err instanceof BadRequestException) {
        const body = err.getResponse() as { reason: CanaquizReason };
        logger.log(`[CANAQUIZ] save refused: question ${index + 1} breaks ${body.reason}`);
        throw questionRefusal(body.reason, index);
      }
      throw err;
    }
  });
}
