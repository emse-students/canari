/**
 * THE STABLE `code` OF THE REFUSALS OF THE FORMS AREA (the form editor and its publish rules, the
 * answer files, the export labels, the submission lookups, the guest receipt and the payment hand-off).
 *
 * Each used to be a bare English sentence thrown at one site. A code is a TYPE: the client words it
 * (or ignores it) by the code and never reads the sentence. One code per cause, additive, never
 * renamed. The row is `[status, sentence]`: the status is the one the exception class carries and
 * the sentence is the dev-facing English old clients already read, kept for logs. A site with a
 * dynamic detail passes it as `message`; the code does not move. The refusals that already carried a
 * code of their own (`submit-refusal.ts`, `answer-edit.ts`, the product grid, the guest limits) stay
 * where they are, and no code here repeats one of theirs or of `refusal-codes.ts`.
 */
import { refusalBody } from './refusal-body';

export const FORM_REFUSALS = {
  FILE_PENDING_LIMIT: [
    429,
    'Too many files waiting to be sent on this form. Send your answer first.',
  ],
  FILE_STORE_FAILED: [502, 'The file could not be stored. Try again.'],
  EXPORT_LABEL_GROUP_INVALID: [400, 'export label "methods" must be an object of strings'],
  EXPORT_LABEL_MISSING: [400, 'export label "..." is missing'],
  EXPORT_LABEL_NOT_A_STRING: [400, 'export label "..." must be a non-empty string'],
  EXPORT_LABELS_NOT_JSON: [400, 'export labels are not valid JSON'],
  EXPORT_LABELS_NOT_OBJECT: [400, 'export labels must be an object'],
  EXPORT_LABELS_REQUIRED: [400, 'export labels are required'],
  FILE_ANONYMOUS_FORM_REFUSED: [400, 'An anonymous form cannot receive a file.'],
  FILE_ANSWER_NOT_UPLOADED: [400, 'A file answer must name a file uploaded for this question.'],
  FILE_EMPTY: [400, 'The file is empty.'],
  FILE_FORM_CLOSED: [400, 'The form is closed.'],
  FILE_FORM_NOT_OPEN: [400, 'The form is not open yet.'],
  FILE_IMAGE_UNREADABLE: [
    400,
    'This image could not be read, or is too large in pixels. Send it again as a PDF.',
  ],
  FILE_NOT_FOR_QUESTION_OR_EXPIRED: [
    400,
    'A file in this answer was not uploaded for this question, or has expired. Upload it again.',
  ],
  FILE_NOT_YOURS_OR_EXPIRED: [
    400,
    'A file in this answer was not uploaded by you for this question, or has expired. Upload it again.',
  ],
  FILE_PUBLIC_FORM_REFUSED: [400, 'A public form cannot receive a file.'],
  FILE_QUESTION_NOT_A_FILE: [400, 'This question does not ask for a file.'],
  FILE_TYPE_NOT_ALLOWED: [400, 'A file answer must be a PDF, JPEG, PNG or WebP file.'],
  FORM_ANONYMITY_LOCKED: [
    400,
    'A form stays anonymous, or not, as it was created. Create a new form to change it.',
  ],
  FORM_ANONYMOUS_CHARGE_REFUSED: [400, 'An anonymous form cannot charge for an option.'],
  FORM_AUTHORIZATION_HEADER_MISSING: [400, 'Missing authorization header'],
  FORM_CANCEL_REPORT_REQUEST_MISSING: [400, 'A cancel report must name its request'],
  FORM_CLOSED_AT_INVALID: [400, 'closedAt must be a valid ISO 8601 date'],
  FORM_COTISATION_GRANT_NEEDS_ASSOCIATION: [
    400,
    'A beneficiary association is required to grant a cotisation - there is nothing to be a member of otherwise.',
  ],
  FORM_COTISATION_GRANT_NEEDS_PAYMENT: [
    400,
    'A form must require payment to grant a cotisation: a free submission never reaches the grant.',
  ],
  FORM_COTISATION_GRANT_NOT_ENABLED: [
    400,
    'This association has no cotisation: enable it and add at least one tier before a form can grant it.',
  ],
  FORM_COTISATION_PRICE_NEEDS_ASSOCIATION: [
    400,
    'A price that depends on a cotisation needs a beneficiary association - there is nothing to be a member of otherwise.',
  ],
  FORM_COTISATION_TIER_INVALID: [400, 'Unknown cotisation tier or no base tier'],
  FORM_FILE_WITH_ANSWER_RESTRICTION: [
    400,
    'A form that asks for a file cannot restrict who may answer by an answer: the file is sent before the answers exist.',
  ],
  FORM_ITEM_ID_DUPLICATE: [400, 'Questions N and M share the id ...; each needs its own.'],
  FORM_LINKED_NOT_FOUND: [400, 'Linked form not found'],
  FORM_NO_FILE_PROVIDED: [400, 'No file provided'],
  FORM_OPENING_NOT_SCHEDULED: [400, 'Form is already open or has no scheduled opening time'],
  FORM_PAYMENTS_DISABLED: [400, 'Payments are disabled on this platform'],
  FORM_PUBLIC_CASH_DEADLINE_REQUIRED: [
    400,
    'A public form that accepts cash needs a cash deadline: an unpaid cash answer holds its seat until then.',
  ],
  FORM_PUBLIC_FREE_CELL: [
    400,
    'A public form that charges cannot leave its "everyone else" price at 0: a guest who skips or hides a priced question would answer for free (cell "...")',
  ],
  FORM_PUBLIC_MULTIPLE_ANSWERS_REQUIRED: [
    400,
    'A public form must accept several answers: a guest cannot be recognised a second time.',
  ],
  FORM_SEATS_CONFIG: [400, 'The seats per answer of this form are not valid.'],
  FORM_SEATS_INVALID: [
    400,
    'The seats asked for, or the guests named, are not valid for this form.',
  ],
  FORM_GUEST_MENU_CONFIG: [400, 'A menu per guest cannot be priced or have an "Autre".'],
  FORM_EARLY_BIRD_CONFIG: [400, 'The early-bird price of this form is not valid.'],
  FORM_DEPOSIT_CONFIG: [400, 'The deposit of this form is not valid.'],
  FORM_BALANCE_NOT_ASKABLE: [409, 'This answer has no balance to pay.'],
  FORM_BALANCE_SETTLER_MISSING: [500, 'The refund cannot be prepared right now.'],
  FORM_BALANCE_REFUND_PENDING: [409, 'A refund of this answer is being processed.'],
  FORM_REVIEW_INVALID: [
    400,
    'A review is a known status and/or a note of bounded length; neither was given or one is invalid.',
  ],
  FORM_SUMMARY_IDS_INVALID: [400, 'ids must be 1 to ... comma-separated form ids'],
  FORM_COTISATION_GRANT_FORBIDDEN: [
    403,
    'Granting a cotisation requires the right to manage this association members.',
  ],
  FORM_MANAGE_FORBIDDEN: [403, 'You are not allowed to manage this form'],
  FORM_FILE_NOT_FOUND: [404, 'File not found'],
  FORM_GUEST_RECEIPT_NOT_FOUND: [404, 'Receipt not found'],
  FORM_NOT_FOUND: [404, 'Form not found'],
  FORM_SUBMISSION_NOT_FOUND: [404, 'Submission not found'],
  FORM_REVIEW_ROW_CHANGED: [
    409,
    'This answer changed while the review was being saved (deleted or erased): reload the list.',
  ],
  FORM_REVIEW_ANONYMOUS: [
    409,
    'An anonymous form has no person to review: its answers cannot carry a status or a note.',
  ],
  FILE_DELETED: [410, 'This file was deleted.'],
  FILE_RETENTION_DELETED: [410, 'This file was deleted after its retention period.'],
  FILE_TOO_LARGE: [413, 'A file answer is at most ... bytes.'],
  FORM_PAYMENT_REQUEST_FAILED: [502, 'The payment request could not be created.'],
} as const;

export type FormRefusalCode = keyof typeof FORM_REFUSALS;

/**
 * Builds the body of a forms-area refusal.
 *
 * @param code A key of `FORM_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export function formAreaRefusal(code: FormRefusalCode, message?: string) {
  const [statusCode, sentence] = FORM_REFUSALS[code];
  return refusalBody(statusCode, code, message ?? sentence);
}
