import type { PostNotification } from '$lib/posts/api';
import { Log } from '$lib/utils/Log';

/**
 * THE MANAGERS' ROW OF A PAYMENT THE READER CAN REFUND IS NOT DRAWN (owner, 2026-12-01; review of
 * #4346). The server writes the managers' `form_paid_over_capacity` row to EVERY manager of the
 * form, a treasurer who manages it included, so a build that cannot draw the refund type (below
 * `1.8.5`) still shows them one row. This build draws the refund row, which says more ("remboursez
 * ce paiement"), so the managers' row naming the SAME payment (`meta.submissionId`) is left out -
 * one payment, one row. A managers' row naming no payment (written before 1.8.5) is always drawn.
 *
 * Read from the rows' `type` and `meta`, never their text.
 */
export function withoutSupersededManagerRows(
  rows: readonly PostNotification[]
): PostNotification[] {
  const refundable = new Set<string>();
  for (const row of rows) {
    const submissionId = row.type === 'form_paid_over_capacity_refund' && row.meta?.submissionId;
    if (typeof submissionId === 'string') refundable.add(submissionId);
  }
  if (refundable.size === 0) return [...rows];
  const kept = rows.filter((row) => {
    if (row.type !== 'form_paid_over_capacity') return true;
    const submissionId = row.meta?.submissionId;
    return !(typeof submissionId === 'string' && refundable.has(submissionId));
  });
  if (kept.length !== rows.length) {
    Log.d('NOTIF', 'managers rows left out for a payment the reader is told to refund', {
      hidden: rows.length - kept.length,
    });
  }
  return kept;
}
