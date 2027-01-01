/**
 * The bounds and typed codes of CanaQuiz authoring. Equal to `libs/contracts/canaquiz-limits.json`,
 * which `canaquiz.constants.spec.ts` reads, and mirrored by `frontend/src/lib/canaquiz/limits.ts`
 * (whose test reads the same file): the editor announces a bound before anyone saves, the server
 * enforces it, and the two cannot drift.
 */

/** Most questions one quiz holds. */
export const CANAQUIZ_MAX_QUESTIONS = 100;
export const CANAQUIZ_MAX_TITLE_LENGTH = 120;
export const CANAQUIZ_MAX_DESCRIPTION_LENGTH = 500;
export const CANAQUIZ_MAX_PROMPT_LENGTH = 300;
export const CANAQUIZ_MAX_ANSWER_TEXT_LENGTH = 100;
export const CANAQUIZ_MIN_CHOICES = 2;
export const CANAQUIZ_MAX_CHOICES = 6;
export const CANAQUIZ_MAX_ACCEPTED_ANSWERS = 4;
export const CANAQUIZ_MAX_TYPED_ANSWER_LENGTH = 20;
/** The longest open answer a player sends (counted in code points). */
export const CANAQUIZ_MAX_OPEN_ANSWER_LENGTH = 250;
/** The longest label under either end of a scale. */
export const CANAQUIZ_MAX_SCALE_LABEL_LENGTH = 30;
/** The highest value a scale offers (its lowest is 0 or 1): a row of 11 taps is the most a phone fits. */
export const CANAQUIZ_MAX_SCALE_TOP = 10;
/** A scale needs at least three points, so there is a middle to choose. */
export const CANAQUIZ_MIN_SCALE_SPAN = 2;
export const CANAQUIZ_MIN_ORDER_ITEMS = 3;
export const CANAQUIZ_MAX_ORDER_ITEMS = 4;
/** The widest a slider may be (`max - min`): a thumb on a phone cannot place more precisely than that. */
export const CANAQUIZ_MAX_SLIDER_SPAN = 1000;
export const CANAQUIZ_MAX_SLIDE_BODY_LENGTH = 500;
/** The longest text alternative a question's image takes. */
export const CANAQUIZ_MAX_IMAGE_ALT_LENGTH = 300;
export const CANAQUIZ_MIN_TIME_LIMIT_SEC = 5;
export const CANAQUIZ_MAX_TIME_LIMIT_SEC = 120;
export const CANAQUIZ_DEFAULT_TIME_LIMIT_SEC = 20;

/** What a scored question may be worth, chosen by its creator. */
export const CANAQUIZ_POINTS_STEPS: readonly number[] = [0, 1000, 2000];

/** The kinds built so far. The column is a plain varchar: this list and the server validator are the only gate. */
export const CANAQUIZ_SCORED_KINDS = [
  'multiple_choice',
  'true_false',
  'typed_answer',
  'ordering',
  'slider',
  'pin',
] as const;
export const CANAQUIZ_UNSCORED_KINDS = [
  'poll',
  'word_cloud',
  'open_answer',
  'scale',
  'drop_pin',
  'brainstorm',
  'slide',
] as const;
export const CANAQUIZ_KINDS = [...CANAQUIZ_SCORED_KINDS, ...CANAQUIZ_UNSCORED_KINDS] as const;
export type CanaquizKind = (typeof CANAQUIZ_KINDS)[number];

/** The typed codes a refusal carries; the client words them, never the server. */
export const CANAQUIZ_INVALID = 'CANAQUIZ_INVALID';
export const CANAQUIZ_ASSOCIATION_NOT_YOURS = 'CANAQUIZ_ASSOCIATION_NOT_YOURS';
export const CANAQUIZ_REWRITE_OWNER_ONLY = 'CANAQUIZ_REWRITE_OWNER_ONLY';
export const CANAQUIZ_REVISION_CONFLICT = 'CANAQUIZ_REVISION_CONFLICT';
/** A save cited an image that is not this quiz's, or not the caller's fresh upload. */
export const CANAQUIZ_IMAGE_NOT_YOURS = 'CANAQUIZ_IMAGE_NOT_YOURS';

/** Why a question is refused (`reason` beside `CANAQUIZ_INVALID`); the list of the contract. */
export const CANAQUIZ_REASONS = [
  'too_many_questions',
  'kind_unknown',
  'prompt_required',
  'prompt_too_long',
  'points_invalid',
  'time_limit_invalid',
  'choices_count',
  'choice_text',
  'no_correct',
  'one_correct_only',
  'accepted_count',
  'accepted_text',
  'accepted_duplicate',
  'items_count',
  'items_duplicate',
  'slider_range',
  'slider_correct',
  'slider_margin',
  'pin_image',
  'pin_area',
  'scale_range',
  'scale_label',
  'slide_body',
  'image_invalid',
  'image_alt_too_long',
  'config_invalid',
  'title_required',
  'title_too_long',
  'description_too_long',
  'default_time_invalid',
  'questions_not_list',
] as const;
export type CanaquizReason = (typeof CANAQUIZ_REASONS)[number];

/** A pin question's circle: its radius is a share of the image width, never below this (a tap cannot be finer). */
export const CANAQUIZ_MIN_PIN_RADIUS = 0.01;
/** The proportion (height over width) an image may have for a pin question: wider or taller is refused. */
export const CANAQUIZ_MIN_PIN_RATIO = 0.1;
export const CANAQUIZ_MAX_PIN_RATIO = 10;
