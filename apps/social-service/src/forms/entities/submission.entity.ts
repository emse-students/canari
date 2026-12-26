import type { ProductGridLine } from '../product-grid-contract';
import type { RespondentIdentity } from '../respondent-identity';
import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/** TypeORM entity representing a user's submission to a form, including payment status. */
@Entity('submissions')
@Index(['formId', 'userId'])
@Index('submissions_guest_visitor_idx', ['formId', 'guestVisitorKey'], {
  where: '"guestVisitorKey" IS NOT NULL',
})
export class Submission {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Foreign key `submissions_form_fk` ON DELETE RESTRICT (migration 081): see `retireForms`. */
  @Column({ type: 'uuid' })
  @Index()
  formId: string;

  /** NULL on an anonymous form (`Form.anonymous`): the answer has no author by design. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  @Index()
  userId: string | null;

  @Column('jsonb', { default: {} })
  answers: Record<string, any>;

  @Column({ default: 0 })
  totalPaid: number;

  /**
   * The priced lines of the answer's product grids AS CHARGED (migration 137): per ordered cell, the
   * row and column labels, the category, the unit price and the quantity - so an export says what
   * was charged even after the creator renames a row or moves a price. Written by `submit` (and
   * rewritten with the answer on a retry that reuses the row); null on an answer with no grid.
   */
  @Column({ type: 'jsonb', nullable: true })
  lines: ProductGridLine[] | null;

  /**
   * Lifecycle status of the payment.
   * - `free` - no payment required
   * - `pending` - online checkout pending; holds a seat only for `PENDING_PAYMENT_HOLD_SECONDS`
   *   after `createdAt` (`seat-hold.ts`)
   * - `pending_cash` - awaiting physical cash validation by an admin
   * - `paid` - paid (online or cash validated)
   * - `paid_over_capacity` - an online payment that landed after its seat was released, on a full
   *   form: the money is in, no seat was given, the organiser refunds it
   * - `refunded` - paid, then refunded IN FULL through Canari (migration 120): the seat is free
   *   again and a late confirmation of that payment is a replay (`SETTLED_PAYMENT_STATUSES`)
   * - `cancelled` - cancelled / abandoned
   * - `expired` - cash payment window elapsed without validation, or an online `pending` past the
   *   hold (`paymentMethod` tells the two apart: `cash` or null)
   * - `waiting` - on the form's waiting list (migration 183, `waitlist.ts`): no seat, no payment
   *   asked, ranked by `waitlistOrder`; promoted to a registration when a place is freed
   * - `payment_due` - a waiting ONLINE answer promoted on a paid form: it holds its seat for the
   *   online hold counted from its promotion (`paymentRequestedAt`), like a `pending` one, and is
   *   paid through the payment resume; past the hold it is `expired`
   *
   * A plain varchar with no CHECK constraint, so a new state needs no migration.
   */
  @Column({ default: 'free' })
  paymentStatus: string;

  /** `cash` once the submitter chose it; null otherwise (`stripe` on rows written before the processor left). */
  @Column({ nullable: true })
  paymentMethod: string | null;

  /** The CURRENT payment request's session id (Lydia's `request_uuid`, which `request/state` reads). */
  @Column({ type: 'varchar', nullable: true })
  stripeSessionId: string | null;

  /**
   * The CURRENT payment request's provider id (Lydia's NUMERIC `request_id`, migration 084): the one
   * its callbacks and its cancel call carry. A cancel callback naming another id is about a request
   * this row no longer uses, and is ignored. Null until the provider answered, or on older rows.
   */
  @Column({ type: 'varchar', length: 32, nullable: true })
  paymentRequestId: string | null;

  /**
   * The id the confirmation that SETTLED this row carried (migration 084): the callback's numeric
   * `request_id`, or the uuid when the payer's return confirmed it (`confirmPayment`). `markPaid` writes it once, on the transition, so a
   * later confirmation naming another request can be accused with the evidence beside it.
   */
  @Column({ type: 'varchar', length: 64, nullable: true })
  paymentSettledBy: string | null;

  /**
   * Who or what moved this online answer to `cancelled` (migration 179, `PaymentCancelOrigin` in
   * `payment-resume.ts`): what tells a manager's cancel, never offered back to the member, from a
   * payment that simply did not go through. NULL on every other status and on a row cancelled
   * before 179; cleared when a resume reopens the answer.
   */
  @Column({ type: 'varchar', length: 16, nullable: true })
  paymentCancelOrigin: string | null;

  /**
   * The order_ref of the CURRENT Lydia request (migration 120), written when it is issued: what a
   * refund of this answer's payment is sent with. NULL before 120 - such a payment cannot be refunded
   * from Canari. `select: false`: no read of a submission carries it unless it asks by name.
   */
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  lydiaOrderRef: string | null;

  /** The Lydia Business the CURRENT request was issued to (migration 120), same rules. */
  @Column({ type: 'varchar', length: 256, nullable: true, select: false })
  lydiaVendorToken: string | null;

  /** When a cash payment expires if not validated (computed from form.cashPaymentExpiryDays). */
  @Column({ type: 'timestamptz', nullable: true })
  cashExpiresAt: Date | null;

  /**
   * When the member is owed ONE notice that their cash hold is about to expire (migration 179,
   * `cash-reminder.ts`): written with `cashExpiresAt`, null on every other row.
   */
  @Column({ type: 'timestamptz', nullable: true })
  cashReminderDueAt: Date | null;

  /**
   * Set once that notice was written (migration 179): CLAIMED by a conditional `UPDATE` exactly one
   * run wins, cleared again if writing it failed, so the member is told once and never twice.
   */
  @Column({ type: 'timestamptz', nullable: true })
  cashReminderNotifiedAt: Date | null;

  /**
   * A switch to cash in progress on this row (migration 184, `FormsService.switchToCash`): the token
   * of the press that CLAIMED a `pending` row still within its hold, written before the call to Lydia
   * and cleared by every outcome of the switch. While set, nothing releases the row's seat - the
   * cancel callback, the return poll and the reconciliation leave it, a resume and a submit's retry
   * refuse it - so the cancel the switch makes cannot cost the payer the seat. A claim a crash leaves
   * ends with the row's hold: `expireStalePendingPayments` expires the row and clears it. NULL on
   * every other row.
   */
  @Column({ type: 'uuid', nullable: true })
  cashSwitchClaimId: string | null;

  /**
   * When the CURRENT payment request was issued (migration 084): the seat hold of an online
   * `pending` row is counted from it (`seat-hold.ts`). Equal to `createdAt` until `submit` reuses
   * the row for a new request, which sets it to the database's `now()` again.
   */
  @Column({ type: 'timestamp', default: () => 'now()' })
  paymentRequestedAt: Date;

  /**
   * Set once the cotisation this payment buys was granted, or found not to be configured
   * (migration 084). A replayed payment grants again only while it is NULL.
   */
  @Column({ type: 'timestamptz', nullable: true })
  cotisationGrantedAt: Date | null;

  /** Set once this payment's purchase record was written (migration 084), same rule. */
  @Column({ type: 'timestamptz', nullable: true })
  purchaseRecordedAt: Date | null;

  /**
   * Set once the form's managers were told this payment landed `paid_over_capacity` (migration
   * 102), same rule: claimed before the notification is written, released if writing it failed.
   */
  @Column({ type: 'timestamptz', nullable: true })
  organiserNotifiedAt: Date | null;

  /**
   * The SHA-256 of a paying guest's receipt (migration 104, `guest-receipt.ts`): the proof the guest
   * return page shows instead of a session. Null on every other row. `select: false`, so no read of
   * a submission carries it unless it asks for it by name - and nothing does: it is only matched.
   */
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  @Index('submissions_guest_receipt_hash_uniq', {
    unique: true,
    where: '"guestReceiptHash" IS NOT NULL',
  })
  guestReceiptHash: string | null;

  /**
   * Who is WAITING on a guest's paid answer (migration 105, `guest-visitor.ts`): a keyed hash of the
   * form and the visitor's address, counted against the per-visitor ceiling. Set only while the
   * answer is `pending` or `pending_cash`, and cleared by `forgetSettledGuestVisitors` once it is not.
   * `select: false`: no read of a submission carries it.
   */
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  guestVisitorKey: string | null;

  /**
   * What a guest typed when the PUBLIC form asked for it (migration 138, `guest-identity.ts`): a
   * last name, a first name, an e-mail - each null unless the form asked it. Never a member's: a
   * member is never asked. When the form asks for the e-mail it is also the address Lydia's request
   * went to; when it does not, that address is not stored (PP2).
   */
  @Column({ type: 'varchar', length: 100, nullable: true })
  guestLastName: string | null;

  /** See `guestLastName`. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  guestFirstName: string | null;

  /** See `guestLastName`. */
  @Column({ type: 'varchar', length: 254, nullable: true })
  guestEmail: string | null;

  /**
   * Who answered, as the form chose to keep it (migration 174, `respondent-identity.ts`): the
   * account fields the form joined, read AT SUBMIT TIME (`source: 'account'`), or the fields the
   * respondent declared when no account could be read (`source: 'declared'`). A snapshot: a later
   * profile change does not reach it. NULL on every answer given before 174 (its names are read
   * live, as they always were) and on a guest's answer that declared nothing.
   */
  @Column({ type: 'jsonb', nullable: true })
  respondentIdentity: RespondentIdentity | null;

  /**
   * When the respondent last changed this answer (migration 166, `FormsService.editAnswer`); NULL
   * for an answer never changed. Not `updatedAt`, which every payment status move rewrites: the
   * managers read this one as "modifiee le".
   */
  @Column({ type: 'timestamptz', nullable: true })
  editedAt: Date | null;

  /**
   * The questions the price depended on WHEN THIS ANSWER WAS PRICED (migration 166): written by
   * `submit` (and its retry that re-prices the row), read by `rowLockedItemIds`, so a supplement
   * removed from the form later still locks its question here. NULL on a row older than 166.
   */
  @Column({ type: 'jsonb', nullable: true })
  priceLockedItemIds: string[] | null;

  /**
   * The arrival order of a WAITING answer on its form (migration 183): one more than the form's
   * highest, written under the form's seat lock (`waitlist.ts`), so two arrivals never share it. The
   * rank is the number of waiting answers at or before it - never a clock. Kept after a promotion;
   * NULL on an answer that never waited.
   */
  @Column({ type: 'bigint', nullable: true })
  waitlistOrder: string | null;

  /** When this waiting answer became a registration (migration 183); NULL otherwise. */
  @Column({ type: 'timestamptz', nullable: true })
  promotedAt: Date | null;

  /**
   * The claim of the ONE notice of a promotion (migration 183): set by a conditional `UPDATE` exactly
   * one caller wins, cleared again if writing the notice failed, so the next sweep retries it.
   */
  @Column({ type: 'timestamptz', nullable: true })
  promotionNotifiedAt: Date | null;

  /**
   * The seats this answer takes (migration 255, `seats-and-early-bird.ts`): capacity is the SUM of
   * these over the rows that hold a seat, never a count of rows. 1 on every answer before it.
   */
  @Column({ type: 'smallint', default: 1 })
  seats: number;

  /** The names of the OTHER guests (`seats - 1` of them); null for one seat (migration 255). */
  @Column({ type: 'jsonb', nullable: true })
  seatNames: string[] | null;

  /**
   * The early-bird percent APPLIED to this answer, frozen when it was sent (migration 255, judged on
   * the database clock); null when none applied. A resume reads this, never the form.
   */
  @Column({ type: 'smallint', nullable: true })
  earlyBirdPercent: number | null;

  /**
   * The deposit THIS answer owes, frozen when it was sent (migration 256, `form-instalments.ts`):
   * null = paid in one time; the balance is `totalPaid - depositCents`. A `paid_deposit` row holds
   * its seat with the balance unpaid.
   */
  @Column({ type: 'integer', nullable: true })
  depositCents: number | null;

  /** When the deposit's payment landed (`markPaid`); null until then. */
  @Column({ type: 'timestamptz', nullable: true })
  depositPaidAt: Date | null;

  /** When the balance's request was issued; null while it was never asked. Names the row's request as the balance's. */
  @Column({ type: 'timestamptz', nullable: true })
  balanceRequestedAt: Date | null;

  /** When the balance's payment landed (`markPaid`); the answer is `paid` from then. */
  @Column({ type: 'timestamptz', nullable: true })
  balancePaidAt: Date | null;

  /** The claim of the ONE notice before the form's balance date: set when told, released if it failed. */
  @Column({ type: 'timestamptz', nullable: true })
  balanceReminderNotifiedAt: Date | null;

  /** The claim of the balance's purchase record (`purchaseRecordedAt` is the deposit's). */
  @Column({ type: 'timestamptz', nullable: true })
  balanceRecordedAt: Date | null;

  /** The order_ref of the DEPOSIT's request, copied when it settled (the balance request replaces the row's own). */
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  depositOrderRef: string | null;

  /** The numeric request id of the DEPOSIT's request, copied when it settled (a repeated callback of it is a replay). */
  @Column({ type: 'varchar', length: 32, nullable: true })
  depositRequestId: string | null;

  /** The Business the DEPOSIT's request was issued to, copied when it settled. */
  @Column({ type: 'varchar', length: 256, nullable: true, select: false })
  depositVendorToken: string | null;

  /**
   * A manager's review of this answer (migration 252, `answer-review.ts`): `shortlisted`,
   * `accepted` or `rejected`, NULL while not reviewed. Never in a view the submitter reads.
   */
  @Column({ type: 'varchar', length: 16, nullable: true })
  reviewStatus: string | null;

  /** The manager's private memo on this answer (migration 252), at most `REVIEW_NOTE_MAX` characters. */
  @Column({ type: 'text', nullable: true })
  reviewNote: string | null;

  /** The manager who last changed the review (migration 252): the audit line of a note about a person. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  reviewedBy: string | null;

  /** When the review was last changed (migration 252). */
  @Column({ type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
