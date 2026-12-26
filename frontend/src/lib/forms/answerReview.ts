import { m } from '$lib/paraglide/messages';
import { REVIEW_STATUSES, type ReviewStatus } from '$lib/forms/api';

/**
 * The words and the tones of a manager's review of an answer (G-REVIEW). One place, so the row's pill
 * and the panel's control name a status the same way.
 */

/** The word of one status, or of "not reviewed yet" for null. */
export function reviewStatusLabel(status: ReviewStatus | null | undefined): string {
  switch (status) {
    case 'shortlisted':
      return m.form_review_status_shortlisted();
    case 'accepted':
      return m.form_review_status_accepted();
    case 'rejected':
      return m.form_review_status_rejected();
    default:
      return m.form_review_status_none();
  }
}

/** The pill classes of one status (the same tokens as the payment pill). */
export function reviewStatusClass(status: ReviewStatus): string {
  switch (status) {
    case 'accepted':
      return 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300';
    case 'rejected':
      return 'bg-red-err/20 text-red-err';
    default:
      return 'bg-amber-warn/15 text-amber-warn-text';
  }
}

/** The options of the status picker: "not reviewed" (the empty value) first, then every status. */
export function reviewStatusOptions(): { value: string; label: string }[] {
  return [
    { value: '', label: reviewStatusLabel(null) },
    ...REVIEW_STATUSES.map((status) => ({ value: status, label: reviewStatusLabel(status) })),
  ];
}

/** Reads a picker's value back as a status, or null for "not reviewed". */
export function reviewStatusOf(value: string): ReviewStatus | null {
  return (REVIEW_STATUSES as readonly string[]).includes(value) ? (value as ReviewStatus) : null;
}
