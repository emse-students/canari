/**
 * HOW AN ANSWER WAS PAID, READ FROM WHAT THE ROW REALLY STORES (G-EXPORT).
 *
 * `submissions.paymentMethod` is written for CASH ONLY (`'cash'`: a direct cash answer, a switch to
 * cash). An ONLINE answer stores NULL - and so does a free one - so the column cannot be copied into
 * a sheet: it would read blank for every Lydia payment, which is what the first version of the export
 * did. The method is therefore derived:
 *
 * - `cash` when the row says so;
 * - `online` when the row names an online request (`paymentRequestId`, `stripeSessionId`) or holds
 *   settled money without being cash (`paid`, `paid_over_capacity`, `refunded` with an amount);
 * - nothing (`null`) otherwise: a free or fully discounted answer (status `free`, nothing owed), and
 *   an answer that has not reached a payment yet (`waiting`, `payment_due` before its request).
 */
export interface PaymentMethodRow {
  paymentMethod: string | null;
  paymentStatus: string;
  totalPaid: number;
  paymentRequestId: string | null;
  stripeSessionId: string | null;
}

/** The method words an export can carry, by key. */
export type PaymentMethodKey = 'cash' | 'online';

const MONEY_LANDED = new Set(['paid', 'paid_over_capacity', 'refunded']);

/** The method of a row, or `null` when none applies (see the header). */
export function paymentMethodOf(row: PaymentMethodRow): PaymentMethodKey | null {
  if (row.paymentMethod === 'cash') return 'cash';
  if (row.paymentStatus === 'free') return null;
  if (row.paymentRequestId || row.stripeSessionId) return 'online';
  if (MONEY_LANDED.has(row.paymentStatus) && row.totalPaid > 0) return 'online';
  return null;
}
