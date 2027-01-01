import {
  KINDS,
  MAX_ACCEPTED_ANSWERS,
  MAX_ANSWER_TEXT_LENGTH,
  MAX_CHOICES,
  MAX_IMAGE_ALT_LENGTH,
  MAX_ORDER_ITEMS,
  MAX_PIN_RATIO,
  MAX_PROMPT_LENGTH,
  MAX_SCALE_LABEL_LENGTH,
  MAX_SCALE_TOP,
  MAX_SLIDER_SPAN,
  MAX_SLIDE_BODY_LENGTH,
  MAX_TIME_LIMIT_SEC,
  MAX_TYPED_ANSWER_LENGTH,
  MIN_CHOICES,
  MIN_PIN_RADIUS,
  MIN_PIN_RATIO,
  MIN_ORDER_ITEMS,
  MIN_TIME_LIMIT_SEC,
  POINTS_STEPS,
  SCORED_KINDS,
  type QuestionKind,
  type QuizReason,
  MIN_SCALE_SPAN,
} from './limits';

/**
 * How a typed answer is compared: case, repeated spaces and punctuation are ignored, accents stay
 * significant. The server's `normalizeTypedAnswer` is the same function and the contract cases hold
 * them equal; the editor uses it to catch a repeated accepted answer before the save.
 */
export function normalizeTypedAnswer(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s/g, ' ')
    .replace(/[\p{Cf}\p{Cc}\p{P}\p{S}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const textOf = (v: unknown): string | null => (typeof v === 'string' ? v.trim() : null);

/** The reason a choice list breaks the rules, or null. */
function choicesReason(config: Record<string, unknown>, withCorrect: boolean): QuizReason | null {
  if (typeof config.multi !== 'boolean' || !Array.isArray(config.answers)) return 'config_invalid';
  const answers = config.answers as unknown[];
  if (answers.length < MIN_CHOICES || answers.length > MAX_CHOICES) return 'choices_count';
  for (const a of answers) {
    const text = isRecord(a) ? textOf(a.text) : null;
    if (!text || text.length > MAX_ANSWER_TEXT_LENGTH) return 'choice_text';
    // An answer carries at most one image, its text being the alternative (owner, 2026-12-29).
    const url = isRecord(a) ? a.imageUrl : undefined;
    if (url !== undefined && url !== null && (typeof url !== 'string' || !IMAGE_URL_RE.test(url))) {
      return 'image_invalid';
    }
  }
  if (withCorrect) {
    const correct = answers.filter((a) => isRecord(a) && a.correct === true).length;
    if (correct === 0) return 'no_correct';
    if (config.multi === false && correct > 1) return 'one_correct_only';
  }
  return null;
}

/**
 * The first rule a question breaks, or null when the server would accept it. The SAME order as the
 * server's `validateQuestion` (`libs/contracts/canaquiz-question.cases.json` runs both), so the
 * editor shows what the save would refuse, without a round trip.
 */
export function questionReason(input: {
  kind?: unknown;
  prompt?: unknown;
  points?: unknown;
  timeLimitSec?: unknown;
  config?: unknown;
}): QuizReason | null {
  const kind = input.kind;
  if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) {
    return 'kind_unknown';
  }
  const prompt = textOf(input.prompt);
  if (!prompt) return 'prompt_required';
  if (prompt.length > MAX_PROMPT_LENGTH) return 'prompt_too_long';

  const scored = (SCORED_KINDS as readonly string[]).includes(kind);
  const points = input.points;
  if (typeof points !== 'number' || !POINTS_STEPS.includes(points) || (!scored && points !== 0)) {
    return 'points_invalid';
  }
  const limit = input.timeLimitSec;
  if (limit !== null && limit !== undefined) {
    if (
      kind === 'slide' ||
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < MIN_TIME_LIMIT_SEC ||
      limit > MAX_TIME_LIMIT_SEC
    ) {
      return 'time_limit_invalid';
    }
  }
  if (!isRecord(input.config)) return 'config_invalid';
  return configReason(kind as QuestionKind, input.config) ?? imageReason(input.config);
}

/** The first rule the image of a question breaks (any kind), or null: shape and alt length only. */
function imageReason(config: Record<string, unknown>): QuizReason | null {
  const url = config.imageUrl;
  if (url === undefined || url === null || url === '') return null;
  if (typeof url !== 'string' || !IMAGE_URL_RE.test(url)) return 'image_invalid';
  const alt =
    config.imageAlt === undefined || config.imageAlt === null ? '' : textOf(config.imageAlt);
  return alt === null || alt.length > MAX_IMAGE_ALT_LENGTH ? 'image_alt_too_long' : null;
}

/** The one shape an image URL may take (the server's `CANAQUIZ_IMAGE_URL_RE`). */
const IMAGE_URL_RE =
  /^\/api\/media\/public\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The rules of the kind's own config. */
function configReason(kind: QuestionKind, config: Record<string, unknown>): QuizReason | null {
  switch (kind) {
    case 'multiple_choice':
      return choicesReason(config, true);
    case 'poll':
      return choicesReason(config, false);
    case 'true_false':
      return typeof config.correct === 'boolean' ? null : 'config_invalid';
    case 'typed_answer': {
      if (!Array.isArray(config.accepted)) return 'config_invalid';
      const accepted = config.accepted as unknown[];
      if (accepted.length < 1 || accepted.length > MAX_ACCEPTED_ANSWERS) return 'accepted_count';
      const texts: string[] = [];
      for (const a of accepted) {
        const text = textOf(a);
        if (!text || text.length > MAX_TYPED_ANSWER_LENGTH || !normalizeTypedAnswer(text)) {
          return 'accepted_text';
        }
        texts.push(text);
      }
      return new Set(texts.map(normalizeTypedAnswer)).size === texts.length
        ? null
        : 'accepted_duplicate';
    }
    case 'ordering': {
      if (!Array.isArray(config.items)) return 'config_invalid';
      const items = config.items as unknown[];
      if (items.length < MIN_ORDER_ITEMS || items.length > MAX_ORDER_ITEMS) return 'items_count';
      const texts: string[] = [];
      for (const it of items) {
        const text = textOf(it);
        if (!text || text.length > MAX_ANSWER_TEXT_LENGTH) return 'choice_text';
        texts.push(text.toLowerCase());
      }
      return new Set(texts).size === texts.length ? null : 'items_duplicate';
    }
    case 'slider': {
      const { min, max, correct, margin } = config;
      if (![min, max, correct, margin].every((v) => Number.isInteger(v))) return 'config_invalid';
      const lo = min as number;
      const hi = max as number;
      if (hi <= lo || hi - lo > MAX_SLIDER_SPAN) return 'slider_range';
      if ((correct as number) < lo || (correct as number) > hi) return 'slider_correct';
      return (margin as number) < 0 || (margin as number) > hi - lo ? 'slider_margin' : null;
    }
    case 'pin': {
      const { cx, cy, r, ratio } = config;
      if (![cx, cy, r, ratio].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        return 'config_invalid';
      }
      if (
        (cx as number) < 0 ||
        (cx as number) > 1 ||
        (cy as number) < 0 ||
        (cy as number) > 1 ||
        (r as number) < MIN_PIN_RADIUS ||
        (r as number) > 1 ||
        (ratio as number) < MIN_PIN_RATIO ||
        (ratio as number) > MAX_PIN_RATIO
      ) {
        return 'pin_area';
      }
      return typeof config.imageUrl === 'string' && IMAGE_URL_RE.test(config.imageUrl)
        ? null
        : 'pin_image';
    }
    case 'drop_pin':
      return typeof config.imageUrl === 'string' && IMAGE_URL_RE.test(config.imageUrl)
        ? null
        : 'pin_image';
    case 'scale': {
      const { min, max } = config;
      if (!Number.isInteger(min) || !Number.isInteger(max)) return 'config_invalid';
      const lo = min as number;
      const hi = max as number;
      if (
        (lo !== 0 && lo !== 1) ||
        hi - lo < MIN_SCALE_SPAN ||
        hi > MAX_SCALE_TOP ||
        (config.nps === true && (lo !== 0 || hi !== 10))
      ) {
        return 'scale_range';
      }
      const labels = [config.minLabel ?? '', config.maxLabel ?? ''].map(textOf);
      return labels.some((l) => l === null || l.length > MAX_SCALE_LABEL_LENGTH)
        ? 'scale_label'
        : null;
    }
    case 'open_answer':
    case 'word_cloud':
    case 'brainstorm':
      return null;
    case 'slide': {
      const body = config.body === undefined ? '' : textOf(config.body);
      return body === null || body.length > MAX_SLIDE_BODY_LENGTH ? 'slide_body' : null;
    }
  }
}
