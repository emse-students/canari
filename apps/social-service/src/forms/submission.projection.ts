import type { Submission } from './entities/submission.entity';
import { guestReference } from './guest-receipt';

/**
 * WHAT A CLIENT MAY READ OF A SUBMISSION, AS AN ALLOWLIST (2026-10-15).
 *
 * Until then the routes answered the entity itself, or a hand-built object that carried
 * `paymentAccountId`: the Lydia Business's `vendor_token`, which with a sequential `request_id` is
 * all `request/cancel` asks for - so any submitter could cancel the open payment requests of other
 * people paying the same association. A denylist would have to name every column added later
 * (`stripeSessionId`, `paymentRequestId`, `paymentSettledBy` came in one migration); an allowlist
 * makes a new column private until someone decides otherwise. `submission.projection.spec.ts`
 * fails if a provider id or account key ever appears in one of these.
 */

/** The fields of a submission shown to the person who submitted it, and to the return pages. */
const SUBMITTER_FIELDS = [
  'id',
  'formId',
  'answers',
  // What each ordered grid cell was charged (migration 137): the payer's own receipt, line by line.
  'lines',
  'totalPaid',
  'paymentStatus',
  'paymentMethod',
  'cashExpiresAt',
  'createdAt',
  // When the respondent last changed the answer (migration 166): the managers' "modifiee le".
  'editedAt',
  // The seats the answer takes, the guests' names and the early-bird percent it was charged (migration 255).
  'seats',
  'seatNames',
  'earlyBirdPercent',
  // Payment in two times (migration 256, `form-instalments.ts`): the deposit frozen with the answer and
  // when each part landed - what the page says is paid and what remains.
  'depositCents',
  'depositPaidAt',
  'balancePaidAt',
] as const;

/**
 * The fields a form MANAGER reads in the responses lists. `userId` is there because
 * the list names the submitter (`submitterName`, the pending-cash list); a manager already reads
 * it on every member page. A guest's name and e-mail (migration 138) are there because the
 * manager ASKED for them (`guest-identity.ts`): they are what files a guest's answer under a name.
 * No provider id, no fulfilment flag.
 */
const MANAGER_FIELDS = [
  ...SUBMITTER_FIELDS,
  'userId',
  'guestLastName',
  'guestFirstName',
  'guestEmail',
  // What the form joined from the account or asked to be declared (migration 174,
  // `respondent-identity.ts`): the manager chose to collect it, and the respondent was shown it.
  'respondentIdentity',
  // The waiting list (migration 183, `waitlist.ts`): its arrival order, and when an answer that
  // waited became a registration - what the manager's list draws the line and its promotions from.
  'waitlistOrder',
  'promotedAt',
  // The manager's own review (migration 252, `answer-review.ts`): about a person, so only here.
  'reviewStatus',
  'reviewNote',
  'reviewedAt',
] as const;

export type SubmitterSubmissionView = Pick<Submission, (typeof SUBMITTER_FIELDS)[number]>;
/**
 * One of the caller's OWN answers read back (the fill page, `hasSubmission` with `withAnswers`, and
 * `myEditableAnswers`): the submitter's allowlist plus the questions that fixed its price.
 */
export type OwnAnswerView = SubmitterSubmissionView & { lockedItemIds: string[] };
export type ManagerSubmissionView = Pick<Submission, (typeof MANAGER_FIELDS)[number]> & {
  /**
   * The reference a PAYING GUEST was given (`guestReference`), so the organiser finds the answer a
   * guest names on the phone or at the cash desk; null on every other row (a member is named, a free
   * guest answer was given no reference).
   */
  reference: string | null;
};

function pick<K extends keyof Submission>(
  submission: Submission,
  fields: readonly K[]
): Pick<Submission, K> {
  const view = {} as Pick<Submission, K>;
  for (const field of fields) view[field] = submission[field];
  return view;
}

/** A submission as its submitter (or a return page) may read it. */
export function toSubmitterView(submission: Submission): SubmitterSubmissionView {
  return pick(submission, SUBMITTER_FIELDS);
}

/** A submission as a form manager's responses list may read it. */
export function toManagerView(submission: Submission): ManagerSubmissionView {
  const paidByGuest = !submission.userId && submission.paymentStatus !== 'free';
  return {
    ...pick(submission, MANAGER_FIELDS),
    reference: paidByGuest ? guestReference(submission.id) : null,
  };
}
