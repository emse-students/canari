import { BadRequestException } from '@nestjs/common';
import { IsOptional } from 'class-validator';
import { formAreaRefusal } from '../common/form-refusal-codes';
import { NoStrayKeys } from '../common/loose-body';

/**
 * A MANAGER'S REVIEW OF ONE ANSWER (G-REVIEW, audit of 2026-11-06 section 5): a status and a short
 * private note, for the forms where an answer is an application (recruitment, a trip's selection).
 *
 * THE RULES, all decided here so no client can draw a looser one:
 * - read and written ONLY by the form's managers (`assertFormAnswersReader`): the review is about a
 *   person, so it is never in a view the submitter or a stranger gets (`submission.projection.ts`);
 * - one status among `REVIEW_STATUSES` or none (a cleared review reads as "not reviewed"), and one
 *   note of at most `REVIEW_NOTE_MAX` characters - a note is a memo, not a file on somebody;
 * - never on an ANONYMOUS form: its answer has no person to be judged, and a status on it would
 *   single one answer out for a later reader (charter, principle 1) - refused `409` by the service.
 */

/** The statuses of a review, in the order the manager's control lists them. */
export const REVIEW_STATUSES = ['shortlisted', 'accepted', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** The longest note: enough for a few sentences, not for a dossier. */
export const REVIEW_NOTE_MAX = 1000;

/**
 * What a review change carries. A key left out is left as it is; `null` clears it (an empty note
 * clears the note too).
 */
export interface ReviewPatch {
  status?: ReviewStatus | null;
  note?: string | null;
}

/**
 * The body of a review as a MEASURED class (the WAF leaf guard counts every body: two scalar leaves
 * here). The two fields are declared so the whitelist keeps them and the guard counts them, but they
 * are left UNTYPED to the pipe on purpose: a wrong type, an unknown status or a note too long is
 * `parseReviewPatch`'s typed `FORM_REVIEW_INVALID`, not a generic 400. A stray key is refused here
 * (the whitelist would otherwise drop it silently) with the same typed code.
 */
export class ReviewSubmissionDto {
  @IsOptional()
  @NoStrayKeys(['status', 'note'], () => invalid('unknown field'))
  status?: unknown;

  @IsOptional()
  @NoStrayKeys(['status', 'note'], () => invalid('unknown field'))
  note?: unknown;
}

function invalid(reason: string): BadRequestException {
  return new BadRequestException(
    formAreaRefusal('FORM_REVIEW_INVALID', `Invalid review: ${reason}`)
  );
}

/**
 * Reads a request body into a `ReviewPatch`, or throws a typed 400. At least one of `status` and
 * `note` must be present; an unknown key is refused rather than ignored, so a client that sends a
 * field the server does not store learns it.
 */
export function parseReviewPatch(body: unknown): ReviewPatch {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('the body must be an object');
  }
  const input = body as Record<string, unknown>;
  const unknown = Object.keys(input).filter((key) => key !== 'status' && key !== 'note');
  if (unknown.length > 0) throw invalid(`unknown field ${unknown[0]}`);
  const patch: ReviewPatch = {};
  // `!== undefined`: the pipe's class instance may carry a declared field as an own undefined key.
  if (input.status !== undefined) {
    const status = input.status;
    if (status !== null && !REVIEW_STATUSES.includes(status as ReviewStatus)) {
      throw invalid('status is not a known one');
    }
    patch.status = status as ReviewStatus | null;
  }
  if (input.note !== undefined) {
    const note = input.note;
    if (note !== null && typeof note !== 'string') throw invalid('note must be text');
    const trimmed = note === null ? '' : (note as string).trim();
    if (trimmed.length > REVIEW_NOTE_MAX) {
      throw invalid(`note is at most ${REVIEW_NOTE_MAX} characters`);
    }
    patch.note = trimmed === '' ? null : trimmed;
  }
  if (!('status' in patch) && !('note' in patch)) throw invalid('nothing to change');
  return patch;
}
