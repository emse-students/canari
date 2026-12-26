import { BadRequestException } from '@nestjs/common';
import { formAreaRefusal } from '../common/form-refusal-codes';
import { PROVIDER_MIN_AMOUNT_CENTS } from '../common/core-payment-error';

/**
 * PAYMENT IN TWO TIMES (G-DEPOSIT), owner decision of 2026-12-25
 * (`docs/wiki/frontend/modules/forms-seats-earlybird-instalments.md`). The pure rules, in one place
 * so `submit`, `resumePayment`, `markPaid`, the balance payment, the refunds and the reminder
 * cannot disagree about what is owed and when:
 *
 * - a paid form sets a DEPOSIT per seat (`depositCents`) and a date (`balanceDueAt`);
 * - the answer owes `min(total, deposit x seats)` at the send, FROZEN on the row (`depositCents`):
 *   a form edited afterwards moves nothing already sent, the same rule as the early-bird price;
 * - the balance is `total - deposit`, asked in a second Lydia request, issued on the member's demand;
 * - the seat is held from the deposit (`paid_deposit`), and NOTHING cancels an unpaid balance: the
 *   association decides (it sees it in the responses and refunds by hand);
 * - an answer whose plan would leave a part under the provider's minimum, or no balance at all, is
 *   paid in ONE time as every answer was (the row carries no deposit).
 */

/** The phase an answer's payments are in, read from the row alone. */
export type InstalmentPhase =
  /** No plan: one payment for the whole total, the behaviour of every answer before the plan. */
  | 'none'
  /** The deposit is what the answer's current request carries, and it is not paid. */
  | 'deposit'
  /** The deposit landed; the balance was not asked yet (or a replay of the deposit's own payment). */
  | 'balance-not-asked'
  /** The deposit landed and a balance request was issued, not paid. */
  | 'balance-asked'
  /** Both parts landed. */
  | 'settled';

/** The submission columns the rules read. */
export interface InstalmentRow {
  totalPaid: number;
  depositCents: number | null;
  depositPaidAt: Date | null;
  balanceRequestedAt: Date | null;
  balancePaidAt: Date | null;
}

/** The form fields the rules read. */
export interface InstalmentForm {
  requiresPayment?: boolean | null;
  anonymous?: boolean | null;
  isPublic?: boolean | null;
  allowCashPayment?: boolean | null;
  allowOnlinePayment?: boolean | null;
  grantsCotisation?: boolean | null;
  associationId?: string | null;
  /** Per seat, in cents; null for no plan. */
  depositCents?: number | null;
  balanceDueAt?: Date | string | null;
}

const bad = (why: string) => new BadRequestException(formAreaRefusal('FORM_DEPOSIT_CONFIG', why));

/**
 * Refuses a form configuration the plan cannot honour, as a typed 400 `FORM_DEPOSIT_CONFIG`: one of
 * the two halves missing, a deposit under the provider's minimum, a form that charges nothing, an
 * anonymous one (its answers carry no payer to ask the balance of), one that grants a cotisation (the
 * tier is delivered by ONE complete payment), one that takes cash (a cash answer is settled whole by a
 * manager), one with no online payment, or one with no association (its Business receives both parts).
 */
export function assertDepositConfig(form: InstalmentForm): void {
  const hasDeposit = form.depositCents != null;
  const hasDate = form.balanceDueAt != null;
  if (!hasDeposit && !hasDate) return;
  if (hasDeposit !== hasDate) throw bad('a deposit needs both its amount and the balance date');
  const deposit = form.depositCents as number;
  if (!Number.isInteger(deposit) || deposit < PROVIDER_MIN_AMOUNT_CENTS) {
    throw bad(`the deposit is a whole number of cents, at least ${PROVIDER_MIN_AMOUNT_CENTS}`);
  }
  if (!form.requiresPayment) throw bad('a deposit needs a form that charges');
  if (form.anonymous) throw bad('an anonymous form takes one payment');
  if (form.grantsCotisation) throw bad('a form that grants a cotisation takes one payment');
  if (form.allowCashPayment) throw bad('a form that takes cash takes one payment');
  if (form.allowOnlinePayment === false) throw bad('a deposit needs the online payment');
  if (!form.associationId) throw bad('a deposit needs a form of an association');
  if (form.isPublic)
    throw bad('a public form takes one payment: a guest cannot be asked a balance');
}

/**
 * The deposit an answer of `totalCents` and `seats` owes at the send, or null when it is paid in
 * one time: no plan on the form, or a part that would fall under the provider's minimum (the
 * deposit capped at the total leaves no balance, or a balance too small to be a payment).
 */
export function depositFor(
  form: Pick<InstalmentForm, 'depositCents'>,
  totalCents: number,
  seats: number
): number | null {
  if (form.depositCents == null) return null;
  const deposit = Math.min(totalCents, form.depositCents * seats);
  const balance = totalCents - deposit;
  if (deposit < PROVIDER_MIN_AMOUNT_CENTS || balance < PROVIDER_MIN_AMOUNT_CENTS) return null;
  return deposit;
}

/** Which phase the row's payments are in. */
export function phaseOf(row: InstalmentRow): InstalmentPhase {
  if (row.depositCents == null) return 'none';
  if (row.depositPaidAt == null) return 'deposit';
  if (row.balancePaidAt != null) return 'settled';
  return row.balanceRequestedAt == null ? 'balance-not-asked' : 'balance-asked';
}

/** The balance of a row with a plan: what the second request asks. */
export function balanceOf(row: Pick<InstalmentRow, 'totalPaid' | 'depositCents'>): number {
  return row.depositCents == null ? 0 : row.totalPaid - row.depositCents;
}

/**
 * What the request a row is about to issue carries: the whole total with no plan, the deposit while
 * it is unpaid, the balance after. The ONE amount every issuing path (`submit`, `resumePayment`,
 * the balance payment) reads, so a resume never asks the total of an answer paid in two times.
 */
export function amountDueNow(row: InstalmentRow): number {
  const phase = phaseOf(row);
  if (phase === 'none') return row.totalPaid;
  if (phase === 'deposit') return row.depositCents as number;
  if (phase === 'settled') return 0;
  return balanceOf(row);
}

/** What the answer has paid so far, in cents: the deposit, the balance, or the whole total. */
export function paidSoFar(row: InstalmentRow & { paymentStatus?: string }): number {
  const phase = phaseOf(row);
  if (phase === 'none') return row.totalPaid;
  if (phase === 'deposit') return 0;
  if (phase === 'settled') return row.totalPaid;
  return row.depositCents as number;
}

/**
 * The status a landed payment gives the row, from the phase its request was issued in and the seat
 * decision `markPaid` took: the deposit of a plan gives `paid_deposit` (the seat is held, a balance
 * remains), the balance gives `paid`, an answer with no plan gives `paid`; a payment that landed with no
 * seat is `paid_over_capacity` whatever the part (the refund is owed, the plan waits for the line).
 */
export function statusForLandedPayment(
  phase: InstalmentPhase,
  seatStatus: 'paid' | 'paid_over_capacity'
): 'paid' | 'paid_deposit' | 'paid_over_capacity' {
  if (seatStatus === 'paid_over_capacity') return seatStatus;
  return phase === 'deposit' ? 'paid_deposit' : 'paid';
}

/**
 * Whether the balance may be asked now: the deposit landed, the balance did not, and the answer
 * still holds its seat (a plan whose deposit was refunded in full is `refunded` and asks nothing).
 */
export function balanceAskable(row: InstalmentRow & { paymentStatus: string }): boolean {
  const phase = phaseOf(row);
  return (
    row.paymentStatus === 'paid_deposit' &&
    (phase === 'balance-not-asked' || phase === 'balance-asked')
  );
}
