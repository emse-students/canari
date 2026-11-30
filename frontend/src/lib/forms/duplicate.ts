import { m } from '$lib/paraglide/messages';
import { refusalCode, refusalStatus } from '$lib/utils/apiRefusal';
import { SocialApiError } from '$lib/associations/api';
import { formCodeMessage } from './answerBounds';
import { draftRefusalMessage } from './publish';

/** The 503 refusing a duplicate whose question images could not all be copied (nothing is created). */
export const FORM_DUPLICATE_IMAGE_COPY_FAILED = 'FORM_DUPLICATE_IMAGE_COPY_FAILED';

/** The 422 refusing a duplicate because a question's image is gone, not an image or too large. */
export const FORM_DUPLICATE_IMAGE_UNAVAILABLE = 'FORM_DUPLICATE_IMAGE_UNAVAILABLE';

/** The longest title a form takes (the server's `MaxLength`). */
const TITLE_MAX_LENGTH = 255;

/**
 * The title of a form's copy: the original's plus "(copie)" / "(copy)" in the reader's language
 * (the server cannot know it, so the client writes the title). The original is shortened rather
 * than the copy refused when the suffix would pass the longest title.
 */
export function duplicateTitle(title: string): string {
  // Whole characters only: a cut inside a surrogate pair would leave half an emoji.
  const chars = Array.from(title);
  let full = m.form_duplicate_title({ title });
  while (full.length > TITLE_MAX_LENGTH && chars.length > 0) {
    chars.pop();
    full = m.form_duplicate_title({ title: chars.join('') });
  }
  return full;
}

/**
 * The sentence for a refused duplicate: its own coded refusals, then the ones a save can raise (the
 * original is re-judged as a save judges it), then the reason in plain words for a 403.
 */
export function duplicateRefusalMessage(
  error: unknown,
  items: readonly { id?: string; label?: string }[] = []
): string {
  const code = refusalCode(error);
  if (code === FORM_DUPLICATE_IMAGE_COPY_FAILED) return m.form_duplicate_error_image();
  if (code === FORM_DUPLICATE_IMAGE_UNAVAILABLE) {
    // The server names the question by its id in the original; its label is read from the form listed.
    const itemId = error instanceof SocialApiError ? error.itemId : null;
    const label = items.find((i) => i.id === itemId)?.label;
    return label
      ? m.form_duplicate_error_image_unavailable({ question: label })
      : m.form_duplicate_error_image_unavailable_unnamed();
  }
  const coded = draftRefusalMessage(code) ?? formCodeMessage(code);
  if (coded) return coded;
  return refusalStatus(error) === 403
    ? m.form_duplicate_error_forbidden()
    : m.form_duplicate_error();
}
