import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';
import { BoundedArray } from '../../common/loose-body';
import { MAX_SEATS_PER_ANSWER } from '../seats-and-early-bird';
import { Transform, Type } from 'class-transformer';
import {
  FILE_RETENTION_MAX_DAYS,
  FILE_RETENTION_MIN_DAYS,
  FORM_ITEM_ID_MAX_LENGTH,
} from '../form-files.service';
import { GUEST_FILE_CLAIM_RE } from '../guest-file-limits';
import { SUPPORTED_QUESTION_TYPES } from './question-types';
import { isFormBlock } from '../form-blocks';
import { OPTION_QUOTA_MAX } from '../option-quota';
import { QUESTION_IMAGE_ALT_MAX_LENGTH, QUESTION_IMAGE_URL_RE } from '../form-item-images.service';
import {
  ANSWER_MAX_SELECTIONS,
  ANSWER_MAX_TEXT_LENGTH,
  FORM_ITEM_DESCRIPTION_MAX_LENGTH,
  FORM_ITEM_LABEL_MAX_LENGTH,
  FORM_MAX_QUESTIONS,
  GRID_MAX_ROWS,
  isAcceptedAnswerValue,
  PRODUCT_GRID_MAX_CELLS,
  GUEST_EMAIL_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  type FormAnswerValue,
} from '../answer-bounds';
import { ASKED_FIELDS, type AskedField } from '../guest-identity';
import { noteKeyOwner } from '../answer-text';
import { ANSWER_FORMATS } from '../answer-format';
import { ACCOUNT_FIELDS, type AccountField } from '../respondent-identity';

/**
 * The array ceilings of a form DEFINITION body, one number each so the guard
 * (`request-body-leaves.spec.ts`) can measure the worst case instead of calling the arrays
 * unbounded. Questions and grid rows sit JUST ABOVE the product rules the service refuses with a
 * typed code (`FORM_TOO_MANY_QUESTIONS` at {@link FORM_MAX_QUESTIONS}, `FORM_GRID_TOO_MANY_ROWS` at
 * {@link GRID_MAX_ROWS}), so the editor keeps reading its typed 400 for the first form over the rule
 * and only an absurd body meets the pipe's generic one. Options have no product rule, but a
 * multi-select may be ticked up to {@link ANSWER_MAX_SELECTIONS} (50) and so must be able to exist:
 * their ceiling is 55, just above it (production, read-only over all 44 forms, 2026-12-29: at most
 * 19 questions, 10 options per question and 5 rows). `docs/wiki/infrastructure/request-body-ceiling.md`.
 */
export const FORM_ITEMS_BODY_MAX = 110;
export const FORM_ITEM_OPTIONS_BODY_MAX = 55;
export const FORM_ITEM_ROWS_BODY_MAX = 55;
/** The payment methods a form accepts: `online` and `cash` today, a few more of headroom. */
export const FORM_PAYMENT_METHODS_BODY_MAX = 10;

/**
 * Validates that `answers` is a shallow Record of at most {@link FORM_MAX_QUESTIONS} keys whose
 * values are strings, string arrays, numbers, a survey grid's flat row map or a priced grid's
 * cell quantities - all within the bounds of
 * `libs/contracts/form-answers.json` (`isAcceptedAnswerValue`). A grid's rows and columns are judged
 * against the form by `submit`; this checks only the shape and the size.
 */
export function IsValidAnswers(options?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isValidAnswers',
      target: (object as { constructor: new (...args: unknown[]) => unknown }).constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
          const entries = Object.entries(value as Record<string, unknown>);
          // The comment and "Autre" texts ride beside their question's key (`choice-notes.ts`): they
          // are bounded on their own, never counted against the questions' cap.
          const questionKeys = entries.filter(([key]) => noteKeyOwner(key) === null);
          if (questionKeys.length > FORM_MAX_QUESTIONS) return false;
          if (entries.length - questionKeys.length > 2 * FORM_MAX_QUESTIONS) return false;
          return entries.every(([, v]) => isAcceptedAnswerValue(v));
        },
        defaultMessage() {
          return `answers must contain at most ${FORM_MAX_QUESTIONS} keys; each value must be a string (max ${ANSWER_MAX_TEXT_LENGTH} chars), an array of strings (max ${ANSWER_MAX_SELECTIONS} items), a number, a survey grid of at most ${GRID_MAX_ROWS} rows, or a priced grid of at most ${PRODUCT_GRID_MAX_CELLS} cells`;
        },
      },
    });
  };
}

export class FormOptionDto {
  @IsString()
  @IsNotEmpty()
  label: string;

  /** The option's price supplement in CENTS (the client sends `Math.round(euros * 100)`, the service
   * passes it straight to the provider as a line amount), so a fractional value would be a fractional
   * cent - integer only. Never negative: `calculateModifiers` ignores a value <= 0, so a negative one
   * would show the payer a discount the charge never applies. */
  @IsInt()
  @Min(0)
  priceModifier: number;

  @IsString()
  @IsOptional()
  id?: string;

  /**
   * The "Autre : precisez" option of a choice question: picking it lets the respondent type what
   * they mean, kept beside the answer (`choice-notes.ts`). At most one per question, choice types
   * only - normalised at save. Absent on every option written before 2026-11-21.
   */
  @IsBoolean()
  @IsOptional()
  other?: boolean;

  /**
   * How many answers may pick this option (G-QUOTA, `option-quota.ts`): a whole number, absent for
   * an unlimited option. Honoured on a choice question's option only, never on an anonymous form -
   * the save drops it elsewhere and refuses it there (`FORM_ANONYMOUS_OPTION_QUOTA`).
   */
  @IsInt()
  @Min(1)
  @Max(OPTION_QUOTA_MAX)
  @IsOptional()
  quota?: number;
}

export class FormItemDto {
  /**
   * The question's text. A block's (`form-blocks.ts`) is its optional heading or caption, so it may
   * be empty there - and is checked to be text by `normaliseFormBlocks`, since `ValidateIf` lifts
   * every rule of this field for a block.
   */
  @ValidateIf((item: { type?: unknown }) => !isFormBlock(item))
  @IsString()
  @IsNotEmpty()
  @MaxLength(FORM_ITEM_LABEL_MAX_LENGTH)
  label: string;

  @IsBoolean()
  required: boolean;

  /**
   * The question's kind, one of {@link SUPPORTED_QUESTION_TYPES} - the backend mirror of the
   * frontend's canonical `QUESTION_TYPES` (`frontend/src/lib/forms/questionTypes.ts`). The `single`
   * alias is read but never written, so it is not accepted here.
   */
  @IsIn(SUPPORTED_QUESTION_TYPES)
  type: string;

  @IsArray()
  @ArrayMaxSize(FORM_ITEM_OPTIONS_BODY_MAX)
  @ValidateNested({ each: true })
  @Type(() => FormOptionDto)
  @IsOptional()
  options?: FormOptionDto[];

  @IsArray()
  @ArrayMaxSize(FORM_ITEM_ROWS_BODY_MAX)
  @IsString({ each: true })
  @IsOptional()
  rows?: string[];

  /**
   * A REQUIRED grid demands an answer in every row when this is on; off (the default) one answered
   * row is enough (decided 2026-11-06, D5). Read only for `matrix_single` / `matrix_multiple`.
   */
  @IsBoolean()
  @IsOptional()
  requireEveryRow?: boolean;

  /**
   * A CHOICE question takes an optional free comment beside its answer (`choice-notes.ts`), stored
   * under `<id>#comment`. Absent or false: no comment box. Normalised off on any other type.
   */
  @IsBoolean()
  @IsOptional()
  allowComment?: boolean;

  /**
   * A single-choice or drop-down question asks ONE option PER SEAT (a menu per guest,
   * `guest-menu.ts`); its option quotas then count one place per guest. Absent or false: the whole
   * party picks one option, as before. Dropped at save from any other type; refused with a price.
   */
  @IsBoolean()
  @IsOptional()
  quotaPerGuest?: boolean;

  /**
   * A SHORT TEXT question's format (`answer-format.ts`): `number`, `phone` or `email`; absent or
   * `text` is a free answer. Normalised at save (`answer-format-rules.ts`): dropped on any other type.
   */
  @IsIn(['text', ...ANSWER_FORMATS])
  @IsOptional()
  format?: string;

  /** A `number` format's inclusive bounds; absent: unbounded. */
  @IsNumber()
  @IsOptional()
  min?: number;

  @IsNumber()
  @IsOptional()
  max?: number;

  /** A `number` format accepts decimals; absent or false: whole numbers only. */
  @IsBoolean()
  @IsOptional()
  allowDecimals?: boolean;

  @IsOptional()
  scale?: {
    min: number;
    max: number;
    minLabel?: string;
    maxLabel?: string;
  };

  /**
   * Bounded by `form_files."itemId"` (varchar 64): a longer id saved here would make every upload
   * for that question a database error. Ids are UUIDs (36) or short legacy keys.
   */
  @IsString()
  @IsOptional()
  @MaxLength(FORM_ITEM_ID_MAX_LENGTH)
  id?: string;

  /** Optional help text displayed below the question label in the fill page. */
  @IsString()
  @IsOptional()
  @MaxLength(FORM_ITEM_DESCRIPTION_MAX_LENGTH)
  description?: string;

  /**
   * Optional image shown under the question's label and help: the public URL the item-image upload
   * answered (`/api/media/public/<uuid>`) and nothing else - never an outside address a guest's
   * browser would be sent to. An empty string is no image. WHICH ids a form may cite is the
   * service's check (`FormItemImagesService.claimForSave`).
   */
  @IsString()
  @IsOptional()
  @Matches(new RegExp(`${QUESTION_IMAGE_URL_RE.source}|^$`), {
    message: 'imageUrl must be an image uploaded for this form',
  })
  imageUrl?: string;

  /** The image's text alternative, read by a screen reader; absent: the question's label is used. */
  @IsString()
  @IsOptional()
  @MaxLength(QUESTION_IMAGE_ALT_MAX_LENGTH)
  imageAlt?: string;

  /**
   * Legacy conditional display: the id of the question this one depends on. Still accepted and
   * still honoured, translated into a `showIf.answer` by `normaliseCondition` so there is one
   * evaluator rather than two that can disagree.
   */
  @IsString()
  @IsOptional()
  dependsOn?: string;

  /** Option id that must be selected in `dependsOn` for this question to appear. */
  @IsString()
  @IsOptional()
  dependsValue?: string;

  /**
   * Show this question only to submitters matching these criteria - a cotisation tier, a promo, a
   * formation, or an answer to another question. AND across the criteria present.
   *
   * The generalisation of the pair above, and the same predicate the pricing grid is built from.
   * Validated structurally in the service (`assertAudienceConditionValid`) rather than by nested
   * DTOs: it is a small discriminated document, and a `@ValidateNested` tree over four optional
   * shapes reads worse than the function that has to exist anyway for the grid.
   */
  @IsOptional()
  showIf?: unknown;

  /**
   * A priced grid's definition (`type: 'product_grid'`): rows, columns, max per cell, closed cells,
   * prices. Validated structurally in the service (`normaliseProductGridItems`, the shared rule in
   * `product-grid-contract.ts`) like `showIf`, and stored normalised; ignored on any other type.
   */
  @IsOptional()
  productGrid?: unknown;
}

export class CreateFormDto {
  /**
   * CREATE ONLY: the create's idempotency key, minted by the client so that a create whose answer
   * was lost is sent again as the SAME create (the stored form is answered). Never the form's id:
   * the server mints that. An edit sending it is refused (`FORM_CREATE_KEY_ON_EDIT`).
   */
  @IsUUID('4')
  @IsOptional()
  clientCreateId?: string;

  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsOptional()
  description?: string;

  /** The form's base price in CENTS (the client sends `Math.round(euros * 100)`, the service prices
   * `baseCents: form.basePrice`), so a fractional value would be a fractional cent - integer only. */
  @IsInt()
  @Min(0)
  basePrice: number;

  @IsString()
  @IsNotEmpty()
  currency: string;

  @IsNumber()
  @IsOptional()
  @Min(1)
  maxSubmissions?: number;

  /** Seats one answer may take (1 = one, the default); capacity counts the sum (`seats-and-early-bird.ts`). */
  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(10)
  maxSeatsPerAnswer?: number;

  /** The early-bird price ends at this instant; null clears it. Set with `earlyBirdPercent`. */
  @IsOptional()
  @IsDateString()
  earlyBirdEndsAt?: string | null;

  /** The early-bird discount on the whole answer total, 1 to 90; null clears it. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  earlyBirdPercent?: number | null;

  /** The deposit PER SEAT owed at the send, in cents (at least 50); null clears the plan. Set with `balanceDueAt`. */
  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(1_000_000)
  depositCents?: number | null;

  /** The date before which the balance is asked; null clears the plan. Set with `depositCents`. */
  @IsOptional()
  @IsDateString()
  balanceDueAt?: string | null;

  @IsDateString()
  @IsOptional()
  opensAt?: string;

  /**
   * ISO date string; when set, the form closes at this instant, and must be after `opensAt`
   * (`FORM_CLOSE_BEFORE_OPEN`). On an EDIT, absent keeps the stored end and `null` clears it.
   */
  @IsDateString()
  @IsOptional()
  closedAt?: string | null;

  @IsBoolean()
  @IsOptional()
  requiresPayment?: boolean;

  @IsArray()
  @ArrayMaxSize(FORM_PAYMENT_METHODS_BODY_MAX)
  @IsString({ each: true })
  @IsOptional()
  paymentMethods?: string[];

  @IsArray()
  @ArrayMaxSize(FORM_ITEMS_BODY_MAX)
  @ValidateNested({ each: true })
  @Type(() => FormItemDto)
  items: FormItemDto[];

  @IsString()
  @IsOptional()
  ownerId?: string;

  /**
   * The association the form belongs to. On an edit: absent leaves it; `''` or `null` names none.
   * Only a DRAFT may change it (`FormsService.associationAfterEdit`).
   */
  @IsString()
  @IsOptional()
  associationId?: string | null;

  /**
   * The pricing grid: `{ dimensions, cells }`. Absent or null leaves `basePrice` the only price.
   *
   * Validated by `assertMatrixValid`, which refuses an incomplete grid, overlapping groups inside
   * one criterion, and a reserved "everyone else" id - each of those being a submitter who would
   * have had no price, or a price decided by the order of two groups.
   */
  @IsOptional()
  priceMatrix?: unknown;

  /**
   * Who may submit at all, as the same criteria shape a grid's groups use. Absent or null means
   * anybody may.
   */
  @IsOptional()
  submitCondition?: unknown;

  /**
   * When true, a paid submission grants `associationId`'s cotisation to the submitter, through the
   * same path as a boutique purchase (tag derived at grant time, sibling tiers revoked).
   */
  @IsBoolean()
  @IsOptional()
  grantsCotisation?: boolean;

  /** Which tier `grantsCotisation` grants; null/absent = the base tier. */
  @IsString()
  @IsOptional()
  @MaxLength(100)
  cotisationVariantKey?: string | null;

  /** Store answers without their author. Free forms only, fixed at creation. */
  @IsBoolean()
  @IsOptional()
  anonymous?: boolean;

  /** Answerable without an account, from a shared link. Free, criteria-free, repeatable. */
  @IsBoolean()
  @IsOptional()
  isPublic?: boolean;

  /**
   * CREATE ONLY: `true` stores the form as a DRAFT, seen by its managers alone until
   * `POST /forms/:id/publish` (`form-status.ts`). Absent is a client that predates drafts: its form
   * is published at once, as it always was. Refused on an edit - publishing is its own route, and a
   * published form never goes back to draft.
   */
  @IsBoolean()
  @IsOptional()
  draft?: boolean;

  /**
   * What the form ASKS of whoever it cannot read from an account (`guest-identity.ts`,
   * `respondent-identity.ts`): a guest's `lastName`, `firstName`, `email`, and the declared
   * `cursus`, `status`, `campus`, each required once asked. Absent keeps the stored value; an empty
   * list or null asks nothing (stored as null). Sent WITHOUT `respondentFields`, it is a client older
   * than the account fields, and its declared asks are kept (`legacyGuestFieldsMerge`).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ASKED_FIELDS.length)
  @ArrayUnique()
  @IsIn(ASKED_FIELDS, { each: true })
  guestFields?: AskedField[] | null;

  /**
   * What the form JOINS from a member's account to each answer (`respondent-identity.ts`, owner
   * 2026-11-16): any of `lastName`, `firstName`, `cursus`, `status`, `campus`. Absent keeps the
   * stored value (a create: the two names); stored empty on an anonymous form.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ACCOUNT_FIELDS.length)
  @ArrayUnique()
  @IsIn(ACCOUNT_FIELDS, { each: true })
  respondentFields?: AccountField[];

  /** Allow the same user to submit multiple times (e.g. product orders). */
  @IsBoolean()
  @IsOptional()
  allowMultipleSubmissions?: boolean;

  /**
   * Whether a member's answer given once every place is taken waits in line (migration 183, owner
   * 2026-11-23, opt-in). Absent keeps the stored value on an edit. Inert where `waitlistApplies`
   * says no (an unlimited, anonymous or multiple-answer form), never refused (`waitlist.ts`).
   */
  @IsBoolean()
  @IsOptional()
  waitlistEnabled?: boolean;

  /**
   * Whether a respondent with an account may change their own answer while the form is open
   * (migration 166, owner 2026-11-13). Absent keeps the stored value on an edit; refused on an
   * anonymous form (`FORM_ANONYMOUS_ANSWER_EDIT`).
   */
  @IsBoolean()
  @IsOptional()
  allowAnswerEdit?: boolean;

  /** Whether cash (physical) payment is accepted alongside the online payment. */
  @IsBoolean()
  @IsOptional()
  allowCashPayment?: boolean;

  /**
   * Whether online payment is accepted (`payment-offer.ts`). Absent keeps the stored value - true
   * for a new form, which is what every client before the choice meant.
   */
  @IsBoolean()
  @IsOptional()
  allowOnlinePayment?: boolean;

  /** Days before an unvalidated cash submission expires. */
  @IsInt()
  @IsOptional()
  @Min(1)
  cashPaymentExpiryDays?: number;

  /**
   * Days a FILE question's file is kept after the answer, 1 to 30 (decisions D23, D41). Absent keeps
   * the stored value (7 for a new form). The database holds the same range as a CHECK.
   */
  @IsInt()
  @IsOptional()
  @Min(FILE_RETENTION_MIN_DAYS)
  @Max(FILE_RETENTION_MAX_DAYS)
  fileRetentionDays?: number;
}

export class UpdateFormDto extends CreateFormDto {}

/**
 * `POST forms/:id/duplicate`: the title of the copy, which the CLIENT writes (it alone knows the
 * reader's language: "(copie)" or "(copy)"), and the create's idempotency key, minted per click so
 * a duplicate whose answer was lost, sent again, answers the copy it already made.
 */
export class DuplicateFormDto {
  /** Trimmed: a title of spaces is no title. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @IsUUID('4')
  @IsOptional()
  clientCreateId?: string;
}

/**
 * An autosave of the editor (owner, 2026-11-08; `form-draft-revision.ts`): the revision it was built
 * on, and the whole payload as typed. The document is NOT validated here - a half-built form is what
 * an autosave carries - but as an edit's body when the revision is published.
 */
export class SaveFormDraftDto {
  @IsInt()
  @Min(0)
  baseRevision: number;

  @IsObject()
  document: Record<string, unknown>;

  /**
   * The client's id for THIS save, kept on the revision it writes: a client whose answer was lost
   * finds its own id in the 409 of its next save, and adopts the revision instead of a conflict.
   */
  @IsUUID('4')
  @IsOptional()
  saveId?: string;
}

/** Publishing or discarding the unpublished revision the editor holds, by its number. */
export class FormRevisionDto {
  @IsInt()
  @Min(0)
  revision: number;
}

/**
 * Publishing the revision: `overwrite` confirms publishing over a form written since the revision
 * started (refused `FORM_CHANGED_SINCE_REVISION` without it).
 */
export class PublishFormRevisionDto extends FormRevisionDto {
  @IsBoolean()
  @IsOptional()
  overwrite?: boolean;

  /**
   * The count the organiser was shown and confirmed ("N people asked to be told",
   * `FORM_OPENING_NOTIFIES`, owner 2026-11-17): the server refuses again when the count moved.
   */
  @IsInt()
  @Min(1)
  @IsOptional()
  confirmOpeningNotify?: number;
}

/**
 * What a respondent DECLARES when the form cannot read it from an account (`respondent-identity.ts`):
 * a guest on a public form, any respondent of an anonymous form. Bounded here by shape only;
 * `declaredIdentityFor` judges each value against what the form asks, and refuses one it does not.
 * Declared on both submit bodies, so the global `whitelist` never drops one silently.
 */
export class DeclaredIdentityDto {
  /** One of the formations of a space, or `none` (no cursus). */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  declaredFormation?: string;

  /** The entry year, with a formation. */
  @IsOptional()
  @IsInt()
  declaredPromo?: number;

  /** `student` or `staff`. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  declaredStatus?: string;

  /** `saint-etienne` or `gardanne`. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  declaredCampus?: string;
}

/** The most file claims one guest answer may carry: a form has far fewer file questions. */
export const GUEST_FILE_CLAIMS_MAX = 20;

/** One guest file and the secret its upload answered: `fileId` is a media id, `claim` 32 hex digits. */
export class GuestFileClaimDto {
  @IsUUID()
  fileId: string;

  @IsString()
  @Matches(GUEST_FILE_CLAIM_RE)
  claim: string;
}

/**
 * A guest's answer to a public form: the answers, how they pay when the form charges, and - only
 * when the form asks for them (`guest-identity.ts`, owner 2026-11-06) - a name and an e-mail. No
 * account, no stored network address, no return URL - the server chooses where Lydia sends a guest
 * back (`FormsService.submit`).
 */
export class GuestSubmitFormDto extends DeclaredIdentityDto {
  /** The seats this answer takes (1 when absent), judged by `parseSeatsRequest`. */
  @IsOptional()
  seats?: number;

  /** The other guests' names, one per extra seat, judged by `parseSeatsRequest`. */
  @IsOptional()
  @BoundedArray(MAX_SEATS_PER_ANSWER - 1)
  seatNames?: string[];

  @IsValidAnswers()
  answers: Record<string, FormAnswerValue>;

  /**
   * Where Lydia sends the payment request when the form does NOT ask for the guest's e-mail.
   * Forwarded to core-service, never persisted (PP2). When the form asks for it, `guestEmail` is
   * that address and this field is not read.
   */
  @IsEmail()
  @IsOptional()
  payerEmail?: string;

  /**
   * A guest's last name, first name and e-mail - only when the form asks for each
   * (`guest-identity.ts`, which refuses one it does not ask and requires one it does). When the
   * form asks for the e-mail it is also where Lydia sends the payment request (one address, typed
   * once), and it is stored with the answer.
   */
  @IsString()
  @IsOptional()
  @MaxLength(GUEST_NAME_MAX_LENGTH)
  guestLastName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(GUEST_NAME_MAX_LENGTH)
  guestFirstName?: string;

  @IsEmail()
  @IsOptional()
  @MaxLength(GUEST_EMAIL_MAX_LENGTH)
  guestEmail?: string;

  /** `online` (default) or `cash` (when the form allows it). */
  @IsString()
  @IsIn(['online', 'cash'])
  @IsOptional()
  paymentMethod?: string;

  /**
   * A HONEYPOT: a field the page hides from people, which a form-filling bot fills. Anything in it
   * and the answer is dropped - see `PublicFormsController.submit`.
   */
  @IsString()
  @IsOptional()
  @MaxLength(500)
  website?: string;

  /**
   * The claims of the files this answer cites (the secret `POST /public/forms/:id/files` answered
   * once), one per file question. A list, not a map: a bounded shape the request-body budget can
   * count (`request-body-leaves.spec.ts`). Judged in `FormFilesService.attachGuest`, which attaches
   * nothing without the right secret.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GUEST_FILE_CLAIMS_MAX)
  @ValidateNested({ each: true })
  @Type(() => GuestFileClaimDto)
  fileClaims?: GuestFileClaimDto[];
}

/**
 * The guest return page's proof (`guest-receipt.ts`). In the BODY, never the path, so it stays out
 * of the access logs. Only its length is checked here: a wrong shape is answered like an unknown
 * receipt by the service, so a guess learns nothing from a 400.
 */
export class GuestReceiptDto {
  @IsString()
  @MaxLength(64)
  receipt: string;
}

export class SubmitFormDto extends DeclaredIdentityDto {
  @IsString()
  @IsOptional()
  userId?: string;

  /** Where Lydia sends the payment request. Forwarded to core-service, never persisted. */
  @IsEmail()
  @IsOptional()
  payerEmail?: string;

  /**
   * DECLARED SO A MEMBER'S ANSWER CARRYING THEM IS REFUSED, NOT STRIPPED. A member is never asked
   * for a guest's name or e-mail (Canari knows who they are); the global pipe's `whitelist` would
   * silently drop an undeclared field, and a dropped field is a save that did something else than
   * it said. `guestIdentityFor` answers 400 `FORM_GUEST_IDENTITY_NOT_ASKED` for any of them.
   */
  @IsOptional()
  guestLastName?: string;

  @IsOptional()
  guestFirstName?: string;

  @IsOptional()
  guestEmail?: string;

  /**
   * THE ACCOUNT FIELDS THE PAGE TOLD THE MEMBER IT WOULD JOIN (`respondentFields` as the page read
   * them, owner 2026-11-21, principle 1). The server joins only what was announced: a form changed
   * since the page loaded is refused `FORM_RESPONDENT_FIELDS_CHANGED` and the page reloads. Absent
   * from a build older than `1.7.3` ([LEGACY], `docs/wiki/legacy-compatibility.md`).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  announcedFields?: string[];

  /** The seats this answer takes (1 when absent), judged by `parseSeatsRequest`. */
  @IsOptional()
  seats?: number;

  /** The other guests' names, one per extra seat, judged by `parseSeatsRequest`. */
  @IsOptional()
  @BoundedArray(MAX_SEATS_PER_ANSWER - 1)
  seatNames?: string[];

  /**
   * THE MEMBER ASKED TO JOIN THE WAITING LIST (owner, 2026-11-23, `waitlist.ts`): sent by a page that
   * knows the list, on a form whose list is open. An answer arriving once every place is taken is
   * then stored `waiting` instead of refused `FORM_FULL`. A build older than `1.8.0` never sends it,
   * so it is never put in line without saying so: it is refused as full, as it always was.
   */
  @IsOptional()
  @IsBoolean()
  joinWaitlist?: boolean;

  @IsValidAnswers()
  answers: Record<string, FormAnswerValue>;

  @IsString()
  @IsOptional()
  successUrl?: string;

  @IsString()
  @IsOptional()
  cancelUrl?: string;

  /** `online` (default) or `cash` (when the form allows it). */
  @IsString()
  @IsIn(['online', 'cash'])
  @IsOptional()
  paymentMethod?: string;
}

/** The body of "Fixer une date": the closing instant, an ISO 8601 string. */
export class SetClosingDateDto {
  @IsDateString()
  closedAt: string;
}

/**
 * A payment resume (`FormsService.resumePayment`): what the new Lydia request needs and nothing of
 * the answer, which is the row's own. The return URLs are the client's, checked against the same
 * allowlist as a submit's (`resolveCheckoutCallbackUrl`).
 */
export class ResumePaymentDto {
  /** Where Lydia sends the payment request. Forwarded to core-service, never persisted. */
  @IsEmail()
  @IsOptional()
  payerEmail?: string;

  @IsString()
  @IsOptional()
  successUrl?: string;

  @IsString()
  @IsOptional()
  cancelUrl?: string;
}

/**
 * A respondent's change to their OWN answer (`FormsService.editAnswer`, migration 166): the answers
 * as the fill page holds them, validated like a submit's (`IsValidAnswers`). Nothing about payment
 * travels here - an edit never charges, refunds or re-prices (`answer-edit.ts`).
 */
export class EditAnswerDto {
  @IsValidAnswers()
  answers: Record<string, FormAnswerValue>;
}
