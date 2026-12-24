import { m } from '$lib/paraglide/messages';
import { providerRefusalMessage } from '$lib/associations/paymentRefusal';
import { describeApiRefusal, refusalCode, refusalStatus } from '$lib/utils/apiRefusal';
import { productGridDefinitionMessage } from './productGridEditor';
import { productGridRefusalMessage } from './productGridFill';
import {
  FORM_CLOSE_BEFORE_OPEN,
  FORM_CLOSE_NOT_OPEN_YET,
  FORM_CLOSING_DATE_NOT_OPEN,
  FORM_CLOSING_DATE_PAST,
} from './formWindow';
import { formBlockProblem, isFormBlock } from './formBlocks';
import { OPTION_FULL } from './optionQuota';

/**
 * THE BOUNDS OF A FORM AND OF AN ANSWER, AND THE SENTENCE FOR EACH CODED REFUSAL OF A FORM.
 *
 * Equal to `libs/contracts/form-answers.json`, which `answerBounds.test.ts` reads, and mirrored by
 * social-service's `forms/answer-bounds.ts`, whose spec reads the same file - the two cannot
 * drift. The page announces a bound before anyone sends (the textarea's `maxlength` and counter)
 * and words a refusal from its CODE: the server's sentence is English and for the log, and a
 * French reader met it verbatim on the fill page until 2026-11-06 (D6 of the forms audit).
 */

/** The questions one form may hold, and so the keys one answer may carry. */
export const FORM_MAX_QUESTIONS = 100;
/** The characters of one text answer - the textarea's `maxlength` and the counter's bound. */
export const ANSWER_MAX_TEXT_LENGTH = 2000;
/** The options one multi-select answer may tick. */
export const ANSWER_MAX_SELECTIONS = 50;
/** The rows one grid may declare. */
export const GRID_MAX_ROWS = 50;
/** The characters of a guest's last or first name, when a public form asks (`guestIdentity.ts`). */
export const GUEST_NAME_MAX_LENGTH = 100;
/** The characters of a guest's e-mail, when a public form asks. */
export const GUEST_EMAIL_MAX_LENGTH = 254;

export const FORM_NOT_OPEN_YET = 'FORM_NOT_OPEN_YET';
export const FORM_CLOSED = 'FORM_CLOSED';
export const FORM_FULL = 'FORM_FULL';
export const FORM_ANSWER_MISSING = 'FORM_ANSWER_MISSING';
export const FORM_ANSWER_TOO_LONG = 'FORM_ANSWER_TOO_LONG';
export const FORM_ANSWER_TOO_MANY_SELECTIONS = 'FORM_ANSWER_TOO_MANY_SELECTIONS';
export const FORM_ANSWER_NOT_AN_OPTION = 'FORM_ANSWER_NOT_AN_OPTION';
/**
 * A short answer does not fit its question's format (the page words it from its `problem`,
 * `answerFormat.ts`).
 *
 * @public Read through the namespace import of `answerBounds.test.ts` (`bounds[code]`), which knip
 * cannot follow (docs/wiki/dead-code.md).
 */
export const FORM_ANSWER_FORMAT_INVALID = 'FORM_ANSWER_FORMAT_INVALID';
/**
 * A number question's minimum is above its maximum, refused at save.
 *
 * @public Read through the namespace import of `answerBounds.test.ts`, like its siblings.
 */
export const FORM_FORMAT_RANGE_INVALID = 'FORM_FORMAT_RANGE_INVALID';
export const FORM_GRID_ANSWER_INVALID = 'FORM_GRID_ANSWER_INVALID';
export const FORM_COMBINATION_UNAVAILABLE = 'FORM_COMBINATION_UNAVAILABLE';
export const FORM_SIGN_IN_REQUIRED = 'FORM_SIGN_IN_REQUIRED';
export const FORM_FILE_NEEDS_ACCOUNT = 'FORM_FILE_NEEDS_ACCOUNT';
export const FORM_GRID_DUPLICATE_LABEL = 'FORM_GRID_DUPLICATE_LABEL';
export const FORM_GRID_TOO_MANY_ROWS = 'FORM_GRID_TOO_MANY_ROWS';
export const FORM_TOO_MANY_QUESTIONS = 'FORM_TOO_MANY_QUESTIONS';
export const FORM_GUEST_IDENTITY_MISSING = 'FORM_GUEST_IDENTITY_MISSING';
export const FORM_GUEST_IDENTITY_NOT_ASKED = 'FORM_GUEST_IDENTITY_NOT_ASKED';
/**
 * What the form joins from the account changed since the page was read: the page reloads the form,
 * keeps the answer, and the member reads the new notice before sending again.
 */
export const FORM_RESPONDENT_FIELDS_CHANGED = 'FORM_RESPONDENT_FIELDS_CHANGED';
/** A price grid splits a multiple-choice question into several groups (refused at save). */
export const FORM_GRID_MULTIPLE_CHOICE_SPLIT = 'FORM_GRID_MULTIPLE_CHOICE_SPLIT';
/**
 * The form does not let its answers be changed (the switch is off, or it is anonymous).
 * @public Read through the namespace import by answerBounds.test.ts (contract codes).
 */
export const FORM_ANSWER_EDIT_OFF = 'FORM_ANSWER_EDIT_OFF';
/**
 * An edit changed a question that touches the price; `itemId` names it.
 * @public Read through the namespace import by answerBounds.test.ts (contract codes).
 */
export const FORM_ANSWER_LOCKED = 'FORM_ANSWER_LOCKED';
/**
 * The answer was cancelled or has expired: nothing left to change.
 * @public Read through the namespace import by answerBounds.test.ts (contract codes).
 */
export const FORM_ANSWER_NOT_EDITABLE = 'FORM_ANSWER_NOT_EDITABLE';
/**
 * No answer of the reader's under this id.
 * @public Read through the namespace import by answerBounds.test.ts (contract codes).
 */
export const FORM_ANSWER_NOT_FOUND = 'FORM_ANSWER_NOT_FOUND';
/**
 * A manager deleted an answer whose payment was received: refund or cancel it instead.
 * @public Read through the namespace import by answerBounds.test.ts (contract codes).
 */
export const FORM_ANSWER_PAID = 'FORM_ANSWER_PAID';
/**
 * A text or image block is empty or carries a question's setting, or a question depends on a block
 * (refused at save, `itemId` names the item; `formBlocks.ts`).
 * @public Read through the namespace import by answerBounds.test.ts (contract codes).
 */
export const FORM_BLOCK_INVALID = 'FORM_BLOCK_INVALID';

/**
 * An answer left or promoted from the waiting list no longer waits: promoted meanwhile, or removed
 * (`forms.service.ts`, `WAITLIST_ANSWER_NOT_WAITING`).
 */
const WAITLIST_ANSWER_NOT_WAITING = 'WAITLIST_ANSWER_NOT_WAITING';

/**
 * A promotion by hand refused: the answer would owe a payment the form no longer takes
 * (`forms.service.ts`, `WAITLIST_NO_PAYMENT_PATH`).
 */
const WAITLIST_NO_PAYMENT_PATH = 'WAITLIST_NO_PAYMENT_PATH';

/**
 * A promotion by hand refused: the person already paid over capacity and its option is full, so
 * nobody can be seated yet (`forms.service.ts`, `WAITLIST_PAID_TWIN_FULL`).
 */
const WAITLIST_PAID_TWIN_FULL = 'WAITLIST_PAID_TWIN_FULL';

/**
 * A promotion by hand refused: no place is left on the option the answer picked, and nothing was
 * paid (`forms.service.ts`, `WAITLIST_OPTION_FULL`).
 */
const WAITLIST_OPTION_FULL = 'WAITLIST_OPTION_FULL';

/**
 * The sentence for a form's CODED refusal, or `null` when the code is none of a form's (the
 * caller then tries the next mapper, and ends on its own generic line). Classified by the code,
 * never by the message.
 */
export function formCodeMessage(code: string | null, guest = false): string | null {
  switch (code) {
    case FORM_NOT_OPEN_YET:
      return m.form_refusal_not_open_yet();
    case FORM_CLOSED:
      return m.form_refusal_closed();
    case FORM_FULL:
      return m.form_refusal_full();
    case OPTION_FULL:
      return guest ? m.form_guest_option_full_refused() : m.form_option_full_refused();
    case FORM_CLOSE_BEFORE_OPEN:
      return m.form_closed_at_before_open();
    case FORM_CLOSE_NOT_OPEN_YET:
      return m.form_refusal_close_not_open_yet();
    case FORM_CLOSING_DATE_PAST:
      return m.form_refusal_closing_date_past();
    case FORM_CLOSING_DATE_NOT_OPEN:
      return m.form_refusal_closing_date_not_open();
    case FORM_ANSWER_MISSING:
      return guest ? m.form_guest_refusal_answer_missing() : m.form_refusal_answer_missing();
    case FORM_ANSWER_TOO_LONG:
      return guest
        ? m.form_guest_refusal_answer_too_long({ max: ANSWER_MAX_TEXT_LENGTH })
        : m.form_refusal_answer_too_long({ max: ANSWER_MAX_TEXT_LENGTH });
    case FORM_ANSWER_TOO_MANY_SELECTIONS:
    case FORM_ANSWER_NOT_AN_OPTION:
    case FORM_GRID_ANSWER_INVALID:
      return guest ? m.form_guest_refusal_answer_invalid() : m.form_refusal_answer_invalid();
    case FORM_ANSWER_FORMAT_INVALID:
      // The page judges every format before it sends (`firstMissingAnswer`), so this is a stale page.
      return guest ? m.form_guest_refusal_answer_format() : m.form_refusal_answer_format();
    case FORM_FORMAT_RANGE_INVALID:
      return m.form_refusal_format_range();
    case FORM_COMBINATION_UNAVAILABLE:
      return m.form_refusal_combination_unavailable();
    case FORM_SIGN_IN_REQUIRED:
      return guest ? m.form_guest_view_error_login_required() : m.form_view_error_login_required();
    case FORM_FILE_NEEDS_ACCOUNT:
      return m.form_refusal_file_needs_account();
    case FORM_GRID_DUPLICATE_LABEL:
      return m.form_builder_grid_duplicate_label();
    case FORM_GRID_TOO_MANY_ROWS:
      return m.form_builder_grid_too_many_rows({ max: GRID_MAX_ROWS });
    case FORM_TOO_MANY_QUESTIONS:
      return m.form_builder_too_many_questions({ max: FORM_MAX_QUESTIONS });
    case FORM_GUEST_IDENTITY_MISSING:
      return guest
        ? m.form_guest_refusal_guest_identity_missing()
        : m.form_refusal_guest_identity_missing();
    case FORM_GUEST_IDENTITY_NOT_ASKED:
      // The page sends only what the form asks: the form changed under an open page.
      return guest
        ? m.form_guest_refusal_guest_identity_changed()
        : m.form_refusal_guest_identity_changed();
    case FORM_RESPONDENT_FIELDS_CHANGED:
      return guest
        ? m.form_guest_refusal_respondent_fields_changed()
        : m.form_refusal_respondent_fields_changed();
    case FORM_GRID_MULTIPLE_CHOICE_SPLIT:
      return m.form_refusal_grid_multiple_choice_split();
    case FORM_ANSWER_EDIT_OFF:
      return m.form_refusal_answer_edit_off();
    case FORM_ANSWER_LOCKED:
      return m.form_refusal_answer_locked();
    case FORM_ANSWER_NOT_EDITABLE:
    case FORM_ANSWER_NOT_FOUND:
      return m.form_refusal_answer_not_editable();
    case FORM_ANSWER_PAID:
      return m.form_refusal_answer_paid();
    case FORM_BLOCK_INVALID:
      return m.form_refusal_block_invalid();
    case WAITLIST_ANSWER_NOT_WAITING:
      return m.form_refusal_waitlist_not_waiting();
    case WAITLIST_NO_PAYMENT_PATH:
      return m.form_refusal_waitlist_no_payment_path();
    case WAITLIST_PAID_TWIN_FULL:
      return m.form_refusal_waitlist_paid_twin_full();
    case WAITLIST_OPTION_FULL:
      return m.form_refusal_waitlist_option_full();
    default:
      // A priced grid's coded refusal (`PRODUCT_GRID_*`): an answer's, else a definition's at save.
      return productGridRefusalMessage(code, guest) ?? productGridDefinitionMessage(code);
  }
}

/**
 * THE ONE SENTENCE A REFUSED FORM SUBMIT READS AS, member and guest pages alike: a form's coded
 * refusal, else a payment refusal (`providerRefusalMessage`), else what the status alone says,
 * else `fallback`. Never the server's prose. `guest` is the public form's "vous".
 */
export function formSubmitRefusalMessage(err: unknown, fallback: string, guest = false): string {
  return (
    formCodeMessage(refusalCode(err), guest) ??
    providerRefusalMessage(err, guest) ??
    describeApiRefusal(refusalStatus(err), m.form_refusal_action_submit(), guest) ??
    fallback
  );
}

/** A grid row as the editor holds it (`{ id, value }`) or as it is stored (the label). */
type EditorRow = string | { value?: string };

/** The label of a grid row, whichever shape holds it. */
function rowLabel(row: EditorRow): string {
  return typeof row === 'string' ? row : (row.value ?? '');
}

/**
 * The labels that occur more than once among a grid's non-empty `labels` - what the editor marks
 * inline. Compared exactly, as the server does: the row label IS the answer's key (D4).
 */
export function duplicateLabels(labels: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const label of labels) {
    if (!label) continue;
    if (seen.has(label)) twice.add(label);
    seen.add(label);
  }
  return twice;
}

/** The row labels of an editor grid, empty rows included (the payload drops those). */
export function gridRowLabels(rows: readonly EditorRow[] | undefined): string[] {
  return (rows ?? []).map(rowLabel);
}

/**
 * Why the server would refuse these questions at save (`assertFormItemsShape`), as a sentence -
 * or null when it would not. Checked before the save so the organiser reads it where they type,
 * the server's coded refusal staying the one that decides.
 */
export function formItemsProblem(
  items: readonly {
    type?: string;
    label?: string;
    description?: string;
    imageUrl?: string;
    format?: string;
    min?: number | string | null;
    max?: number | string | null;
    rows?: readonly EditorRow[];
    options?: readonly { label?: string }[];
  }[]
): string | null {
  if (items.length > FORM_MAX_QUESTIONS) {
    return m.form_builder_too_many_questions({ max: FORM_MAX_QUESTIONS });
  }
  if (items.filter((item) => item.type === 'confirmation_block').length > 1) {
    return m.form_block_confirmation_twice();
  }
  for (const item of items) {
    // An empty text block, an image block with no image (`FORM_BLOCK_INVALID` at save).
    if (isFormBlock(item)) {
      const problem = formBlockProblem(item);
      if (problem) return problem;
      continue;
    }
    // The editor's inputs hand back a number, or an empty string once cleared.
    const min = item.min === '' || item.min == null ? null : Number(item.min);
    const max = item.max === '' || item.max == null ? null : Number(item.max);
    if (
      item.type === 'short_text' &&
      item.format === 'number' &&
      min !== null &&
      max !== null &&
      min > max
    ) {
      return m.form_builder_format_range_invalid({ label: item.label ?? '' });
    }
    if (item.type !== 'matrix_single' && item.type !== 'matrix_multiple') continue;
    const rows = gridRowLabels(item.rows).filter(Boolean);
    if (rows.length > GRID_MAX_ROWS)
      return m.form_builder_grid_too_many_rows({ max: GRID_MAX_ROWS });
    // As `toFormItemsPayload` sends them: a blank column is dropped, a label is sent as typed.
    const columns = (item.options ?? []).filter((o) => o.label?.trim()).map((o) => o.label!);
    const [duplicate] = [...duplicateLabels(rows), ...duplicateLabels(columns)];
    if (duplicate !== undefined) {
      return m.form_builder_grid_duplicate_label_named({ duplicate, label: item.label ?? '' });
    }
  }
  return null;
}
