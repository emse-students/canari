import { m } from '$lib/paraglide/messages';
import { refusalCode, refusalStatus } from '$lib/utils/apiRefusal';
import { formCodeMessage } from './answerBounds';
import { draftRefusalMessage } from './publish';

/** The 503 refusing a duplicate whose question images could not all be copied (nothing is created). */
export const FORM_DUPLICATE_IMAGE_COPY_FAILED = 'FORM_DUPLICATE_IMAGE_COPY_FAILED';

/** The longest title a form takes (the server's `MaxLength`). */
const TITLE_MAX_LENGTH = 255;

/**
 * The title of a form's copy: the original's plus "(copie)" / "(copy)" in the reader's language
 * (the server cannot know it, so the client writes the title). The original is shortened rather
 * than the copy refused when the suffix would pass the longest title.
 */
export function duplicateTitle(title: string): string {
  const full = m.form_duplicate_title({ title });
  const excess = full.length - TITLE_MAX_LENGTH;
  return excess > 0
    ? m.form_duplicate_title({ title: title.slice(0, title.length - excess) })
    : full;
}

/**
 * The sentence for a refused duplicate: its own coded refusals, then the ones a save can raise (the
 * original is re-judged as a save judges it), then the reason in plain words for a 403.
 */
export function duplicateRefusalMessage(error: unknown): string {
  const code = refusalCode(error);
  if (code === FORM_DUPLICATE_IMAGE_COPY_FAILED) return m.form_duplicate_error_image();
  const coded = draftRefusalMessage(code) ?? formCodeMessage(code);
  if (coded) return coded;
  return refusalStatus(error) === 403
    ? m.form_duplicate_error_forbidden()
    : m.form_duplicate_error();
}
