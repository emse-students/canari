import { m } from '$lib/paraglide/messages';

/**
 * WHAT A SUBMISSION'S PAYMENT STATUS IS CALLED, AND WHAT COLOUR IT IS, IN ONE PLACE.
 *
 * These were expressions inside `FormSubmissionsTable.svelte` until 2026-09-22, which was correct
 * for exactly as long as the table was the only thing that named a status. The xlsx export names
 * them too - it used to write the raw enum, `free`, into a column a person reads - and a second copy
 * of this mapping is one added status away from a file and a screen disagreeing about the same row.
 *
 * THE LIST IS EXPORTED AS WELL AS THE LOOKUP, because the export has to send EVERY label it knows to
 * a server that knows none: a service has no Paraglide and no locale, so the words have to travel
 * from the only place that has both.
 */
export const PAYMENT_STATUSES = [
  'free',
  'pending',
  'pending_cash',
  'paid',
  'cancelled',
  'expired',
  'paid_over_capacity',
  // A payment in two times (migration 256): the deposit landed and holds the seat, the balance is owed.
  'paid_deposit',
  // Written by a refund from Canari (`refunds.service.ts`): the money went back, the seat is free.
  'refunded',
  // The waiting list (migration 183): an answer in line, and a promoted one whose payment is owed.
  'waiting',
  'payment_due',
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * The label a person reads for a payment status.
 *
 * An unknown status returns ITSELF rather than a placeholder: a value this app does not know is a
 * fact about the row, and blanking it would hide the one case worth seeing.
 */
export function statusLabel(status: string): string {
  if (status === 'free') return m.form_status_free();
  if (status === 'pending') return m.form_status_pending();
  if (status === 'pending_cash') return m.form_status_pending_cash();
  if (status === 'paid') return m.form_status_paid();
  if (status === 'cancelled') return m.form_status_cancelled();
  if (status === 'expired') return m.form_status_expired();
  if (status === 'paid_over_capacity') return m.form_status_paid_over_capacity();
  if (status === 'paid_deposit') return m.form_status_paid_deposit();
  if (status === 'refunded') return m.form_status_refunded();
  if (status === 'waiting') return m.form_status_waiting();
  if (status === 'payment_due') return m.form_status_payment_due();
  return status;
}

/**
 * The pill's colours, by what the status MEANS: settled, owed, or refused.
 *
 * `paid_over_capacity` takes the refused colour on purpose: the money landed but the seat did not,
 * and the organiser owes a refund - a green pill would read as "nothing to do".
 */
export function statusClass(status: string): string {
  if (status === 'paid')
    return 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300';
  if (status === 'free') return 'bg-cn-border/40 text-text-muted';
  // Money in, but the balance is still owed: the amber of "owed", not the green of "settled".
  if (
    status === 'pending' ||
    status === 'pending_cash' ||
    status === 'payment_due' ||
    status === 'paid_deposit'
  )
    return 'bg-amber-warn/15 text-amber-warn-text';
  // In line: no seat, nothing owed yet - neither settled nor refused.
  if (status === 'waiting') return 'bg-cn-border/40 text-text-main';
  // Settled the other way: nothing to do, and not an error - its own colour, the mockup's blue.
  if (status === 'refunded')
    return 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300';
  return 'bg-red-err/20 text-red-err';
}

/** Every status paired with its label, which is what the export contract carries. */
export function statusLabels(): Record<string, string> {
  return Object.fromEntries(PAYMENT_STATUSES.map((status) => [status, statusLabel(status)]));
}
