import type { AskedField } from '../guest-identity';
import type { AccountField } from '../respondent-identity';
import type { FormStatus } from '../form-status';
import type { AudienceCondition } from '../../pricing/audience';
import type { PriceMatrix } from '../../pricing/price-matrix';
import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/** TypeORM entity representing a dynamic form, optionally linked to an association and an online payment. */
@Entity('forms')
// Migration 146's index, declared so a schema built from the entities (the integration specs) has it.
@Index('forms_owner_client_create_id', ['ownerId', 'clientCreateId'], {
  unique: true,
  where: '"clientCreateId" IS NOT NULL',
})
export class Form {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  @Index()
  ownerId: string;

  @Column()
  title: string;

  @Column({ nullable: true })
  description: string;

  @Column({ default: 0 })
  basePrice: number;

  @Column({ default: 'eur' })
  currency: string;

  @Column({ nullable: true })
  maxSubmissions: number;

  /**
   * How many seats ONE answer may take (migration 255, `seats-and-early-bird.ts`): 1 = one seat per
   * answer, as every form was. Capacity counts the SUM of seats.
   */
  @Column({ type: 'smallint', default: 1 })
  maxSeatsPerAnswer: number;

  /** The instant the early-bird price ends (migration 255); with `earlyBirdPercent`, both or neither. */
  @Column({ type: 'timestamptz', nullable: true })
  earlyBirdEndsAt: Date | null;

  /** The early-bird discount on the whole answer total, in percent (migration 255). */
  @Column({ type: 'smallint', nullable: true })
  earlyBirdPercent: number | null;

  /**
   * The deposit PER SEAT an answer owes at the send (migration 256, `form-instalments.ts`); with
   * `balanceDueAt`, both or neither. Null = one payment, as every form was.
   */
  @Column({ type: 'integer', nullable: true })
  depositCents: number | null;

  /** The date before which the balance is asked and its reminder told (migration 256). Organiser-set, movable. */
  @Column({ type: 'timestamptz', nullable: true })
  balanceDueAt: Date | null;

  /**
   * Whether a member's answer given once every place is taken waits in line instead of being
   * refused (migration 183, owner 2026-11-23, opt-in: off by default). It takes effect only where
   * `waitlistApplies` says so - a limited, named, single-answer form (`waitlist.ts`) - and turning
   * it off stops new arrivals only: the answers already waiting keep their place and are promoted.
   */
  @Column({ default: false })
  waitlistEnabled: boolean;

  /** When set, submissions are rejected until this instant (shotgun / scheduled opening). */
  @Column({ type: 'timestamptz', nullable: true })
  opensAt: Date | null;

  /** When set, submissions are rejected after this instant (automatic form closure). */
  @Column({ type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  @Column({ default: false })
  requiresPayment: boolean;

  @Column('simple-array', { default: 'card' })
  paymentMethods: string[];

  @Column({ type: 'uuid', nullable: true })
  @Index()
  associationId: string;

  @Column('jsonb', { default: [] })
  items: any[];

  /**
   * The pricing grid: the criteria this form discriminates on, and one price per combination.
   * NULL means one price for everybody, `basePrice`.
   *
   * A MATRIX rather than an ordered list of price rules, which is the user's own correction and the
   * reason this feature has no priority rule: the cells partition the population, so exactly one
   * applies to anybody. Completeness is a save-time invariant (`assertMatrixValid`), and the
   * "everyone else" bucket of each dimension is GENERATED, never stored - which is what guarantees
   * no submitter is ever unpriced. See migration 051 and `pricing/price-matrix.ts`.
   *
   * A cell is the BASE price for its combination: a question used as a criterion contributes no
   * additive option modifier, or the same choice would be charged twice.
   */
  @Column('jsonb', { nullable: true })
  priceMatrix: PriceMatrix | null;

  /**
   * Who may submit at all - the same bucket predicate the grid is built from, AND-ed across the
   * criteria present. NULL means anybody may.
   *
   * Enforced in `submit`, not only by hiding the form: a form that is not offered is not a form
   * that is closed.
   */
  @Column('jsonb', { nullable: true })
  submitCondition: AudienceCondition | null;

  /**
   * When true, a paid submission grants (or renews) `associationId`'s cotisation to the submitter,
   * through the same `grantCotisant` path as a boutique purchase or a manual add - so the tag is
   * derived at grant time and the sibling-tier XOR is enforced.
   *
   * A boolean is required because `cotisationVariantKey: null` is the BASE tier, not "no grant"
   * (migration 050).
   */
  @Column({ default: false })
  grantsCotisation: boolean;

  /**
   * Which tier `grantsCotisation` grants. NULL = the base, un-suffixed tier, matching
   * `grantCotisant`'s own `variantKey` parameter. Meaningless when `grantsCotisation` is false.
   *
   * This stores the REFERENCE, never the resulting tag: a stored tag string would keep granting
   * last academic year's cotisation forever (migration 050).
   */
  @Column({ length: 100, nullable: true })
  cotisationVariantKey: string | null;

  /**
   * When true, an answer is stored WITHOUT its author, its address or a precise time, and "this
   * account has answered" lives in `form_respondents`, which knows no answer (migration 067).
   * Free forms only, and fixed at creation: flipping it later would promise anonymity to answers
   * that were already written with a name, or strip the name from answers nobody asked to forget.
   */
  @Column({ default: false })
  anonymous: boolean;

  /**
   * When true, anybody holding the link may answer WITHOUT an account (migration 068). A guest has
   * no account to grant to, no profile to restrict an audience by and no identity to count once,
   * so a public form grants nothing, restricts nobody and is answerable more than once
   * (`form-option-rules.ts`, `assertPublicConfigValid`). A guest pays, and on a grid by promo,
   * formation or cotisation pays the "everyone else" tier.
   */
  @Column({ default: false })
  isPublic: boolean;

  /**
   * What the form ASKS of whoever it cannot read from an account (migration 138, owner 2026-11-06;
   * extended 2026-11-16): a guest's `lastName`, `firstName`, `email` (a public form), and the
   * declared `cursus`, `status`, `campus` (a guest, or any respondent of an anonymous form), each
   * required once asked. Null asks nothing - the default, and every form before 138. A member of a
   * named form is never asked: their fields are joined from the account (`respondentFields`). The
   * column keeps its 138 name: renaming it would break the containers still running during a deploy.
   */
  @Column({ type: 'jsonb', nullable: true })
  guestFields: AskedField[] | null;

  /**
   * What the form JOINS from a member's account to each answer (migration 174, owner 2026-11-16):
   * a list drawn from `lastName`, `firstName`, `cursus`, `status`, `campus`, read at submit time
   * and stored with the answer (`respondent-identity.ts`). Defaults to the two names, which every
   * named form showed before 174; always empty on an anonymous form.
   */
  @Column({ type: 'jsonb', default: () => `'["lastName","firstName"]'::jsonb` })
  respondentFields: AccountField[];

  /** When true, a user can submit the form multiple times (e.g. product orders). */
  @Column({ default: false })
  allowMultipleSubmissions: boolean;

  /**
   * When true, a respondent WITH AN ACCOUNT may change their own answer while the form is open
   * (migration 166, owner 2026-11-13), the questions that touch the price excepted
   * (`answer-edit.ts`). Off by default; refused beside `anonymous` (`form-option-rules.ts`): an
   * anonymous answer names nobody who could reopen it.
   */
  @Column({ default: false })
  allowAnswerEdit: boolean;

  /** Whether cash (physical) payment is accepted as an alternative to the online payment. */
  @Column({ default: false })
  allowCashPayment: boolean;

  /**
   * Whether ONLINE payment (Lydia, "Paiement Canari") is accepted (migration 145, owner 2026-11-08):
   * true for every form before it, where online was the only way. Off with cash on is a cash-only
   * form. Offered to a respondent only while the association can collect (`payment-offer.ts`).
   */
  @Column({ default: true })
  allowOnlinePayment: boolean;

  /** Days after submission before an unvalidated cash payment expires (null = never). */
  @Column({ type: 'int', nullable: true })
  cashPaymentExpiryDays: number | null;

  /**
   * How many days the file of a FILE question's answer is kept, counted from the date of the answer
   * (migration 085, 1 to 30, 7 by default). The answer stays; only the file goes - see
   * `form-files.service.ts`.
   */
  @Column({ type: 'int', default: 7 })
  fileRetentionDays: number;

  /** Public URL of the form header/banner image (served via media-service). */
  @Column({ type: 'varchar', length: 500, nullable: true })
  imageUrl: string | null;

  /**
   * The idempotency key of the create that stored this form (migration 146): minted by the client,
   * unique per owner, never the form's id. A create sent again with it answers this form.
   */
  @Column({ type: 'uuid', nullable: true })
  clientCreateId: string | null;

  /** Internal media-service ID for the banner image (used for cleanup on update). */
  @Column({ type: 'varchar', length: 255, nullable: true })
  imageMediaId: string | null;

  /**
   * Set when the form was deleted while it held submissions (migration 081): it is ARCHIVED - gone
   * from every list and respondent flow, still loadable by staff so the submissions stay readable.
   * `retireForms` is the only writer; every list and respondent read filters `deletedAt IS NULL`.
   */
  @Column({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  /**
   * `draft` until a manager publishes it, then `published` for good (migration 145, owner
   * 2026-11-08). A draft is read by its managers only: every respondent read goes through
   * `respondentFormWhere` (`form-status.ts`). The column defaults to `published`, so a form an
   * older container or an older client writes is answerable as it always was.
   */
  @Column({ type: 'varchar', length: 16, default: 'published' })
  status: FormStatus;

  /**
   * When the managers were last asked whether to close this form left open and unanswered
   * (migration 180, `stale-open-forms.ts`). `select: false`: only the sweep and the list's own read
   * of it use it - a respondent's read of the form never carries it.
   */
  @Column({ type: 'timestamptz', nullable: true, select: false })
  staleAskedAt: Date | null;

  /** When a manager answered that question "Garder ouvert"; hides it, never read by the sweep. */
  @Column({ type: 'timestamptz', nullable: true, select: false })
  staleKeptAt: Date | null;

  /**
   * When the managers were last told that cash answers wait for their validation (migration 191,
   * `cash-pending-notice.ts`): the daily sweep's claim, at most once per form per Paris day.
   */
  @Column({ type: 'timestamptz', nullable: true, select: false })
  cashPendingToldAt: Date | null;

  /**
   * The answers waiting for cash when the managers were last told (migration 191): a form is told
   * again only when an answer waits that is not among them - one that arrived since.
   */
  @Column({ type: 'uuid', array: true, nullable: true, select: false })
  cashPendingToldIds: string[] | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
