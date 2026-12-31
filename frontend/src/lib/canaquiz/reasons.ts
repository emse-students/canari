import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import {
  CANAQUIZ_ASSOCIATION_NOT_YOURS,
  CANAQUIZ_IMAGE_NOT_YOURS,
  CANAQUIZ_REVISION_CONFLICT,
  CANAQUIZ_REWRITE_OWNER_ONLY,
  type QuizReason,
} from './limits';

/** The sentence of each refusal reason, in the user's language (the screen words it, never the server). */
export const REASON_MESSAGES: Record<QuizReason, () => string> = {
  too_many_questions: () => m.canaquiz_reason_too_many_questions(),
  kind_unknown: () => m.canaquiz_reason_kind_unknown(),
  prompt_required: () => m.canaquiz_reason_prompt_required(),
  prompt_too_long: () => m.canaquiz_reason_prompt_too_long(),
  points_invalid: () => m.canaquiz_reason_points_invalid(),
  time_limit_invalid: () => m.canaquiz_reason_time_limit_invalid(),
  choices_count: () => m.canaquiz_reason_choices_count(),
  choice_text: () => m.canaquiz_reason_choice_text(),
  no_correct: () => m.canaquiz_reason_no_correct(),
  one_correct_only: () => m.canaquiz_reason_one_correct_only(),
  accepted_count: () => m.canaquiz_reason_accepted_count(),
  accepted_text: () => m.canaquiz_reason_accepted_text(),
  accepted_duplicate: () => m.canaquiz_reason_accepted_duplicate(),
  items_count: () => m.canaquiz_reason_items_count(),
  items_duplicate: () => m.canaquiz_reason_items_duplicate(),
  slider_range: () => m.canaquiz_reason_slider_range(),
  slider_correct: () => m.canaquiz_reason_slider_correct(),
  slider_margin: () => m.canaquiz_reason_slider_margin(),
  pin_image: () => m.canaquiz_reason_pin_image(),
  pin_area: () => m.canaquiz_reason_pin_area(),
  scale_range: () => m.canaquiz_reason_scale_range(),
  scale_label: () => m.canaquiz_reason_scale_label(),
  slide_body: () => m.canaquiz_reason_slide_body(),
  image_invalid: () => m.canaquiz_reason_image_invalid(),
  image_alt_too_long: () => m.canaquiz_reason_image_alt_too_long(),
  config_invalid: () => m.canaquiz_reason_config_invalid(),
  title_required: () => m.canaquiz_reason_title_required(),
  title_too_long: () => m.canaquiz_reason_title_too_long(),
  description_too_long: () => m.canaquiz_reason_description_too_long(),
  default_time_invalid: () => m.canaquiz_reason_default_time_invalid(),
  questions_not_list: () => m.canaquiz_reason_config_invalid(),
};

/**
 * The sentence for a refused save: by `code` for the refusals of the whole (not yours, owner only,
 * stale revision), by `reason` for a rule a question or the title broke, and one generic line for
 * everything else (a transport failure included, which says nothing about the quiz).
 */
export function saveFailureMessage(err: unknown): string {
  if (err instanceof ApiRefusalError) {
    if (err.code === CANAQUIZ_REVISION_CONFLICT) return m.canaquiz_error_conflict();
    if (err.code === CANAQUIZ_ASSOCIATION_NOT_YOURS) return m.canaquiz_error_association();
    if (err.code === CANAQUIZ_IMAGE_NOT_YOURS) return m.canaquiz_error_image_not_yours();
    if (err.code === CANAQUIZ_REWRITE_OWNER_ONLY) return m.canaquiz_error_owner_only();
    const reason = err.reason as QuizReason | null;
    if (reason && reason in REASON_MESSAGES) return REASON_MESSAGES[reason]();
  }
  return m.canaquiz_error_save();
}
