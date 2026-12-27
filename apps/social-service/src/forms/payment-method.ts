/**
 * HOW AN ANSWER WAS PAID, READ FROM WHAT THE ROW REALLY STORES (G-EXPORT).
 *
 * `submissions.paymentMethod` is written for CASH ONLY (`'cash'`: a direct cash answer, a switch to
 * cash). An ONLINE answer stores NULL - and so does a free one - so the column cannot be copied into
 * a sheet: it would read blank for every Lydia payment, which is what the first version of the export
 * did. The method is therefore derived:
 *
 * - nothing unless money landed (`paid`, `paid_over_capacity`, `refunded`): a cancelled, expired,
 *   abandoned-pending or cash-expected row names a method nobody paid by;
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

const MONEY_LANDED = new Set(['paid', 'paid_deposit', 'paid_over_capacity', 'refunded']);

/** The method of a row, or `null` when none applies (see the header). */
export function paymentMethodOf(row: PaymentMethodRow): PaymentMethodKey | null {
  // Only where money LANDED: a cancelled, expired or abandoned row still names its request (or its
  // cash intention) but nothing was paid, and a sheet for a treasurer must not say it was.
  if (!MONEY_LANDED.has(row.paymentStatus)) return null;
  if (row.paymentMethod === 'cash') return 'cash';
  if (row.paymentRequestId || row.stripeSessionId) return 'online';
  return row.totalPaid > 0 ? 'online' : null;
}
