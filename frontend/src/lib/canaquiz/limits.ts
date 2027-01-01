/**
 * The bounds of a CanaQuiz quiz, equal to `libs/contracts/canaquiz-limits.json` - the server reads
 * the same file (`canaquiz.constants.ts`), and `canaquiz.test.ts` fails on any drift.
 */
export const MAX_QUESTIONS = 100;
export const MAX_TITLE_LENGTH = 120;
export const MAX_DESCRIPTION_LENGTH = 500;
export const MAX_PROMPT_LENGTH = 300;
export const MAX_ANSWER_TEXT_LENGTH = 100;
export const MIN_CHOICES = 2;
export const MAX_CHOICES = 6;
export const MAX_ACCEPTED_ANSWERS = 4;
export const MAX_TYPED_ANSWER_LENGTH = 20;
export const MAX_OPEN_ANSWER_LENGTH = 250;
export const MAX_SCALE_LABEL_LENGTH = 30;
export const MAX_SCALE_TOP = 10;
export const MIN_SCALE_SPAN = 2;
export const MIN_ORDER_ITEMS = 3;
export const MAX_ORDER_ITEMS = 4;
export const MAX_SLIDER_SPAN = 1000;
export const MAX_SLIDE_BODY_LENGTH = 500;
export const MAX_IMAGE_ALT_LENGTH = 300;
export const MIN_TIME_LIMIT_SEC = 5;
export const MAX_TIME_LIMIT_SEC = 120;
export const DEFAULT_TIME_LIMIT_SEC = 20;
export const POINTS_STEPS: readonly number[] = [0, 1000, 2000];

export const SCORED_KINDS = [
  'multiple_choice',
  'true_false',
  'typed_answer',
  'ordering',
  'slider',
  'pin',
] as const;
export const UNSCORED_KINDS = [
  'poll',
  'word_cloud',
  'open_answer',
  'scale',
  'drop_pin',
  'brainstorm',
  'slide',
] as const;
export const KINDS = [...SCORED_KINDS, ...UNSCORED_KINDS] as const;
export type QuestionKind = (typeof KINDS)[number];

/** The `code` of a refusal the server words as a whole (beside a question's `reason`). */
export const CANAQUIZ_ASSOCIATION_NOT_YOURS = 'CANAQUIZ_ASSOCIATION_NOT_YOURS';
export const CANAQUIZ_REWRITE_OWNER_ONLY = 'CANAQUIZ_REWRITE_OWNER_ONLY';
export const CANAQUIZ_REVISION_CONFLICT = 'CANAQUIZ_REVISION_CONFLICT';
export const CANAQUIZ_IMAGE_NOT_YOURS = 'CANAQUIZ_IMAGE_NOT_YOURS';
export const CANAQUIZ_BAD_STATE = 'CANAQUIZ_BAD_STATE';
export const CANAQUIZ_INVALID = 'CANAQUIZ_INVALID';

/** Every `reason` a CanaQuiz refusal can carry; each one has a sentence (`reasons.ts`). */
export const REASONS = [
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
export type QuizReason = (typeof REASONS)[number];

/** A pin question's circle: the radius is a share of the image width, never below this. */
export const MIN_PIN_RADIUS = 0.01;
/** The proportion (height over width) an image may have for a pin question. */
export const MIN_PIN_RATIO = 0.1;
export const MAX_PIN_RATIO = 10;
